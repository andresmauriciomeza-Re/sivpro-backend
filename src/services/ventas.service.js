import AppError from '../errors/AppError.js';
import { createHash } from 'node:crypto';
import { idReferenciaComprobante } from '../validators/file.validator.js';
import { asociarComprobante } from './comprobanteArchivo.service.js';

const normalizarNombre = (valor) => {
  const excepciones = new Set(['de', 'del', 'la', 'las', 'los', 'y', 'e']);
  return String(valor ?? '').trim().toLocaleLowerCase('es').split(/\s+/).filter(Boolean)
    .map((palabra, indice) => indice > 0 && excepciones.has(palabra) ? palabra : palabra.charAt(0).toLocaleUpperCase('es') + palabra.slice(1)).join(' ');
};
import { query, transaction } from '../config/db.js';
import { ZONA_HORARIA_NEGOCIO, ESTADOS_VENTA, SEGUNDOS_ANULACION, MINUTOS_PREPARACION_PANEL, MINUTOS_COMPLETAR_VENTA_LOCAL, direccionRecogida, puedeTransicionarVenta } from '../config/ventas.js';
import normalizarCategoria from '../utils/normalizarCategoria.js';
import { contratoVigenteSql } from '../utils/contratacion.js';
import { enviarAvisoMontoFaltante } from './mail.service.js';
import { notificarEstadoPedido } from './pedidoEmail.service.js';
import {
  notificarClientePush,
  notificarPersonalPush,
} from './notificacionesPush.service.js';
import { notificarPersonalWeb } from './notificacionesWeb.service.js';
import { estadoClientePedido } from '../utils/estadoPedidoCliente.js';
import { crearOrdenProduccion, cancelarOrdenProduccionDeVenta } from './ordenProduccion.service.js';
import { validarMotivoRechazo, validarMotivoAnulacion, validarResolverDevolucion } from '../validators/ventas.validator.js';
import { avanzarAutomaticamente } from './avanceAutomatico.service.js';
import { finPedidoSql, MINUTOS_CALENTAMIENTO_PEDIDO } from '../config/produccion.js';
import { partesPizza, errorStockPizza } from '../utils/stockPizza.js';
import { completarPedidoEnConexion } from './ordenesProduccion.service.js';

/** Marca quién deja la venta en estado Anulado. El rechazo de la verificación
    lo hace siempre el panel; la anulación del panel usa 'Administrador' y la
    cancelación que hace el propio cliente desde "Mis pedidos" usa 'Cliente'. */
const ANULADO_POR_ADMIN = 'Administrador';
const ANULADO_POR_CLIENTE = 'Cliente';

function fechaHoraBogota(fecha = new Date()) {
  const partes = new Intl.DateTimeFormat('en-CA', {
    timeZone: ZONA_HORARIA_NEGOCIO,
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
  }).formatToParts(fecha);
  const valor = Object.fromEntries(partes.map((parte) => [parte.type, parte.value]));
  return {
    fecha: `${valor.year}-${valor.month}-${valor.day}`,
    timestamp: `${valor.year}-${valor.month}-${valor.day} ${valor.hour}:${valor.minute}:${valor.second}`,
    minutos: Number(valor.hour) * 60 + Number(valor.minute),
  };
}

export function validarFechaRecogida(hora) {
  const actual = fechaHoraBogota();
  const [horas, minutos] = hora.split(':').map(Number);
  const minutosRecogida = horas * 60 + minutos;
  if (horas < 12 || minutosRecogida <= actual.minutos) {
    throw new AppError('La hora de recogida debe ser posterior a la hora actual de Colombia y en horario PM.', 400);
  }
  return actual;
}

/** Pedidos del panel: el formulario no pide hora, así que se auto-asigna
    "ahora + MINUTOS_PREPARACION_PANEL" (lo que demora la pizza), en el mismo
    formato HH:mm:ss que espera tb_venta.hora_recogida. */
function horaAutoPreparacion() {
  const actual = fechaHoraBogota();
  const minutos = actual.minutos + MINUTOS_PREPARACION_PANEL;
  const hora = Math.floor(minutos / 60) % 24;
  const minuto = minutos % 60;
  return `${String(hora).padStart(2, '0')}:${String(minuto).padStart(2, '0')}:00`;
}

function precioYTamano(producto, tamano) {
  const categoria = normalizarCategoria(producto.categoria_nombre);
  const tipo = producto.tipo;
  if (tipo === 'Elaborado' && categoria === 'pizza') {
    if (!['Mediana', 'Grande'].includes(tamano)) throw new AppError(`Selecciona Mediana o Grande para ${producto.nombre}.`, 400);
    return tamano === 'Grande' ? Number(producto.precio_grande) : Number(producto.precio_venta);
  }
  if (tipo === 'Elaborado' && categoria === 'lasana') {
    if (tamano !== 'Normal') throw new AppError(`El tamaño de ${producto.nombre} debe ser Normal.`, 400);
    return Number(producto.precio_venta);
  }
  if (tipo === 'Reventa' && categoria === 'bebidas') {
    if (tamano !== null) throw new AppError(`Las bebidas no llevan tamaño (${producto.nombre}).`, 400);
    return Number(producto.precio_venta);
  }
  throw new AppError(`El producto ${producto.nombre} tiene categoría o tipo no soportado para ventas.`, 400);
}

export function validarProductosDeBase(lineas, productos) {
  const porId = new Map(productos.map((producto) => [Number(producto.id_producto), producto]));
  if (lineas.some((linea) => {
    const producto = porId.get(linea.idProducto);
    return !producto || !producto.categoria_activa;
  })) {
    throw new AppError('Uno o más productos no existen o no están disponibles.', 400);
  }

  const cantidadesReventa = new Map();
  const cantidadesPizza = new Map();
  const cantidadesLasana = new Map();
  for (const linea of lineas) {
    const producto = porId.get(linea.idProducto);
    if (producto.tipo === 'Reventa') {
      cantidadesReventa.set(linea.idProducto, (cantidadesReventa.get(linea.idProducto) || 0) + linea.cantidad);
    } else if (normalizarCategoria(producto.categoria_nombre) === 'pizza') {
      cantidadesPizza.set(linea.idProducto, (cantidadesPizza.get(linea.idProducto) || 0) + partesPizza(linea.cantidad, linea.tamano));
    } else if (normalizarCategoria(producto.categoria_nombre) === 'lasana') {
      cantidadesLasana.set(linea.idProducto, (cantidadesLasana.get(linea.idProducto) || 0) + linea.cantidad);
    }
    for (const [idProducto, requerido] of cantidadesPizza) {
      const producto = porId.get(idProducto);
      if (requerido > Number(producto.stock_partes ?? 0)) {
        throw errorStockPizza(producto.nombre, producto.stock_partes);
      }
    }
    if (productos.some((producto) => producto.estado !== 'Disponible')) {
      throw new AppError('Uno o más productos no existen o no están disponibles.', 400);
    }
  }
  for (const [idProducto, cantidad] of [...cantidadesReventa, ...cantidadesLasana]) {
    const producto = porId.get(idProducto);
    const stock = Number(producto.stock);
    if (cantidad > stock) {
      throw new AppError(
        stock === 0
          ? `«${producto.nombre}» está agotado`
          : `Solo quedan ${stock} unidades de «${producto.nombre}»`,
        409
      );
    }
  }

  const calculadas = lineas.map((linea) => {
    const producto = porId.get(linea.idProducto);
    const precio = precioYTamano(producto, linea.tamano);
    const subtotal = precio * linea.cantidad;
    if (!Number.isFinite(precio) || precio <= 0 || !Number.isFinite(subtotal)) {
      throw new AppError('El precio calculado no es válido.', 400);
    }
    return { ...linea, producto, precio, subtotal };
  });
  return calculadas;
}

async function resolverClienteToken(client, idUsuario) {
  const { rows: usuarios } = await client.query(
    `SELECT u.id_usuario,
            (
              LOWER(TRIM(r.nombre)) = 'administrador'
              OR EXISTS (
                SELECT 1
                  FROM tb_empleado e
                  JOIN tb_contratacion_empleado ce
                    ON ce.id_empleado = e.id_empleado
                   AND ${contratoVigenteSql('ce')}
                 WHERE e.id_usuario = u.id_usuario
                   AND e.estado = TRUE
              )
            ) AS es_personal
       FROM tb_usuarios u
       JOIN tb_roles r ON r.id_rol = u.id_rol
      WHERE u.id_usuario = $1 AND u.estado = TRUE AND r.estado = TRUE
      FOR UPDATE OF u`,
    [idUsuario]
  );
  const usuario = usuarios[0];
  if (!usuario) throw new AppError('La cuenta no tiene un perfil de cliente activo.', 403);

  const consultarPerfil = async () => {
    const { rows } = await client.query(
      'SELECT id_cliente, estado FROM tb_cliente WHERE id_usuario = $1 FOR UPDATE',
      [idUsuario]
    );
    return rows[0] ?? null;
  };

  let perfil = await consultarPerfil();
  if (!perfil && !usuario.es_personal) {
    throw new AppError('La cuenta no tiene un perfil de cliente activo.', 403);
  }
  if (!perfil) {
    await client.query(
      'INSERT INTO tb_cliente (id_usuario) VALUES ($1) ON CONFLICT (id_usuario) DO NOTHING',
      [idUsuario]
    );
    perfil = await consultarPerfil();
  }

  if (perfil && !perfil.estado && usuario.es_personal) {
    await client.query(
      'UPDATE tb_cliente SET estado = TRUE WHERE id_usuario = $1 AND estado = FALSE',
      [idUsuario]
    );
    perfil = await consultarPerfil();
  }
  if (!perfil || !perfil.estado) {
    throw new AppError('La cuenta no tiene un perfil de cliente activo.', 403);
  }
  return perfil.id_cliente;
}

async function resolverOCrearClientePanel(client, datos) {
  // Serializa altas concurrentes del mismo documento incluso si todavía no existe fila que bloquear.
  await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`cliente-documento:${datos.numeroDocumento}`]);
  const { rows } = await client.query(
    `SELECT u.id_usuario, u.id_rol, r.nombre AS rol, c.id_cliente, c.estado AS cliente_estado
       FROM tb_usuarios u
       JOIN tb_roles r ON r.id_rol = u.id_rol
       LEFT JOIN tb_cliente c ON c.id_usuario = u.id_usuario
      WHERE u.id_usuario = $1
      FOR UPDATE OF u`,
    [datos.numeroDocumento]
  );
  if (rows[0]) {
    if (rows[0].rol !== 'Cliente') throw new AppError('El documento ya pertenece a una cuenta que no es cliente.', 409);
    if (!rows[0].id_cliente) {
      const creado = await client.query(
        'INSERT INTO tb_cliente (id_usuario) VALUES ($1) RETURNING id_cliente',
        [datos.numeroDocumento]
      );
      return creado.rows[0].id_cliente;
    }
    if (!rows[0].cliente_estado) throw new AppError('El cliente está inactivo.', 409);
    return rows[0].id_cliente;
  }
  const { rows: rolRows } = await client.query("SELECT id_rol FROM tb_roles WHERE nombre = 'Cliente' AND estado = TRUE");
  if (!rolRows[0]) throw new AppError('No está configurado el rol Cliente.', 500);
  // Alta solicitada desde Nuevo pedido sin correo: ambos campos quedan NULL como exige ck_usuarios_cuenta.
  await client.query(
    `INSERT INTO tb_usuarios (id_usuario, tipo_documento, nombre, correo, contrasena, id_rol)
     VALUES ($1, $2, $3, NULL, NULL, $4)`,
     [datos.numeroDocumento, datos.tipoDocumento, normalizarNombre(datos.nombre), rolRows[0].id_rol]
  );
  const cliente = await client.query(
    'INSERT INTO tb_cliente (id_usuario) VALUES ($1) RETURNING id_cliente',
    [datos.numeroDocumento]
  );
  return cliente.rows[0].id_cliente;
}

async function cargarProductosParaVenta(client, lineas) {
  const ids = lineas.map((linea) => linea.idProducto);
  const { rows } = await client.query(
    `SELECT p.id_producto, p.id_categoria, p.nombre, p.tipo, p.precio_venta,
            p.unidad_venta, p.stock, p.stock_partes,
            p.precio_grande, p.estado, c.nombre AS categoria_nombre,
            c.estado AS categoria_activa
       FROM tb_productos p
       JOIN tb_categoria_productos c ON c.id_categoria = p.id_categoria
      WHERE p.id_producto = ANY($1::integer[])
      ORDER BY p.id_producto
      FOR UPDATE OF p`,
    [ids]
  );
  return validarProductosDeBase(lineas, rows);
}

async function descontarInventarioVentaPanel(client, lineas) {
  for (const linea of lineas) {
    const producto = linea.producto;
    const esPizza = normalizarCategoria(producto.categoria_nombre) === 'pizza';
    const columnaStock = esPizza ? 'stock_partes' : 'stock';
    const cantidad = esPizza ? partesPizza(linea.cantidad, linea.tamano) : linea.cantidad;
    const { rows } = await client.query(
      `UPDATE tb_productos SET ${columnaStock} =       ${columnaStock} - $1::int
              WHERE id_producto = $2 AND ${columnaStock} >= $1::int
        RETURNING id_producto`,
      [cantidad, linea.idProducto]
    );
    if (!rows[0]) {
      if (esPizza) {
        throw errorStockPizza(producto.nombre, producto.stock_partes);
      }
      throw new AppError(`Stock insuficiente para ${producto.nombre}.`, 409);
    }
  }
}

function mapearError(error) {
  if (error instanceof AppError) return error;
  if (error?.code === '23505') {
    console.error('Restricción única en ventas:', error.code, error.table, error.constraint, error.detail);
    return new AppError('Ya existe un registro con esos datos.', 409);
  }
  if (error?.code === '23503' || error?.code === '23514' || error?.code === '22P02') {
    console.error('Restricción/valor inválido en operación de ventas:', error.code, error.constraint);
    return new AppError('Los datos de la venta no cumplen las reglas de la base de datos.', 400);
  }
  console.error('Error de base de datos en ventas:', error?.code, error?.constraint);
  console.error(error);
  return new AppError('No se pudo completar la operación de ventas.', 503);
}

async function crearVentaEnTransaccion({ client, idCliente, horaRecogida, lineas, pago, ventaPanel = false, preciosEsperados, minutosPreparacion = MINUTOS_CALENTAMIENTO_PEDIDO }) {
  // El panel registra una venta de producto listo para entrega inmediata. La
  // tienda conserva la hora automática de preparación cuando no viene una.
  const momento = horaRecogida ? validarFechaRecogida(horaRecogida) : fechaHoraBogota();
  const horaFinal = horaRecogida || (ventaPanel
    ? momento.timestamp.slice(11, 19)
    : horaAutoPreparacion());
  const productosCalculados = await cargarProductosParaVenta(client, lineas);
  if (preciosEsperados && productosCalculados.some((linea, i) => linea.precio !== preciosEsperados[i])) {
    throw new AppError('Cambió el precio de un producto.', 409);
  }
  const requiereProduccion = ventaPanel && productosCalculados.some((linea) => linea.producto.tipo === 'Elaborado');
  const total = productosCalculados.reduce((suma, linea) => suma + linea.subtotal, 0);
  if (!Number.isFinite(total) || total < 0) throw new AppError('El total calculado no es válido.', 400);
  const venta = await client.query(
    `INSERT INTO tb_venta (id_cliente, fecha, hora_recogida, monto, estado, fecha_estado, venta_local)
     VALUES ($1::int, $2::timestamp, $3::time, $4::numeric, $5::text, $2::timestamp, $6::boolean)
     RETURNING id_venta, id_cliente, to_char(fecha, 'YYYY-MM-DD"T"HH24:MI:SS.US') AS fecha, hora_recogida, monto, estado,
               to_char(fecha_estado, 'YYYY-MM-DD"T"HH24:MI:SS.US') AS fecha_estado, venta_local,
               to_char(fecha_estado + $7::int * interval '1 minute', 'HH24:MI') AS hora_completado_local`,
    [idCliente, momento.timestamp, horaFinal, total, ventaPanel ? ESTADOS_VENTA.POR_ENTREGAR : ESTADOS_VENTA.POR_VERIFICAR, ventaPanel,
      requiereProduccion ? minutosPreparacion : MINUTOS_COMPLETAR_VENTA_LOCAL]
  );
  const idVenta = venta.rows[0].id_venta;
  for (const linea of productosCalculados) {
    await client.query(
      `INSERT INTO tb_detalle_venta
         (id_venta, id_producto, cantidad, precio_unitario, sub_total, tamano)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [idVenta, linea.idProducto, linea.cantidad, linea.precio, linea.subtotal, linea.tamano]
    );
  }
  const montoPagadoInicial = ventaPanel ? total : 0;
  const pagoInsertado = await client.query(
    `INSERT INTO tb_pagos
       (id_venta, tipo, comprobante, cantidad_pagar, depositado, faltante, estado,
        monto_declarado, monto_confirmado)
     VALUES ($1, $2, $3, $4, $5, $4::numeric - $5::numeric, $6, $7, $8) RETURNING id_pago`,
    [idVenta, pago.tipo, pago.comprobante, total, montoPagadoInicial, ventaPanel ? 'Verificado' : 'Pendiente',
      pago.montoDeclarado ?? null, montoPagadoInicial > 0 && Number.isSafeInteger(montoPagadoInicial) ? montoPagadoInicial : null]
  );
  if (ventaPanel) {
    await descontarInventarioVentaPanel(client, productosCalculados);
    if (requiereProduccion) {
      await crearOrdenProduccion(client, idVenta, { inventarioYaDescontado: true, minutosPreparacion });
    }
  }
  return {
    ...venta.rows[0],
    id_venta: Number(idVenta),
    pagos: [{
      id_pago: Number(pagoInsertado.rows[0].id_pago),
      tipo: pago.tipo,
      comprobante: pago.comprobante,
      depositado: montoPagadoInicial,
      monto_declarado: pago.montoDeclarado ?? null,
    }],
  };
}

export async function crearVentaPendienteChatbot(client, propuesta) {
  const { rows } = await client.query(
    'SELECT c.id_cliente FROM tb_cliente c JOIN tb_usuarios u USING(id_usuario) JOIN tb_roles r USING(id_rol)' +
      ' WHERE c.id_cliente=$1 AND c.estado AND u.estado AND r.estado FOR SHARE OF c,u,r',
    [propuesta.clienteId],
  );
  if (!rows.length) throw new AppError('El cliente ya no está disponible.', 409);
  return crearVentaEnTransaccion({
    client, idCliente: propuesta.clienteId, lineas: propuesta.lineas, horaRecogida: propuesta.horaRecogida,
    pago: { tipo: propuesta.pago, comprobante: null }, preciosEsperados: propuesta.precios,
  });
}

export async function crearVentaCliente(idUsuario, entrada, claveSolicitada = null) {
  const { lineas, pago, horaRecogida } = entrada;
  const idArchivo = idReferenciaComprobante(pago.comprobante);
  if (!idArchivo) throw new AppError('Se requiere un comprobante subido por esta cuenta.', 400, 'COMPROBANTE_REFERENCIA_INVALIDA');
  const clave = claveSolicitada ? 'cliente:' + claveSolicitada : 'archivo:' + idArchivo;
  const lineasCanonicas = lineas.map(l => [l.idProducto, l.tamano, l.cantidad])
    .sort((a, b) => a[0] - b[0] || String(a[1]).localeCompare(String(b[1])) || a[2] - b[2]);
  const hash = createHash('sha256').update(JSON.stringify([horaRecogida, lineasCanonicas, pago])).digest('hex');
  try {
    const resultado = await transaction(async client => {
      // resolverClienteToken bloquea la cuenta hasta finalizar la transacción.
      const idCliente = await resolverClienteToken(client, idUsuario);
      const { rows: [anterior] } = await client.query(`
        SELECT checkout_hash, checkout_respuesta FROM tb_venta WHERE id_cliente = $1 AND checkout_clave = $2
      `, [idCliente, clave]);
      if (anterior) {
        if (anterior.checkout_hash !== hash) {
          throw new AppError('La clave ya se usó con datos diferentes.', 409, 'IDEMPOTENCIA_CONFLICTO');
        }
        return { venta: anterior.checkout_respuesta, repetida: true };
      }

      const venta = await crearVentaEnTransaccion({ client, idCliente, ...entrada });
      await asociarComprobante(client, pago.comprobante, idUsuario, venta.id_venta);
      await client.query(`
        UPDATE tb_venta SET checkout_clave = $1, checkout_hash = $2, checkout_respuesta = $3
         WHERE id_venta = $4
      `, [clave, hash, JSON.stringify(venta), venta.id_venta]);
      return { venta, repetida: false };
    });
    if (!resultado.repetida) {
      const idVenta = resultado.venta.id_venta;
      void notificarEstadoPedido(idVenta);
      void notificarPersonalPush('Ventas', 'Ventas', {
        eventId: `pedido-nuevo:${idVenta}`,
        tag: `pedido:${idVenta}`,
        type: 'pedido_nuevo',
        title: 'Nuevo pedido',
        body: `Recibiste el pedido #${idVenta}.`,
        orderId: String(idVenta),
        state: 'Por verificar',
      });
      void notificarPersonalWeb({
        modulo: 'Ventas',
        titulo: 'Nuevo pedido',
        mensaje: `Recibiste el pedido #${idVenta}.`,
        tipo: 'pedido_nuevo',
        referencia: idVenta,
        claveEvento: `pedido-nuevo:${idVenta}`,
      });
    }
    return { ...resultado.venta, repetida: resultado.repetida };
  } catch (error) { throw mapearError(error); }
}

export async function crearVentaPanel(datosCliente, entrada, idUsuario) {
  try {
    const venta = await transaction(async (client) => {
      const idCliente = await resolverOCrearClientePanel(client, datosCliente);
      const venta = await crearVentaEnTransaccion({ client, idCliente, ...entrada, ventaPanel: true });
      if (entrada.pago.comprobante) await asociarComprobante(client, entrada.pago.comprobante, idUsuario, venta.id_venta);
      return venta;
    });
    void notificarEstadoPedido(venta.id_venta);
    void notificarPersonalWeb({
      modulo: 'Ventas',
      titulo: 'Nueva venta',
      mensaje: `Se registró la venta #${venta.id_venta}.`,
      tipo: 'venta_nueva',
      referencia: venta.id_venta,
      claveEvento: `venta-panel:${venta.id_venta}`,
    });
    return venta;
  } catch (error) { throw mapearError(error); }
}

async function consultarResumenPagos(consultar, idVenta, titular) {
  const { rows } = await consultar(
    `SELECT v.monto AS total, p.recibido, p.en_revision,
            greatest(v.monto - p.recibido, 0) AS falta,
            greatest(p.recibido - v.monto, 0) AS saldo_a_favor, p.pagos
       FROM tb_venta v
       CROSS JOIN LATERAL (
         SELECT coalesce(sum(monto_confirmado), 0) AS recibido,
                coalesce(sum(monto_declarado) FILTER (WHERE monto_confirmado IS NULL), 0) AS en_revision,
                coalesce(json_agg(
                  json_build_object('id_pago', id_pago, 'id_venta', id_venta, 'tipo', tipo,
                    'comprobante', comprobante, 'fecha', to_char(fecha, 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'), 'estado', estado,
                    'monto_declarado', monto_declarado, 'monto_confirmado', monto_confirmado)
                  ORDER BY id_pago), '[]'::json) AS pagos
           FROM tb_pagos WHERE id_venta = v.id_venta
       ) p
      WHERE v.id_venta = $1
        AND ($2::text IS NULL OR EXISTS (
          SELECT 1 FROM tb_cliente c
           WHERE c.id_cliente = v.id_cliente AND c.id_usuario::text = $2
        ))`,
    [idVenta, titular ?? null]
  );
  const resumen = rows[0];
  if (!resumen) throw new AppError('Venta no encontrada.', 404);
  return {
    total: Number(resumen.total),
    recibido: Number(resumen.recibido),
    en_revision: Number(resumen.en_revision),
    falta: Number(resumen.falta),
    saldo_a_favor: Number(resumen.saldo_a_favor),
    pagos: resumen.pagos.map(pago => ({
      ...pago,
      comprobante: idReferenciaComprobante(pago.comprobante) ? pago.comprobante : null,
    })),
  };
}

export function obtenerResumenPagos(idVenta, titular) {
  return consultarResumenPagos(query, idVenta, titular);
}

export async function confirmarPagoVenta(idVenta, idPago, montoConfirmado) {
  try {
    const resumen = await transaction(async (client) => {
      const { rows: [venta] } = await client.query(
        'SELECT estado FROM tb_venta WHERE id_venta = $1 FOR UPDATE',
        [idVenta]
      );
      if (!venta) throw new AppError('Venta no encontrada.', 404);
      if (![ESTADOS_VENTA.POR_VERIFICAR, ESTADOS_VENTA.EN_ESPERA].includes(venta.estado)) {
        throw new AppError('Solo puedes confirmar pagos de ventas Por verificar o En espera.', 409);
      }
      const { rows: [pago] } = await client.query(
        'SELECT monto_confirmado, estado FROM tb_pagos WHERE id_venta = $1 AND id_pago = $2',
        [idVenta, idPago]
      );
      if (!pago) throw new AppError('Pago no encontrado en esta venta.', 404);
      if (pago.estado === 'Rechazado') throw new AppError('El pago está rechazado.', 409);
      if (pago.monto_confirmado !== null) throw new AppError('Este pago ya está confirmado.', 409);
      await client.query(
        `UPDATE tb_pagos SET monto_confirmado = $3, depositado = $4, estado = 'Verificado'
          WHERE id_venta = $1 AND id_pago = $2`,
        [idVenta, idPago, montoConfirmado, montoConfirmado]
      );
      const resumen = await consultarResumenPagos(client.query.bind(client), idVenta);
      await client.query(
        'UPDATE tb_pagos SET faltante = $2 WHERE id_pago = $1',
        [resumen.pagos.at(-1).id_pago, resumen.falta]
      );
      return resumen;
    });
    void notificarClientePush(idVenta, {
      eventId: `pago-verificado:${idPago}`,
      tag: `pedido:${idVenta}`,
      type: 'pago_verificado',
      title: 'Pago verificado',
      body: `Confirmamos el pago del pedido #${idVenta}.`,
      orderId: String(idVenta),
      state: 'Verificado',
    });
    return resumen;
  } catch (error) { throw mapearError(error); }
}

export async function verificarVenta(idVenta, datos) {
  let emailPendiente = null;
  try {
    const resultado = await transaction(async (client) => {
      const { rows } = await client.query(
        `SELECT v.id_venta, v.id_cliente, v.fecha, v.hora_recogida, v.monto, v.estado,
                c.id_usuario, u.nombre, u.correo
           FROM tb_venta v
           JOIN tb_cliente c ON c.id_cliente = v.id_cliente
           JOIN tb_usuarios u ON u.id_usuario = c.id_usuario
          WHERE v.id_venta = $1
          FOR UPDATE OF v`,
        [idVenta]
      );
      const venta = rows[0];
      if (!venta) throw new AppError('Venta no encontrada.', 404);
      const accion = datos.accion;
      const hacia = accion === 'aceptar' ? ESTADOS_VENTA.POR_ENTREGAR
        : accion === 'monto_faltante' ? ESTADOS_VENTA.EN_ESPERA : ESTADOS_VENTA.ANULADO;
      const reenviarAviso = accion === 'monto_faltante' && venta.estado === ESTADOS_VENTA.EN_ESPERA;
      if (!reenviarAviso && !puedeTransicionarVenta(venta.estado, hacia)) {
        throw new AppError(`Transición no permitida: ${venta.estado} → ${hacia}.`, 409);
      }
      let ordenId = null;
      let motivoRechazo = null;
      let anuladoPor = null;
      if (accion === 'aceptar') {
        const { falta } = await consultarResumenPagos(client.query.bind(client), idVenta);
        if (falta > 0) throw new AppError(`No puedes aceptar la venta. Faltan ${falta} pesos por recibir.`, 409);
        await client.query(
          'UPDATE tb_pagos SET faltante = 0 WHERE id_venta = $1',
          [idVenta]
        );
        ordenId = await crearOrdenProduccion(client, idVenta);
      } else if (accion === 'monto_faltante') {
        const { total, recibido, falta, pagos } = await consultarResumenPagos(client.query.bind(client), idVenta);
        if (falta === 0) throw new AppError('No puedes pedir dinero faltante. La venta ya está pagada.', 409);
        const ultimoPago = pagos.at(-1);
        if (ultimoPago) {
          await client.query('UPDATE tb_pagos SET faltante = $2 WHERE id_pago = $1', [ultimoPago.id_pago, falta]);
        }
        emailPendiente = {
          correo: venta.correo,
          nombre: venta.nombre,
          id: Number(venta.id_venta),
          total,
          pagado: recibido,
          faltante: falta,
          // Medio con el que pagó el cliente: el QR del correo codifica esa
          // misma cuenta (fallback Nequi si no quedó registrado).
          tipo: ultimoPago?.tipo,
        };
      } else {
        // Rechazo: motivo obligatorio (lista válida o "Otro: <texto>"), pagos
        // marcados como Rechazado y la venta queda a nombre de quien rechazó.
        motivoRechazo = validarMotivoRechazo(datos.motivo);
        anuladoPor = ANULADO_POR_ADMIN;
        await client.query(`UPDATE tb_pagos SET estado = 'Rechazado' WHERE id_venta = $1`, [idVenta]);
      }
      const { rows: actualizadas } = await client.query(
        `UPDATE tb_venta SET estado = $1, fecha_estado = $2, motivo_rechazo = $3, anulado_por = $4
          WHERE id_venta = $5
          RETURNING id_venta, id_cliente, to_char(fecha, 'YYYY-MM-DD"T"HH24:MI:SS.US') AS fecha, hora_recogida, monto, estado,
               to_char(fecha_estado, 'YYYY-MM-DD"T"HH24:MI:SS.US') AS fecha_estado, motivo_rechazo, anulado_por`,
        [hacia, fechaHoraBogota().timestamp, motivoRechazo, anuladoPor, idVenta]
      );
      return { ...actualizadas[0], id_orden_produccion: ordenId };
    });
    if (emailPendiente) void enviarAvisoMontoFaltante(emailPendiente);
    if (datos.accion === 'aceptar' || datos.accion === 'rechazar') {
      void notificarEstadoPedido(idVenta);
      void notificarPersonalWeb({
        modulo: 'Ventas',
        titulo: datos.accion === 'rechazar' ? 'Pedido cancelado' : 'Pedido actualizado',
        mensaje: datos.accion === 'rechazar'
          ? `Se rechazó el pedido #${idVenta}.`
          : `El pedido #${idVenta} fue confirmado.`,
        tipo: datos.accion === 'rechazar' ? 'pedido_cancelado' : 'pedido_cambio',
        referencia: idVenta,
        claveEvento: `pedido-${datos.accion}:${idVenta}:${resultado.fecha_estado}`,
      });
    }
    return resultado;
  } catch (error) { throw mapearError(error); }
}

/** Devolución que corresponde según el motivo de la anulación: "Cliente canceló
    el pedido" deja el 20 % en la pizzería (se devuelve el 80 %); el error del
    local, la falta de producto y "Otro" devuelven el 100 % del total. */
const porcentajeReembolso = (motivo) => (motivo === 'Cliente canceló el pedido' ? 0.8 : 1);

async function devolverInventarioVentaPanel(client, idVenta) {
  const { rows: lineas } = await client.query(
    `SELECT dv.id_producto, dv.cantidad, dv.tamano, p.tipo,
            c.nombre AS categoria_nombre, p.nombre
       FROM tb_detalle_venta dv
       JOIN tb_productos p ON p.id_producto = dv.id_producto
       JOIN tb_categoria_productos c ON c.id_categoria = p.id_categoria
      WHERE dv.id_venta = $1
      ORDER BY dv.id_detalle_venta
      FOR UPDATE OF p`,
    [idVenta]
  );
  for (const linea of lineas) {
    const esPizza = normalizarCategoria(linea.categoria_nombre) === 'pizza';
    if (esPizza && !['Mediana', 'Grande'].includes(linea.tamano)) {
      throw new AppError(`No se puede devolver el stock de ${linea.nombre} sin tamaño válido.`, 409);
    }
    const columnaStock = esPizza ? 'stock_partes' : 'stock';
    await client.query(
      `UPDATE tb_productos SET ${columnaStock} =       ${columnaStock} + $1::int
        WHERE id_producto = $2`,
      [esPizza ? partesPizza(Number(linea.cantidad), linea.tamano) : linea.cantidad, linea.id_producto]
    );
  }
}

/**
 * Anula una venta desde el listado del panel, TODO en una sola transacción:
 *
 * 1. bloquea la fila y exige un estado anulable (incluidas ventas antiguas
 *    del panel ya completadas) y menos de 10 minutos desde `tb_venta.fecha`. Los 10
 *    minutos se miden AQUÍ, contra el reloj de la base en la misma convención
 *    con la que se guardó esa fecha (hora naive de Bogotá), nunca con el
 *    reloj del navegador.
 * 2. deja la venta en 'Anulado' con `motivo_rechazo`, `anulado_por` =
 *    'Administrador', `monto_reembolso` y `comprobante_anulacion`, y marca
 *    sus pagos como 'Rechazado'.
 * 3. cancela la orden de producción pendiente y devuelve el stock una sola vez.
 */
export async function anularVenta(idVenta, datos, idUsuario) {
  try {
    const resultado = await transaction(async (client) => {
      const { rows } = await client.query(
        `SELECT v.id_venta, v.fecha, v.monto, v.estado, v.venta_local,
                EXTRACT(EPOCH FROM ((now() AT TIME ZONE 'America/Bogota') - v.fecha)) AS transcurridos
           FROM tb_venta v
          WHERE v.id_venta = $1::int
          FOR UPDATE OF v`,
        [idVenta]
      );
      const venta = rows[0];
      if (!venta) throw new AppError('Venta no encontrada.', 404);
      const ventaPanelCompletada = venta.estado === ESTADOS_VENTA.COMPLETADO;
      if (!ventaPanelCompletada && !puedeTransicionarVenta(venta.estado, ESTADOS_VENTA.ANULADO)) {
        throw new AppError(`Transición no permitida: ${venta.estado} → Anulado.`, 409);
      }
      const transcurridos = Number(venta.transcurridos ?? 0);
      if (!Number.isFinite(transcurridos) || transcurridos >= SEGUNDOS_ANULACION) {
        throw new AppError('Solo se puede anular en los primeros 10 minutos después de crear la venta.', 409);
      }

      const motivo = validarMotivoAnulacion(datos.motivo);
      if (datos.comprobante) await asociarComprobante(client, datos.comprobante, idUsuario, idVenta);
      const monto = Number(venta.monto);
      const montoReembolso = Math.round(monto * porcentajeReembolso(motivo) * 100) / 100;

      let idOrdenCancelada = null;
      if (venta.venta_local) {
        idOrdenCancelada = await cancelarOrdenProduccionDeVenta(client, idVenta, {
          devolverStock: false,
          preservarCompletada: true,
        });
        await devolverInventarioVentaPanel(client, idVenta);
      } else if (ventaPanelCompletada) {
        const { rows: ordenes } = await client.query(
          `SELECT id_orden_produccion, historial FROM tb_orden_produccion
            WHERE id_venta = $1::int AND tipo = 'Pedido'
            ORDER BY id_orden_produccion LIMIT 1 FOR UPDATE`,
          [idVenta]
        );
        const historial = ordenes[0]?.historial;
        const esOrdenPanel = Array.isArray(historial) && historial.some((evento) => evento.origen === 'venta_panel');
        if (ordenes[0] && !esOrdenPanel) {
          throw new AppError('La venta completada ya tiene una orden de producción y no puede anularse por este flujo.', 409);
        }
        if (ordenes[0]) {
          idOrdenCancelada = await cancelarOrdenProduccionDeVenta(client, idVenta, {
            devolverStock: false,
            preservarCompletada: true,
          });
        }
        await devolverInventarioVentaPanel(client, idVenta);
      }

      if (!venta.venta_local && venta.estado === ESTADOS_VENTA.POR_ENTREGAR) {
        idOrdenCancelada = await cancelarOrdenProduccionDeVenta(client, idVenta);
      }
      await client.query(`UPDATE tb_pagos SET estado = 'Rechazado' WHERE id_venta = $1`, [idVenta]);

      const { rows: actualizada } = await client.query(
        `UPDATE tb_venta
            SET estado = $1, fecha_estado = $2, motivo_rechazo = $3, anulado_por = $4,
                monto_reembolso = $5, comprobante_anulacion = $6
          WHERE id_venta = $7
          RETURNING id_venta, id_cliente, to_char(fecha, 'YYYY-MM-DD"T"HH24:MI:SS.US') AS fecha, hora_recogida, monto, estado,
               to_char(fecha_estado, 'YYYY-MM-DD"T"HH24:MI:SS.US') AS fecha_estado,
                    motivo_rechazo, anulado_por, monto_reembolso, comprobante_anulacion`,
        [
          ESTADOS_VENTA.ANULADO,
          fechaHoraBogota().timestamp,
          motivo,
          ANULADO_POR_ADMIN,
          montoReembolso,
          datos.comprobante ?? null,
          idVenta,
        ]
      );
      return { ...actualizada[0], id_orden_produccion_cancelada: idOrdenCancelada };
    });
    void notificarEstadoPedido(idVenta);
    void notificarPersonalWeb({
      modulo: 'Ventas',
      titulo: 'Pedido cancelado',
      mensaje: `Se canceló el pedido #${idVenta}.`,
      tipo: 'pedido_cancelado',
      referencia: idVenta,
      claveEvento: `pedido-cancelado-admin:${idVenta}:${resultado.fecha_estado}`,
    });
    return resultado;
  } catch (error) { throw mapearError(error); }
}

/** Cancelación del cliente desde "Mis pedidos": mismo camino que
    `anularVenta` pero sin permiso de panel. Sólo la dueña de la venta puede
    hacerlo, dentro de los primeros 10 minutos, con el motivo fijo
    'Cliente canceló el pedido' (reembolso del 80 %) y `anulado_por='Cliente'`,
    que es lo que el panel pinta como "Cancelado por el cliente". */
export const MOTIVO_CANCELACION_CLIENTE = 'Cliente canceló el pedido';

export async function cancelarVentaCliente(idVenta, idUsuario) {
  try {
    const resultado = await transaction(async (client) => {
      const { rows } = await client.query(
        `SELECT v.id_venta, v.fecha, v.monto, v.estado, v.venta_local,
                EXTRACT(EPOCH FROM ((now() AT TIME ZONE 'America/Bogota') - v.fecha)) AS transcurridos
           FROM tb_venta v
           JOIN tb_cliente c ON c.id_cliente = v.id_cliente
          WHERE v.id_venta = $1::int AND c.id_usuario::text = $2::text AND c.estado = TRUE
          FOR UPDATE OF v`,
        [idVenta, idUsuario]
      );
      const venta = rows[0];
      // Mismo mensaje en "no existe" y "no es tuya": no se filtra qué ventas
      // existen para otros usuarios.
      if (!venta) throw new AppError('Venta no encontrada.', 404);
      if (!(venta.venta_local && venta.estado === ESTADOS_VENTA.COMPLETADO)
          && !puedeTransicionarVenta(venta.estado, ESTADOS_VENTA.ANULADO)) {
        throw new AppError(`Tu pedido ${idVenta} ya no se puede cancelar (${venta.estado}).`, 409);
      }
      const transcurridos = Number(venta.transcurridos ?? 0);
      if (!Number.isFinite(transcurridos) || transcurridos >= SEGUNDOS_ANULACION) {
        throw new AppError('Solo puedes cancelar el pedido en los primeros 10 minutos.', 409);
      }
      const montoReembolso = Math.round(Number(venta.monto) * 0.8 * 100) / 100;
      let idOrdenCancelada = null;
      if (venta.venta_local) {
        idOrdenCancelada = await cancelarOrdenProduccionDeVenta(client, idVenta, {
          devolverStock: false,
          preservarCompletada: true,
        });
        await devolverInventarioVentaPanel(client, idVenta);
      } else if (venta.estado === ESTADOS_VENTA.POR_ENTREGAR) {
        idOrdenCancelada = await cancelarOrdenProduccionDeVenta(client, idVenta);
      }
      await client.query(`UPDATE tb_pagos SET estado = 'Rechazado' WHERE id_venta = $1`, [idVenta]);
      const { rows: actualizada } = await client.query(
        `UPDATE tb_venta
            SET estado = $1, fecha_estado = $2, motivo_rechazo = $3, anulado_por = $4,
                monto_reembolso = $5, comprobante_anulacion = NULL
          WHERE id_venta = $6
          RETURNING id_venta, id_cliente, to_char(fecha, 'YYYY-MM-DD"T"HH24:MI:SS.US') AS fecha, hora_recogida, monto, estado,
               to_char(fecha_estado, 'YYYY-MM-DD"T"HH24:MI:SS.US') AS fecha_estado,
                    motivo_rechazo, anulado_por, monto_reembolso`,
        [
          ESTADOS_VENTA.ANULADO,
          fechaHoraBogota().timestamp,
          MOTIVO_CANCELACION_CLIENTE,
          ANULADO_POR_CLIENTE,
          montoReembolso,
          idVenta,
        ]
      );
      return { ...actualizada[0], id_orden_produccion_cancelada: idOrdenCancelada };
    });
    void notificarEstadoPedido(idVenta);
    void notificarPersonalPush('Ventas', 'Ventas', {
      eventId: `pedido-cancelado-cliente:${idVenta}`,
      tag: `pedido:${idVenta}`,
      type: 'pedido_cancelado_cliente',
      title: 'Pedido cancelado por el cliente',
      body: `El cliente canceló el pedido #${idVenta}.`,
      orderId: String(idVenta),
      state: 'Anulado',
    });
    void notificarPersonalWeb({
      modulo: 'Ventas',
      titulo: 'Pedido cancelado',
      mensaje: `El cliente canceló el pedido #${idVenta}.`,
      tipo: 'pedido_cancelado',
      referencia: idVenta,
      claveEvento: `pedido-cancelado-cliente:${idVenta}`,
    });
    return resultado;
  } catch (error) { throw mapearError(error); }
}

/** Devolución (§6): el panel marca una venta COMO devuelta y queda pendiente
    de gestionar. Sólo cambia el estado de la venta y abre la fila en
    tb_devolucion; el detalle y la venta de reemplazo se registran al
    confirmar, en `resolverDevolucion`. */
export async function marcarDevolucion(idVenta) {
  try {
    return await transaction(async (client) => {
      const { rows } = await client.query(
        `SELECT id_venta, estado FROM tb_venta WHERE id_venta = $1 FOR UPDATE`,
        [idVenta]
      );
      const venta = rows[0];
      if (!venta) throw new AppError('Venta no encontrada.', 404);
      // Idempotente: si la venta YA está en Devolucion sólo se asegura la fila
      // (caso de una devolución marcada antes de que existiera tb_devolucion).
      if (venta.estado !== ESTADOS_VENTA.DEVOLUCION
        && !puedeTransicionarVenta(venta.estado, ESTADOS_VENTA.DEVOLUCION)) {
        throw new AppError(`Transición no permitida: ${venta.estado} → Devolucion.`, 409);
      }
      // Idempotente: si ya tenía devolución abierta, no se duplica la fila.
      const { rows: existente } = await client.query(
        `SELECT id_devolucion FROM tb_devolucion WHERE id_venta = $1 LIMIT 1`,
        [idVenta]
      );
      let idDevolucion = existente[0] ? Number(existente[0].id_devolucion) : null;
      if (!idDevolucion) {
        // Fecha explícita en hora de Bogotá (igual que tb_venta.fecha): el
        // DEFAULT now() de la BD guardaría UTC en Neon y descuadraría el día.
        const { rows: creada } = await client.query(
          `INSERT INTO tb_devolucion (id_venta, fecha, tipo, monto, nota, estado)
           VALUES ($1, $2, 'Devuelta', 0, NULL, 'Pendiente')
           RETURNING id_devolucion`,
          [idVenta, fechaHoraBogota().timestamp]
        );
        idDevolucion = Number(creada[0].id_devolucion);
      }
      const { rows: actualizada } = await client.query(
        `UPDATE tb_venta SET estado = $1, fecha_estado = $2
          WHERE id_venta = $3
          RETURNING id_venta, id_cliente, to_char(fecha, 'YYYY-MM-DD"T"HH24:MI:SS.US') AS fecha, hora_recogida, monto, estado,
               to_char(fecha_estado, 'YYYY-MM-DD"T"HH24:MI:SS.US') AS fecha_estado`,
        [ESTADOS_VENTA.DEVOLUCION, fechaHoraBogota().timestamp, idVenta]
      );
      return { ...actualizada[0], id_devolucion: idDevolucion };
    });
  } catch (error) { throw mapearError(error); }
}

const CAMBIO_SABOR = 'Cambio de sabor';

// El motivo queda en las líneas y la devolución enlaza su venta de reemplazo.
const existeCambioSabor = (idVentaSql) => `EXISTS (
  SELECT 1
    FROM tb_devolucion previa
    JOIN tb_detalle_devolucion linea ON linea.id_devolucion = previa.id_devolucion
   WHERE previa.estado = 'Resuelta'
     AND linea.motivo = '${CAMBIO_SABOR}'
     AND (previa.id_venta = ${idVentaSql} OR previa.id_venta_reemplazo = ${idVentaSql})
)`;

/** Resolución de una devolución: registra línea por línea lo que devuelve el
    cliente (tb_detalle_devolucion) y, si hay canje, crea la NUEVA VENTA del
    mismo cliente con esos productos + su orden de producción. Ese era el
    hueco del flujo: el canje sólo creaba la orden, sin venta asociada, así
    que la pizzería entregaba producto sin registrar ingreso ni pedido.
    La venta de reemplazo nace "Por entregar" con su pago ya verificado (el
    cliente ya pagó el original) y `tb_devolucion.id_venta_reemplazo` la
    enlaza para siempre. */
export async function resolverDevolucion(idDevolucion, datos) {
  try {
    return await transaction(async (client) => {
      const { rows } = await client.query(
        `SELECT d.id_devolucion, d.id_venta, d.estado,
                v.id_cliente, v.estado AS venta_estado, v.hora_recogida
           FROM tb_devolucion d
           JOIN tb_venta v ON v.id_venta = d.id_venta
          WHERE d.id_devolucion = $1
          FOR UPDATE OF d, v`,
        [idDevolucion]
      );
      const dev = rows[0];
      if (!dev) throw new AppError('Devolución no encontrada.', 404);
      if (dev.venta_estado !== ESTADOS_VENTA.DEVOLUCION) {
        throw new AppError(`La venta ${dev.id_venta} no está en estado Devolucion.`, 409);
      }

      const entrada = validarResolverDevolucion(datos);
      const { tipo, nota, lineas, canje, monto, metodoReembolso } = entrada;
      if (lineas.some((linea) => linea.motivo === CAMBIO_SABOR)) {
        const { rows: historial } = await client.query(
          `SELECT ${existeCambioSabor('$1')} AS bloqueo_cambio_sabor`,
          [dev.id_venta]
        );
        if (historial[0].bloqueo_cambio_sabor) {
          throw new AppError('Esta venta ya tuvo un cambio de sabor', 409);
        }
      }
      if (dev.estado === 'Resuelta') throw new AppError('La devolución ya fue resuelta.', 409);

      // El producto de reemplazo debe existir y estar Disponible ANTES de
      // insertar el detalle: si no, la FK de id_producto_reemplazo revienta
      // con un 23503 genérico en vez de un mensaje claro.
      const idsReemplazo = [...new Set(
        lineas.map((linea) => linea.idProductoReemplazo).filter((id) => id != null),
      )];
      if (idsReemplazo.length > 0) {
        const { rows: reemplazos } = await client.query(
          `SELECT id_producto FROM tb_productos
            WHERE id_producto = ANY($1::integer[]) AND estado = 'Disponible'`,
          [idsReemplazo],
        );
        if (reemplazos.length !== idsReemplazo.length) {
          throw new AppError('El producto de reemplazo no existe o no está disponible.', 400);
        }
      }

      // ── 1. Detalle de lo devuelto, por línea de la venta original ──
      for (const linea of lineas) {
        const { rows: detalle } = await client.query(
          `SELECT dv.id_detalle_venta, dv.id_venta, dv.precio_unitario, dv.id_producto, dv.tamano,
                  p.nombre AS producto_nombre, p.unidad_venta, c.nombre AS categoria_nombre
             FROM tb_detalle_venta dv
             JOIN tb_productos p ON p.id_producto = dv.id_producto
             JOIN tb_categoria_productos c ON c.id_categoria = p.id_categoria
            WHERE dv.id_detalle_venta = $1 AND dv.id_venta = $2
            FOR UPDATE OF dv`,
          [linea.idDetalleVenta, dev.id_venta]
        );
        if (!detalle[0]) {
          throw new AppError(`El detalle ${linea.idDetalleVenta} no pertenece a la venta ${dev.id_venta}.`, 409);
        }
        await client.query(
          `INSERT INTO tb_detalle_devolucion
             (id_devolucion, id_detalle_venta, cantidad, precio, sub_total,
              motivo, descripcion_motivo, id_producto_reemplazo, cantidad_reemplazo, tamano_reemplazo)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
          [
            idDevolucion,
            linea.idDetalleVenta,
            linea.cantidad,
            detalle[0].precio_unitario,
            Number(detalle[0].precio_unitario) * linea.cantidad,
            linea.motivo,
            linea.descripcionMotivo,
            linea.idProductoReemplazo,
            linea.cantidadReemplazo,
            linea.tamanoReemplazo,
          ]
        );

        // «Producto malo» = pérdida en venta: queda como producto no conforme
        // (tipo Venta) en la misma transacción. No mueve stock.
        if (linea.motivo === 'Producto malo') {
          const fila = detalle[0];
          const nombre = fila.tamano ? `${fila.producto_nombre} — ${fila.tamano}` : fila.producto_nombre;
          await client.query(
            `INSERT INTO tb_productos_no_conformes
               (fecha_registro, tipo_no_conformidad, id_producto, id_venta, cantidad_afectada,
                unidad_medida, motivo, descripcion_detallada, estado, nombre, categoria,
                area_proceso, venta_ref, fecha_cierre)
             VALUES ($1, 'Venta', $2, $3, $4, $5, 'Pérdida en venta', $6, 'Completado', $7, $8,
                     'Ventas', $9, $1)`,
            [
              fechaHoraBogota().fecha,
              fila.id_producto,
              dev.id_venta,
              linea.cantidad,
              fila.unidad_venta,
              String(linea.descripcionMotivo || `Devolución #${idDevolucion}: producto malo`).slice(0, 500),
              String(nombre).slice(0, 200),
              String(fila.categoria_nombre ?? '').slice(0, 100) || null,
              String(dev.id_venta),
            ]
          );
        }
      }

      // ── 2. Venta de reemplazo del canje (lo que recibe el cliente) ──
      let idVentaReemplazo = null;
      let ordenReemplazo = null;
      if (canje.length > 0) {
        // Precios y disponibilidad con la misma rutina que una venta normal.
        const lineasCanje = canje.map((linea) => ({
          idProducto: linea.idProducto,
          cantidad: linea.cantidad,
          tamano: linea.tamano,
        }));
        const calculadas = await cargarProductosParaVenta(client, lineasCanje);
        const totalCanje = calculadas.reduce((suma, linea) => suma + linea.subtotal, 0);
        const momento = fechaHoraBogota();
        const horaReemplazo = horaAutoPreparacion();

        const { rows: ventaCreada } = await client.query(
          `INSERT INTO tb_venta (id_cliente, fecha, hora_recogida, monto, estado, fecha_estado)
           VALUES ($1, $2, $3, $4, $5, $2)
           RETURNING id_venta`,
          [dev.id_cliente, momento.timestamp, horaReemplazo, totalCanje, ESTADOS_VENTA.POR_ENTREGAR]
        );
        idVentaReemplazo = Number(ventaCreada[0].id_venta);

        for (const linea of calculadas) {
          await client.query(
            `INSERT INTO tb_detalle_venta
               (id_venta, id_producto, cantidad, precio_unitario, sub_total, tamano)
             VALUES ($1, $2, $3, $4, $5, $6)`,
            [idVentaReemplazo, linea.idProducto, linea.cantidad, linea.precio, linea.subtotal, linea.tamano]
          );
        }
        // El cliente ya pagó el pedido original: el pago del reemplazo queda
        // cubierto, para que la venta no aparezca exigiendo verificación.
        await client.query(
          `INSERT INTO tb_pagos
             (id_venta, tipo, comprobante, cantidad_pagar, depositado, faltante, estado, monto_confirmado)
           VALUES ($1, 'Efectivo', NULL, $2, $2, 0, 'Verificado', $3)`,
          [idVentaReemplazo, totalCanje, totalCanje > 0 && Number.isSafeInteger(totalCanje) ? totalCanje : null]
        );
        // Su orden de producción: el canje entra a cocina como cualquier pedido.
        ordenReemplazo = await crearOrdenProduccion(client, idVentaReemplazo);
      }

      // ── 3. Cierre de la devolución ──
      await client.query(
        `UPDATE tb_devolucion
            SET tipo = $1, monto = $2, nota = $3, estado = 'Resuelta',
                id_venta_reemplazo = $4, metodo_reembolso = $5
          WHERE id_devolucion = $6`,
        [tipo, monto, nota, idVentaReemplazo, metodoReembolso, idDevolucion]
      );

      return {
        id_devolucion: idDevolucion,
        id_venta: Number(dev.id_venta),
        id_venta_reemplazo: idVentaReemplazo,
        id_orden_reemplazo: ordenReemplazo,
        tipo,
        monto,
        metodo_reembolso: metodoReembolso,
        nota,
      };
    });
  } catch (error) { throw mapearError(error); }
}

export async function subirComprobanteCliente(idUsuario, idVenta, datos) {
  try {
    return await transaction(async (client) => {
      const { rows } = await client.query(
        `SELECT v.id_venta, v.monto, v.estado, c.id_cliente
           FROM tb_venta v
           JOIN tb_cliente c ON c.id_cliente = v.id_cliente
          WHERE v.id_venta = $1 AND c.id_usuario = $2 AND c.estado = TRUE
          FOR UPDATE OF v`,
        [idVenta, idUsuario]
      );
      const venta = rows[0];
      if (!venta) throw new AppError('Venta no encontrada.', 404);
      if (venta.estado !== ESTADOS_VENTA.EN_ESPERA) {
        throw new AppError('Solo puedes subir un comprobante cuando el pedido está En espera.', 409);
      }
      const { falta } = await consultarResumenPagos(client.query.bind(client), idVenta);
      if (falta === 0) throw new AppError('No puedes subir más comprobantes. La venta ya está pagada.', 409);
      await asociarComprobante(client, datos.comprobante, idUsuario, idVenta);
      const { rows: [pago] } = await client.query(
        `INSERT INTO tb_pagos
           (id_venta, tipo, comprobante, cantidad_pagar, depositado, faltante, estado, monto_declarado)
         VALUES ($1, $2, $3, $4, 0, $4, 'Pendiente', $5)
         RETURNING id_pago`,
        [idVenta, datos.tipo, datos.comprobante, falta, datos.montoDeclarado ?? null]
      );
      const { rows: actualizada } = await client.query(
        `UPDATE tb_venta SET estado = $1, fecha_estado = $2, motivo_rechazo = NULL, anulado_por = NULL
          WHERE id_venta = $3
          RETURNING id_venta, estado, to_char(fecha_estado, 'YYYY-MM-DD"T"HH24:MI:SS.US') AS fecha_estado, monto`,
        [ESTADOS_VENTA.POR_VERIFICAR, fechaHoraBogota().timestamp, idVenta]
      );
      return { ...actualizada[0], id_pago: Number(pago.id_pago) };
    });
  } catch (error) { throw mapearError(error); }
}

export { avanzarAutomaticamente as avanzarVentasCompletadas } from './avanceAutomatico.service.js';

export async function adelantarVenta(idVenta) {
  try {
    const venta = await transaction(async (client) => {
      const { rows: ventas } = await client.query(
        'SELECT estado FROM tb_venta WHERE id_venta = $1 FOR UPDATE',
        [idVenta]
      );
      if (!ventas[0]) throw new AppError('Venta no encontrada.', 404);
      if (ventas[0].estado !== ESTADOS_VENTA.POR_ENTREGAR) {
        throw new AppError('Solo se puede adelantar una venta por entregar.', 409);
      }
      const { rows: ordenes } = await client.query(
        `SELECT estado FROM tb_orden_produccion
          WHERE id_venta = $1 AND tipo = 'Pedido'
            AND estado IS DISTINCT FROM 'Completada'
          LIMIT 1`,
        [idVenta]
      );
      if (ordenes.length) {
        throw new AppError('La cocina aún no termina este pedido', 409);
      }
      const { rows } = await client.query(
        `UPDATE tb_venta SET estado = $2, fecha_estado = clock_timestamp() AT TIME ZONE $3::text
          WHERE id_venta = $1
          RETURNING estado, to_char(fecha_estado, 'YYYY-MM-DD"T"HH24:MI:SS') AS fecha_estado_local`,
        [idVenta, ESTADOS_VENTA.COMPLETADO, ZONA_HORARIA_NEGOCIO]
      );
      return rows[0];
    });
    void notificarEstadoPedido(idVenta, 'Completado');
    void notificarPersonalWeb({
      modulo: 'Ventas',
      titulo: 'Pedido actualizado',
      mensaje: `El pedido #${idVenta} fue completado.`,
      tipo: 'pedido_cambio',
      referencia: idVenta,
      claveEvento: `pedido-entregado:${idVenta}:${venta.fecha_estado_local}`,
    });
    return venta;
  } catch (error) { throw mapearError(error); }
}

export async function marcarVentaLista(idVenta) {
  try {
    const { orden, pedidoListoId } = await transaction(async (client) => {
      const { rows: ventas } = await client.query(
        `SELECT id_venta, estado, venta_local FROM tb_venta WHERE id_venta = $1::int FOR UPDATE`,
        [idVenta],
      );
      const venta = ventas[0];
      if (!venta) throw new AppError('Venta no encontrada.', 404);
      if (venta.estado !== ESTADOS_VENTA.POR_ENTREGAR) {
        throw new AppError('Solo se puede marcar como lista una venta por entregar.', 409);
      }
      const { rows: ordenes } = await client.query(
        `SELECT id_orden_produccion, estado FROM tb_orden_produccion
          WHERE id_venta = $1::int AND tipo = 'Pedido'
          ORDER BY CASE WHEN estado = 'En proceso' THEN 0 ELSE 1 END, id_orden_produccion DESC
          LIMIT 1 FOR UPDATE`,
        [idVenta],
      );
      if (ordenes[0]) {
        if (ordenes[0].estado !== 'En proceso') {
          throw new AppError('La orden del pedido no está en proceso.', 409);
        }
        return completarPedidoEnConexion(client, Number(ordenes[0].id_orden_produccion));
      }
      if (!venta.venta_local) throw new AppError('La venta no tiene un pedido en proceso.', 409);
      const { rows: productos } = await client.query(
        `SELECT p.tipo, c.nombre AS categoria_nombre
           FROM tb_detalle_venta dv
           JOIN tb_productos p ON p.id_producto = dv.id_producto
           JOIN tb_categoria_productos c ON c.id_categoria = p.id_categoria
          WHERE dv.id_venta = $1::int`,
        [idVenta],
      );
      if (!productos.length || productos.some((p) => p.tipo !== 'Reventa' || normalizarCategoria(p.categoria_nombre) !== 'bebidas')) {
        throw new AppError('Solo una venta local de bebidas sin orden puede completarse directamente.', 409);
      }
      await client.query(
        `UPDATE tb_venta SET estado = $2, fecha_estado = now() AT TIME ZONE $3::text
          WHERE id_venta = $1::int`,
        [idVenta, ESTADOS_VENTA.COMPLETADO, ZONA_HORARIA_NEGOCIO],
      );
      return { orden: null, pedidoListoId: null };
    });
    if (!orden) void notificarEstadoPedido(idVenta, 'Completado');
    if (pedidoListoId != null) {
      void notificarPersonalWeb({
        modulo: 'Ventas',
        titulo: 'Pedido listo',
        mensaje: `El pedido #${pedidoListoId} está listo para entregar.`,
        tipo: 'pedido_cambio',
        referencia: pedidoListoId,
        claveEvento: `pedido-listo:${pedidoListoId}`,
      });
    }
    await avanzarAutomaticamente({ pedidoListoId });
    const { rows } = await query(
      `SELECT estado, venta_local FROM tb_venta WHERE id_venta = $1::int`,
      [idVenta],
    );
    if (!rows[0]) throw new AppError('Venta no encontrada.', 404);
    return { ...rows[0], estado_orden: orden?.estado ?? null, orden };
  } catch (error) { throw mapearError(error); }
}

export function agruparFilasPorId(rows, campoId) {
  const agrupadas = new Map();
  for (const row of rows) {
    const id = String(row[campoId]);
    if (!agrupadas.has(id)) agrupadas.set(id, []);
    agrupadas.get(id).push(row);
  }
  return agrupadas;
}

export async function listarVentas({
  idUsuario = null,
  idVenta = null,
  incluirComprobantes = false,
} = {}, { avanzar = true } = {}) {
  // El avance por hora se resuelve aquí mismo (pull perezoso): la lista que se
  // va a devolver ya trae las ventas cuya hora de recogida ya pasó.
  if (avanzar) await avanzarAutomaticamente();
  const where = [];
  const params = [];
  if (idUsuario) { params.push(idUsuario); where.push(`c.id_usuario::text = $${params.length}::text`); }
  if (idVenta) { params.push(idVenta); where.push(`v.id_venta = $${params.length}::int`); }
  const filtro = where.length ? `WHERE ${where.join(' AND ')}` : '';
  // Para el cliente, una orden pendiente tiene prioridad sobre una ya completada.
  const prioridadOrden = idUsuario
    ? `(o.estado = 'En proceso') DESC NULLS LAST, (o.estado IS DISTINCT FROM 'Completada') DESC,`
    : '';
  const { rows } = await query(
    `SELECT v.id_venta, v.id_cliente, to_char(v.fecha, 'YYYY-MM-DD"T"HH24:MI:SS.US') AS fecha, v.hora_recogida, v.monto,
            v.estado, to_char(v.fecha_estado, 'YYYY-MM-DD"T"HH24:MI:SS.US') AS fecha_estado, v.venta_local,
            to_char(v.fecha_estado, 'YYYY-MM-DD"T"HH24:MI:SS') AS fecha_estado_local,
            to_char(CASE WHEN op.estado <> 'Cancelada' THEN ${finPedidoSql('op')}
                         ELSE v.fecha_estado + interval '${MINUTOS_COMPLETAR_VENTA_LOCAL} minutes' END, 'HH24:MI') AS hora_completado_local,
            CASE WHEN v.venta_local THEN EXTRACT(EPOCH FROM ((
              CASE WHEN op.estado <> 'Cancelada' THEN ${finPedidoSql('op')}
                   ELSE v.fecha_estado + interval '${MINUTOS_COMPLETAR_VENTA_LOCAL} minutes' END
            ) AT TIME ZONE 'America/Bogota')) * 1000 END AS fin_venta_local_ms,
            EXTRACT(EPOCH FROM (${finPedidoSql('op')} AT TIME ZONE 'America/Bogota')) * 1000 AS fin_calentamiento_ms,
            v.motivo_rechazo,
            v.anulado_por, v.monto_reembolso, v.comprobante_anulacion,
            op.estado AS estado_orden,
            d.id_devolucion, to_char(d.fecha, 'YYYY-MM-DD"T"HH24:MI:SS.US') AS devolucion_fecha,
            d.estado AS devolucion_estado, d.tipo AS devolucion_tipo,
            d.monto AS devolucion_monto, d.nota AS devolucion_nota,
            d.metodo_reembolso,
            d.id_venta_reemplazo,
            ${existeCambioSabor('v.id_venta')} AS bloqueo_cambio_sabor,
            GREATEST(0, ${SEGUNDOS_ANULACION}
                     - EXTRACT(EPOCH FROM ((now() AT TIME ZONE 'America/Bogota') - v.fecha))
            )::integer AS segundos_restantes_anulacion,
            u.id_usuario, u.nombre AS cliente_nombre, u.tipo_documento,
            u.correo, u.telefono
       FROM tb_venta v
       JOIN tb_cliente c ON c.id_cliente = v.id_cliente
       JOIN tb_usuarios u ON u.id_usuario = c.id_usuario
       LEFT JOIN LATERAL (
         SELECT o.estado, o.fecha_en_proceso, o.tiempo_preparacion_min
           FROM tb_orden_produccion o
          WHERE o.id_venta = v.id_venta AND o.tipo = 'Pedido'
          ORDER BY ${prioridadOrden} o.id_orden_produccion DESC
          LIMIT 1
       ) op ON TRUE
       LEFT JOIN tb_devolucion d ON d.id_venta = v.id_venta
       ${filtro}
      ORDER BY v.fecha DESC, v.id_venta DESC`,
    params
  );
  if (!rows.length) return rows;

  const idsVentas = rows.map((venta) => Number(venta.id_venta));
  const [detalles, pagos] = await Promise.all([
    query(
      `SELECT dv.id_venta AS _id_venta,
              dv.id_detalle_venta, dv.id_producto, p.nombre, p.imagen,
              dv.cantidad, dv.precio_unitario, dv.sub_total, dv.tamano
         FROM tb_detalle_venta dv JOIN tb_productos p ON p.id_producto = dv.id_producto
        WHERE dv.id_venta = ANY($1)
        ORDER BY dv.id_venta, dv.id_detalle_venta`,
      [idsVentas]
    ),
    query(
      `SELECT id_venta AS _id_venta, id_pago, tipo, to_char(fecha, 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS fecha,
              ${incluirComprobantes ? 'comprobante,' : ''}
              (comprobante IS NOT NULL) AS tiene_comprobante,
              cantidad_pagar, depositado, faltante, estado
         FROM tb_pagos
        WHERE id_venta = ANY($1)
        ORDER BY id_venta, id_pago`,
      [idsVentas]
    ),
  ]);
  const detallesPorVenta = agruparFilasPorId(detalles.rows, '_id_venta');
  const pagosPorVenta = agruparFilasPorId(pagos.rows, '_id_venta');

  const idsDevoluciones = rows
    .map((venta) => venta.id_devolucion)
    .filter((id) => id != null)
    .map(Number);
  const devolucionLineasPorId = new Map();
  if (idsDevoluciones.length) {
    const { rows: lineasDevolucion } = await query(
      `SELECT dd.id_devolucion AS _id_devolucion,
              dd.id_detalle_venta, dd.motivo, dd.descripcion_motivo
         FROM tb_detalle_devolucion dd
        WHERE dd.id_devolucion = ANY($1)
        ORDER BY dd.id_devolucion, dd.id_detalle_dev`,
      [idsDevoluciones]
    );
    for (const [id, lineas] of agruparFilasPorId(lineasDevolucion, '_id_devolucion')) {
      devolucionLineasPorId.set(id, lineas);
    }
  }

  for (const venta of rows) {
    venta.estado_cliente = estadoClientePedido({
      estadoVenta: venta.estado,
      estadoOrden: venta.estado_orden,
      tieneOrden: venta.estado_orden != null,
      anulado_por: venta.anulado_por,
      motivo_rechazo: venta.motivo_rechazo,
    });
    if (idUsuario && !venta.venta_local && venta.estado_cliente === ESTADOS_VENTA.POR_ENTREGAR
      && venta.estado_orden === 'Completada') {
      venta.direccion_recogida = direccionRecogida();
    }
    venta.detalles = (detallesPorVenta.get(String(venta.id_venta)) ?? []).map(
      ({ _id_venta: _id, ...detalle }) => detalle
    );
    venta.pagos = (pagosPorVenta.get(String(venta.id_venta)) ?? []).map(({ _id_venta: _id, ...pago }) => {
      if (incluirComprobantes && !idReferenciaComprobante(pago.comprobante)) pago.comprobante = null;
      return pago;
    });
    if (!idReferenciaComprobante(venta.comprobante_anulacion)) venta.comprobante_anulacion = null;
    // Motivos por línea de la devolución (si la venta tiene una), en el mismo
    // formato que usa el panel y "Mis pedidos": { [índice de línea]: motivo }.
    if (venta.id_devolucion) {
      venta.devolucion_lineas = (
        devolucionLineasPorId.get(String(venta.id_devolucion)) ?? []
      ).map(
        ({ _id_devolucion: _id, ...linea }) => linea
      );
    }
  }
  return rows;
}

export async function obtenerVentaCliente(idUsuario, idVenta, { avanzar = true } = {}) {
  const { rows } = await query(
    `SELECT c.id_usuario
       FROM tb_venta v
       JOIN tb_cliente c ON c.id_cliente = v.id_cliente
      WHERE v.id_venta = $1`,
    [idVenta]
  );
  if (!rows[0]) throw new AppError('Venta no encontrada.', 404);
  if (String(rows[0].id_usuario) !== String(idUsuario)) {
    throw new AppError('No tienes permiso para ver el comprobante de esta venta.', 403);
  }

  const ventas = await listarVentas({
    idUsuario,
    idVenta,
    incluirComprobantes: true,
  }, { avanzar });
  if (!ventas[0]) throw new AppError('Venta no encontrada.', 404);
  return ventas[0];
}
