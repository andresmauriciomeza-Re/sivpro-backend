import { randomUUID } from 'node:crypto';
import AppError from '../errors/AppError.js';
import { validarCrearVenta } from '../validators/ventas.validator.js';
import { validarFechaRecogida, validarProductosDeBase } from './ventas.service.js';
import { guardarBorrador, limpiarBorrador } from './chatbotConversacion.service.js';
import { ejecutarLectura } from './chatbotLectura.service.js';
import { interpretarTurnoPedido, normalizarNombrePedido } from './chatbotBorradores.service.js';

const VIGENCIA_MS = 5 * 60_000;
const moneda = new Intl.NumberFormat('es-CO', { style: 'currency', currency: 'COP' });
const aclarar = (message, campos, alternativas) => ({
  type: 'clarification', reason: 'ambigua', message,
  data: { campos, estado: 'borrador', ...(alternativas && { alternativas }) },
});

const nombreSQL = (campo) => "translate(lower(" + campo + "), 'áéíóúüñ', 'aeiouun')";

function claveProducto(valor) {
  return normalizarNombrePedido(valor).replace(/^pizzas?\s+(?:de\s+)?/, '')
    .replace(/\b(hawaianas|mediterraneas)\b/g, (s) => s.slice(0, -1));
}

export function distanciaNombre(a, b) {
  let anterior = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const actual = [i];
    for (let j = 1; j <= b.length; j++) {
      actual[j] = Math.min(anterior[j] + 1, actual[j - 1] + 1, anterior[j - 1] + Number(a[i - 1] !== b[j - 1]));
    }
    anterior = actual;
  }
  return anterior[b.length];
}

async function sugerirProductos(nombre, signal) {
  const clave = claveProducto(nombre);
  if (clave.length < 4) return [];
  const sqlClave = "regexp_replace(" + nombreSQL('p.nombre') + ", '^pizzas? (de )?', '')";
  const filas = await ejecutarLectura(
    'SELECT p.nombre FROM tb_productos p JOIN tb_categoria_productos c USING(id_categoria)' +
      ' WHERE c.estado AND p.estado=$1 AND left(' + sqlClave + ',1)=left($2,1)' +
      ' AND abs(char_length(' + sqlClave + ')-char_length($2))<=2 ORDER BY p.id_producto LIMIT $3',
    ['Disponible', clave, 60], signal,
  );
  return filas.map(({ nombre }) => ({ nombre, distancia: distanciaNombre(clave, claveProducto(nombre)) }))
    .filter((fila) => fila.distancia <= 2)
    .sort((a, b) => a.distancia - b.distancia || a.nombre.localeCompare(b.nombre, 'es'))
    .slice(0, 5).map(({ nombre }) => nombre);
}

async function sugerirClientes(nombre, signal) {
  if (nombre.length < 5) return [];
  const campo = nombreSQL('u.nombre');
  const filas = await ejecutarLectura(
    'SELECT c.id_cliente AS id,u.nombre FROM tb_cliente c JOIN tb_usuarios u USING(id_usuario)' +
    ' JOIN tb_roles r USING(id_rol) WHERE c.estado AND u.estado AND r.estado' +
    ' AND left(' + campo + ',1)=left($1,1) AND abs(char_length(' + campo + ')-char_length($1))<=2' +
    ' ORDER BY c.id_cliente LIMIT $2',
    [nombre, 60], signal,
  );
  return filas.map((fila) => ({ fila, distancia: distanciaNombre(nombre, normalizarNombrePedido(fila.nombre)) }))
    .filter((c) => c.distancia <= 2)
    .sort((a, b) => a.distancia - b.distancia || a.fila.id - b.fila.id)
    .slice(0, 2).map(({ fila }) => fila);
}

export async function prepararPropuesta(question, conversacion, signal) {
  if (signal.aborted || conversacion.controller.signal.aborted) throw new AppError('La propuesta fue cancelada.', 410);
  if (conversacion.confirmando) throw new AppError('La confirmación está en curso.', 409);
  if (conversacion.borrador?.vence <= Date.now()) limpiarBorrador(conversacion);
  const turno = interpretarTurnoPedido(question, conversacion.borrador?.entrada);
  if (turno.prohibido) return { type: 'error', reason: 'prohibida', message: 'Esta acción no está disponible en la preparación de pedidos.' };
  if (turno.cancelar) {
    limpiarBorrador(conversacion);
    return { type: 'success', message: 'Borrador descartado.', data: { estado: 'cancelada' } };
  }
  if (turno.modalidadPendiente) return aclarar('La vista previa admite recogida. Confirma si lo recogerán en el local.', ['entrega']);
  if (!turno.borrador && !turno.reanudar) return aclarar('Indica el cliente, el método de pago o las líneas que quieras agregar o corregir.', ['pedido']);
  const entrada = turno.borrador ?? conversacion.borrador?.entrada ?? {};
  const propuestaAnterior = conversacion.propuesta;
  guardarBorrador(conversacion, entrada, VIGENCIA_MS);
  const borradorActual = conversacion.borrador;
  conversacion.propuestaEnEdicion = propuestaAnterior;
  try {
    return await validarBorrador(entrada, conversacion, borradorActual, signal);
  } finally {
    conversacion.propuestaEnEdicion = null;
  }
}

async function validarBorrador(entrada, conversacion, borradorActual, signal) {
  const comprobarVigencia = () => {
    if (signal.aborted || conversacion.borrador !== borradorActual || borradorActual.vence <= Date.now()) {
      throw new AppError('La propuesta ya no está disponible.', 410);
    }
  };
  if (entrada.invitado) return aclarar('La modalidad de invitado está pendiente. Indica un cliente registrado.', ['cliente']);
  if (entrada.horaRecogida === null) {
    return aclarar('Indica una hora de recogida para hoy, por ejemplo, «a las siete de la noche» o «a las 19:00».', ['horaRecogida']);
  }
  if (entrada.horaRecogida) {
    try {
      validarFechaRecogida(entrada.horaRecogida);
    } catch (error) {
      if (error instanceof AppError && error.statusCode === 400) return aclarar(error.message, ['horaRecogida']);
      throw error;
    }
  }
  if (!entrada.lineas?.length) return aclarar('¿Qué productos y cantidades deseas?', ['productos']);
  if (entrada.lineas.some((l) => /^pizzas?\b/.test(l.nombre) && !l.tamano)) return aclarar('¿Las pizzas serán medianas o grandes?', ['productos']);
  if (!entrada.clienteId && !entrada.clienteNombre) return aclarar('¿Para qué cliente registrado deseas preparar el pedido?', ['cliente']);
  if (!entrada.pago) return aclarar('¿Qué método solicitarás? El panel admite efectivo, Nequi y Bancolombia.', ['pago']);

  const [datos] = await ejecutarLectura(
    "SELECT (SELECT COALESCE(json_agg(row_to_json(coincidencia)), '[]'::json) FROM (SELECT c.id_cliente AS id,u.nombre FROM tb_cliente c" +
      " JOIN tb_usuarios u ON u.id_usuario=c.id_usuario JOIN tb_roles r ON r.id_rol=u.id_rol" +
      " WHERE c.estado AND u.estado AND r.estado AND (($1::int IS NOT NULL AND c.id_cliente=$1)" +
      " OR ($4::text IS NOT NULL AND (" + nombreSQL('u.nombre') + "=$4 OR starts_with(" + nombreSQL('u.nombre') + ",$4 || ' '))))" +
      " ORDER BY (" + nombreSQL('u.nombre') + "=$4) DESC NULLS LAST,c.id_cliente LIMIT 2) coincidencia) AS clientes," +
      " (SELECT COALESCE(json_agg(row_to_json(pedido)), '[]'::json) FROM (" +
      " SELECT p.id_producto,p.nombre,p.tipo,p.precio_venta,p.precio_grande,p.stock,p.stock_partes,p.estado," +
      " c.nombre AS categoria_nombre,c.estado AS categoria_activa FROM tb_productos p JOIN tb_categoria_productos c USING(id_categoria)" +
      " WHERE EXISTS (SELECT 1 FROM unnest($2::text[]) termino WHERE " + nombreSQL('p.nombre') + "=termino" +
      " OR position(termino in " + nombreSQL('p.nombre') + ")>0) ORDER BY p.id_producto LIMIT $3) pedido) AS productos",
    [entrada.clienteId ?? null, [...new Set(entrada.lineas.flatMap(({ nombre }) => [nombre, claveProducto(nombre)]).filter(Boolean))], 61, entrada.clienteNombre ?? null],
    signal,
  );
  comprobarVigencia();
  const clientes = datos?.clientes ?? [];
  const exactos = entrada.clienteNombre ? clientes.filter((c) => normalizarNombrePedido(c.nombre) === entrada.clienteNombre) : clientes;
  const coincidencias = exactos.length ? exactos : clientes;
  if (!coincidencias.length && entrada.clienteNombre) {
    const alternativas = await sugerirClientes(entrada.clienteNombre, signal);
    comprobarVigencia();
    if (alternativas.length) return aclarar('Encontré clientes con nombres parecidos. Selecciona el número interno correcto.', ['cliente'], alternativas);
  }
  if (coincidencias.length !== 1) return aclarar(coincidencias.length ? 'Hay más de un cliente con ese nombre. Indica el nombre completo o selecciona el número interno correcto.' : 'No encontré un cliente activo con esos datos.', ['cliente'], coincidencias);
  const cliente = coincidencias[0];

  const productos = [];
  for (const [indice, linea] of entrada.lineas.entries()) {
    const nombreCanonico = claveProducto(linea.nombre);
    const exactos = datos.productos.filter((p) => normalizarNombrePedido(p.nombre) === linea.nombre);
    const candidatos = exactos.length ? exactos : datos.productos.filter((p) => claveProducto(p.nombre) === nombreCanonico);
    if (candidatos.length !== 1 || datos.productos.length === 61) {
      const disponibles = datos.productos.filter((p) => p.categoria_activa && p.estado === 'Disponible' &&
        nombreCanonico && claveProducto(p.nombre).includes(nombreCanonico));
      const nombres = [...new Set(disponibles.map((p) => p.nombre))].slice(0, 5);
      const opciones = nombres.length || candidatos.length ? nombres : await sugerirProductos(linea.nombre, signal);
      comprobarVigencia();
      if (opciones.length) {
        entrada.seleccionProducto = { indice, nombres: opciones };
      }
      return aclarar(opciones.length ? 'Elige el nombre exacto de un producto del catálogo.' : 'No encontré el producto solicitado en el catálogo.', ['productos'], opciones);
    }
    productos.push({ id_producto: candidatos[0].id_producto, cantidad: linea.cantidad, tamano: linea.tamano });
  }

  const consolidados = new Map();
  for (const producto of productos) {
    const clave = producto.id_producto + ':' + producto.tamano;
    const previo = consolidados.get(clave);
    consolidados.set(clave, { ...producto, cantidad: producto.cantidad + (previo?.cantidad ?? 0) });
  }
  const { lineas } = validarCrearVenta({ productos: [...consolidados.values()], pago: { tipo: entrada.pago } }, { panel: true });
  let calculadas;
  try {
    calculadas = validarProductosDeBase(lineas, datos.productos);
  } catch (error) {
    if (error instanceof AppError && error.statusCode === 400 && /\btama[ñn]o\b|Selecciona Mediana o Grande/u.test(error.message)) {
      return aclarar(error.message, ['productos']);
    }
    throw error;
  }

  const lineasVista = calculadas.map((linea) => ({
    producto: linea.producto.nombre, cantidad: linea.cantidad, tamano: linea.tamano,
    precio: linea.precio, subtotal: linea.subtotal,
  }));
  const total = lineasVista.reduce((suma, linea) => suma + linea.subtotal, 0);
  if (!Number.isFinite(total) || total > Number.MAX_SAFE_INTEGER / 100) throw new AppError('El total supera el límite de cálculo.', 400);
  if (signal.aborted || conversacion.controller.signal.aborted) throw new AppError('La propuesta fue cancelada.', 410);

  comprobarVigencia();
  const proposalId = randomUUID();
  const creado = Date.now();
  const vence = creado + VIGENCIA_MS;
  guardarBorrador(conversacion, entrada, VIGENCIA_MS);
  conversacion.propuesta = { id: proposalId, vence, clienteId: cliente.id, lineas, pago: entrada.pago, horaRecogida: entrada.horaRecogida, precios: calculadas.map((linea) => linea.precio) };
  const detalle = lineasVista.map((linea) => linea.cantidad + ' × ' + linea.producto +
    (linea.tamano ? ' ' + linea.tamano : '') + ' · ' + moneda.format(linea.subtotal));
  return {
    type: 'success',
    message: ['Vista previa para ' + cliente.nombre, ...detalle,
      'Total estimado ' + moneda.format(total), 'Método solicitado ' + entrada.pago,
      ...(entrada.horaRecogida ? ['Recogida hoy a las ' + entrada.horaRecogida.slice(0, 5)] : []),
      'Confirma los datos antes de registrar el pedido por el panel.'].join('\n'),
    data: { proposalId, expiresAt: new Date(vence).toISOString(), creadaEn: new Date(creado).toISOString(), estado: 'validada', cliente, lineas: lineasVista, total, metodoSolicitado: entrada.pago, ...(entrada.horaRecogida && { horaRecogida: entrada.horaRecogida }) },
  };
}

export function cancelarPropuesta(conversacion, proposalId) {
  if (conversacion.confirmando) throw new AppError('La confirmación está en curso.', 409);
  const propuesta = conversacion.propuesta ?? conversacion.propuestaEnEdicion;
  if (!propuesta || propuesta.id !== proposalId || propuesta.vence <= Date.now()) {
    throw new AppError('La propuesta no está disponible.', 410);
  }
  limpiarBorrador(conversacion);
}
