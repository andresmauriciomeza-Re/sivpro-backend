import { createHash, randomUUID } from 'node:crypto';
import AppError from '../errors/AppError.js';
import { normalizarNombrePedido } from './chatbotBorradores.service.js';

const INACTIVIDAD = 15 * 60_000;
const CAPACIDAD = 256;
const conversaciones = new Map();

export const idConversacionValido = (valor) =>
  typeof valor === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(valor);

function eliminar(conversacion) {
  conversaciones.delete(conversacion.id);
  clearTimeout(conversacion.temporizador);
  conversacion.referencia = null;
  conversacion.seleccionLectura = null;
  conversacion.resultadoReporte = null;
  conversacion.guia = null;
  conversacion.reportePendiente = null;
  limpiarBorrador(conversacion);
  conversacion.controller.abort();
}

function renovar(conversacion) {
  clearTimeout(conversacion.temporizador);
  conversacion.vence = Date.now() + INACTIVIDAD;
  conversacion.temporizador = setTimeout(() => eliminar(conversacion), INACTIVIDAD);
  conversacion.temporizador.unref();
}

function sesion(req) {
  const token = req.headers.authorization.split(' ')[1];
  return createHash('sha256')
    .update(JSON.stringify([req.usuario.id, req.usuario.idRol, token]))
    .digest('hex');
}

export function resolverConversacion(req, id, { renovarVigencia = true } = {}) {
  if (id === undefined) return null;
  const titular = sesion(req);
  if (id === null) {
    if (conversaciones.size >= CAPACIDAD) throw new AppError('El asistente está ocupado. Intenta nuevamente.', 429);
    const nueva = { id: randomUUID(), titular, referencia: null, controller: new AbortController() };
    conversaciones.set(nueva.id, nueva);
    renovar(nueva);
    return nueva;
  }
  const conversacion = conversaciones.get(id);
  if (conversacion && conversacion.vence <= Date.now()) eliminar(conversacion);
  if (!conversacion || conversacion.controller.signal.aborted || conversacion.titular !== titular) {
    throw new AppError('La conversación no está disponible. Abre una nueva.', 410);
  }
  if (renovarVigencia) renovar(conversacion);
  return conversacion;
}

export function cerrarConversacion(req, id) {
  if (!idConversacionValido(id)) throw new AppError('Identificador de conversación inválido.', 400);
  eliminar(resolverConversacion(req, id, { renovarVigencia: false }));
}

export function resolverSeleccionLectura(conversacion, pregunta) {
  const pendiente = conversacion?.seleccionLectura;
  if (!pendiente) return null;
  const texto = normalizarNombrePedido(pregunta).replace(/^[¿¡]+|[?.!]+$/g, '').trim();
  const opcion = /^(?:elige |selecciona |la )?(?:opcion )?(\d{1,2})$/.exec(texto);
  const nombre = texto.replace(/^(?:elige|selecciona)\s+/, '').replace(/^["“]|["”]$/g, '');
  const coincidencias = opcion ? [] : pendiente.candidatas.filter((f) => normalizarNombrePedido(f.nombre) === nombre);
  const candidata = opcion ? pendiente.candidatas[Number(opcion[1]) - 1] : coincidencias.length === 1 ? coincidencias[0] : undefined;
  if (!candidata && (opcion || coincidencias.length > 1)) return { respuesta: {
    type: 'clarification', reason: 'ambigua', message: 'Indica el número de una de las opciones mostradas.',
  } };
  conversacion.seleccionLectura = null;
  return candidata ? {
    herramienta: pendiente.herramienta, argumentos: pendiente.argumentos, campo: pendiente.campo, id: candidata.id,
  } : null;
}

function recordarReferencia(conversacion, herramienta, argumentos, resultado) {
  if (!conversacion || conversacion.controller.signal.aborted) return;
  if (herramienta === 'listarPedidos' && !argumentos.conteo) {
    const filas = resultado.data?.rows ?? [];
    if (!argumentos.ids) {
      const { desde, hasta, estado, limite, programados } = argumentos;
      conversacion.referencia = { ultima: 'pedidos', ids: filas.map(({ id }) => id), fechas: { desde, hasta }, estado, limite,
        ...(programados && { programados: true }), ...(argumentos.nombre && { filtroEntidad: true }),
        seleccion: filas.length === 1 ? filas[0].id : undefined };
    }
    if (argumentos.mayor || argumentos.ids?.length === 1) {
      conversacion.referencia = {
        ...conversacion.referencia,
        ids: conversacion.referencia?.ids?.includes(filas[0]?.id)
          ? conversacion.referencia.ids : filas.map(({ id }) => id),
        seleccion: filas[0]?.id,
      };
    }
  } else if (herramienta === 'consultarProduccion' && argumentos.desde && argumentos.hasta) {
    const { desde, hasta, estado } = argumentos;
    conversacion.referencia = { ultima: 'produccion', desde, hasta, estado };
  } else if (herramienta === 'consultarInsumos') {
    const ids = (resultado.data?.rows ?? []).map(({ id }) => id).filter(Number.isInteger);
    conversacion.referencia = { ultima: 'insumos', insumos: ids, insumo: ids.length === 1 ? ids[0] : undefined };
  } else if (herramienta === 'listarCompras') {
    const filas = resultado.data?.rows ?? [];
    conversacion.referencia = {
      ultima: 'compras',
      compras: argumentos.ids ? conversacion.referencia?.compras : filas.map(({ id }) => id).filter(Number.isInteger),
      compra: filas.length === 1 ? filas[0].id : undefined,
    };
  } else if (herramienta === 'consultarInsumosComprados' && argumentos.id && conversacion.referencia?.ultima === 'compras') {
    conversacion.referencia.compra = argumentos.id;
  } else if (herramienta === 'consultarVentas') {
    const anterior = conversacion.referencia?.ultima === 'ventas' ? conversacion.referencia.periodos ?? [] : [];
    const periodos = [...new Set([argumentos.periodo, ...anterior])].slice(0, 2);
    conversacion.referencia = { ultima: 'ventas', periodos };
  } else if (herramienta === 'resumirVentas') {
    if (conversacion.referencia?.ultima !== 'ventas') conversacion.referencia = { ultima: 'ventas' };
  } else if (!['detallarPedido', 'listarPedidos', 'produccionPedido'].includes(herramienta)) {
    conversacion.referencia = null;
  }
}

const TEMAS_LECTURA = {
  consultarVentas: 'ventas', listarVentas: 'ventas', resumirVentas: 'ventas', serieVentas: 'ventas',
  metodosPagoVentas: 'ventas', consultarPagos: 'ventas', pagosPendientes: 'ventas', productosVendidos: 'ventas',
  listarPedidos: 'pedidos', consultarPedidos: 'pedidos', detallarPedido: 'pedidos', produccionPedido: 'pedidos',
  consultarProduccion: 'produccion', detallarProduccion: 'produccion', consultarInsumosProduccion: 'produccion',
  consultarInsumos: 'insumos', consultarPresentaciones: 'insumos', categoriasInsumos: 'insumos', proveedoresInsumo: 'insumos',
  listarCompras: 'compras', resumirCompras: 'compras', consultarInsumosComprados: 'compras', consultarOrdenesCompra: 'compras',
  consultarProductos: 'productos', historialProducto: 'productos', consultarFichas: 'productos',
  consultarClientes: 'clientes', consultarProveedores: 'proveedores', consultarDevoluciones: 'devoluciones',
  consultarNoConformes: 'produccion',
};
const ADMITEN_PERIODO = new Set([
  'consultarVentas', 'listarVentas', 'resumirVentas', 'serieVentas', 'metodosPagoVentas', 'consultarPagos',
  'pagosPendientes', 'productosVendidos', 'listarPedidos', 'consultarProduccion', 'detallarProduccion',
  'listarCompras', 'resumirCompras', 'consultarInsumosComprados', 'consultarOrdenesCompra',
  'consultarDevoluciones', 'consultarNoConformes', 'historialProducto', 'proveedoresInsumo',
]);

export function recordarConsulta(conversacion, herramienta, argumentos, resultado, fechaTurno) {
  if (!conversacion || conversacion.controller.signal.aborted) return;
  const anterior = conversacion.referencia;
  recordarReferencia(conversacion, herramienta, argumentos, resultado);
  if (fechaTurno === undefined) return;
  const ultima = TEMAS_LECTURA[herramienta];
  if (!ultima) return;
  const base = conversacion.referencia?.ultima === ultima ? conversacion.referencia : {};
  const mismaArea = anterior?.ultima === ultima;
  const rango = argumentos.desde ? { desde: argumentos.desde, hasta: argumentos.hasta }
    : herramienta === 'consultarVentas' ? resultado.data?.indicadores?.[0]?.periodo ?? fechaTurno : null;
  const periodo = rango?.desde && rango?.hasta ? { desde: rango.desde, hasta: rango.hasta } : undefined;
  const catalogo = ['consultarInsumos', 'consultarProductos', 'consultarClientes', 'consultarProveedores'].includes(herramienta);
  const entidad = (catalogo && resultado.data?.rows?.length === 1 ? resultado.data.rows[0].nombre : undefined) ??
    argumentos.cliente ?? argumentos.nombre ?? argumentos.insumo ?? argumentos.producto;
  const { periodo: relativo, ...filtros } = argumentos;
  conversacion.referencia = {
    ...base, ultima, herramienta, argumentos: filtros, filtrosTemporales: ADMITEN_PERIODO.has(herramienta),
    fechas: periodo ?? (mismaArea ? anterior.fechas : undefined),
    entidad: entidad ?? (mismaArea ? anterior.entidad : undefined),
  };
}

export function limpiarBorrador(conversacion) {
  clearTimeout(conversacion.temporizadorBorrador);
  conversacion.temporizadorBorrador = undefined;
  conversacion.propuesta = null;
  conversacion.propuestaEnEdicion = null;
  conversacion.borrador = null;
}

export function guardarBorrador(conversacion, entrada, vigencia) {
  limpiarBorrador(conversacion);
  conversacion.borrador = { entrada, vence: Date.now() + vigencia };
  conversacion.temporizadorBorrador = setTimeout(() => limpiarBorrador(conversacion), vigencia);
  conversacion.temporizadorBorrador.unref();
}
