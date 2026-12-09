import { createHash } from 'node:crypto';
import { estadoClientePedido } from '../utils/estadoPedidoCliente.js';
import { query } from '../config/db.js';
import { enviarEstadoPedido } from './mail.service.js';
import { notificarClientePush } from './notificacionesPush.service.js';

function avisoPushPedido(venta, evento) {
  const estado = evento === 'Listo para recoger'
    ? 'Por entregar'
    : evento ?? estadoClientePedido({
      estadoVenta: venta.estado,
      estadoOrden: venta.estado_orden,
      tieneOrden: venta.estado_orden != null,
      anulado_por: venta.anulado_por,
      motivo_rechazo: venta.motivo_rechazo,
    });

  const aviso = {
    type: 'pedido_estado',
    title: 'Actualización de tu pedido',
    body: `El pedido #${venta.id_venta} cambió de estado: ${estado}.`,
  };
  if (estado === 'Pendiente') {
    aviso.title = 'Pedido recibido';
    aviso.body = `Recibimos tu pedido #${venta.id_venta} y lo estamos verificando.`;
  } else if (estado === 'Aceptado') {
    aviso.type = 'pedido_confirmado';
    aviso.title = 'Pedido confirmado';
    aviso.body = `Tu pedido #${venta.id_venta} fue confirmado.`;
  } else if (estado === 'En espera') {
    aviso.title = 'Pedido en espera';
    aviso.body = `El pedido #${venta.id_venta} está en espera de completar el pago.`;
  } else if (estado === 'En proceso') {
    aviso.type = 'pedido_preparacion';
    aviso.title = 'Pedido en preparación';
    aviso.body = `Tu pedido #${venta.id_venta} está en preparación.`;
  } else if (estado === 'Por entregar') {
    aviso.type = 'pedido_listo';
    aviso.title = 'Pedido listo';
    aviso.body = `Tu pedido #${venta.id_venta} está listo para recoger.`;
  } else if (estado === 'Completado') {
    aviso.type = 'pedido_entregado';
    aviso.title = 'Pedido entregado';
    aviso.body = `El pedido #${venta.id_venta} fue entregado.`;
  } else if (estado === 'Rechazado') {
    aviso.type = 'pago_rechazado';
    aviso.title = 'Pago rechazado';
    aviso.body = `No pudimos verificar el pago del pedido #${venta.id_venta}; el pedido fue cancelado.`;
  } else if (estado === 'Anulado' && venta.anulado_por === 'Cliente') {
    aviso.type = 'pedido_cancelado';
    aviso.title = 'Pedido cancelado';
    aviso.body = `El pedido #${venta.id_venta} fue cancelado.`;
  } else if (estado === 'Anulado') {
    aviso.type = 'pedido_cancelado_admin';
    aviso.title = 'Pedido cancelado';
    aviso.body = `La pizzería canceló el pedido #${venta.id_venta}.`;
  }

  const clave = [
    venta.id_venta,
    aviso.type,
    estado,
    venta.fecha_estado ?? '',
    venta.estado_orden ?? '',
  ].join(':');
  aviso.eventId = `pedido-${createHash('sha256').update(clave).digest('hex').slice(0, 32)}`;
  aviso.tag = `pedido:${venta.id_venta}`;
  aviso.orderId = String(venta.id_venta);
  aviso.state = estado;
  return aviso;
}

async function notificarPushPedido(idVenta, evento) {
  const { rows } = await query(
    `SELECT v.id_venta, v.estado, v.fecha_estado, v.motivo_rechazo, v.anulado_por,
            op.estado AS estado_orden
       FROM tb_venta v
       LEFT JOIN LATERAL (
         SELECT o.estado
           FROM tb_orden_produccion o
          WHERE o.id_venta = v.id_venta AND o.tipo = 'Pedido'
          ORDER BY (o.estado = 'En proceso') DESC NULLS LAST,
                   (o.estado IS DISTINCT FROM 'Completada') DESC,
                   o.id_orden_produccion DESC
          LIMIT 1
       ) op ON TRUE
      WHERE v.id_venta = $1`,
    [idVenta],
  );
  if (rows[0]) await notificarClientePush(idVenta, avisoPushPedido(rows[0], evento));
}

/** Reúne los datos del pedido para correo, usando el cliente transaccional
 * cuando se requiera o el pool tras el COMMIT para enviar sin bloquear la operación. */
export async function datosCorreoPedido(client, idVenta, evento) {
  const { rows } = await client.query(
    `SELECT v.id_venta, v.id_cliente, v.estado, v.monto, v.hora_recogida,
            v.motivo_rechazo, v.anulado_por, v.monto_reembolso,
            u.nombre, u.correo, op.estado AS estado_orden
       FROM tb_venta v
       JOIN tb_cliente c ON c.id_cliente = v.id_cliente
       JOIN tb_usuarios u ON u.id_usuario = c.id_usuario
       LEFT JOIN LATERAL (
         SELECT o.estado
           FROM tb_orden_produccion o
          WHERE o.id_venta = v.id_venta AND o.tipo = 'Pedido'
          ORDER BY (o.estado = 'En proceso') DESC NULLS LAST,
                   (o.estado IS DISTINCT FROM 'Completada') DESC,
                   o.id_orden_produccion DESC
          LIMIT 1
       ) op ON TRUE
      WHERE v.id_venta = $1`,
    [idVenta],
  );
  const venta = rows[0];
  if (!venta?.correo?.trim()) return null;

  const estado = evento ?? estadoClientePedido({
    estadoVenta: venta.estado,
    estadoOrden: venta.estado_orden,
    tieneOrden: venta.estado_orden != null,
    anulado_por: venta.anulado_por,
    motivo_rechazo: venta.motivo_rechazo,
  });
  // Los eventos de producción y cierre se envían desde su transición confirmada.
  if (!evento && (
    estado === 'En proceso' || estado === 'Completado'
    || (estado === 'Por entregar' && venta.estado_orden != null)
  )) return null;

  const { rows: productos } = await client.query(
    `SELECT p.nombre, dv.tamano, dv.cantidad
       FROM tb_detalle_venta dv
       JOIN tb_productos p ON p.id_producto = dv.id_producto
      WHERE dv.id_venta = $1
      ORDER BY dv.id_detalle_venta`,
    [idVenta],
  );

  return {
    correo: venta.correo,
    nombre: venta.nombre,
    id: Number(venta.id_venta),
    estado,
    productos: productos.map((producto) => ({
      nombre: producto.nombre,
      tamano: producto.tamano,
      cantidad: Number(producto.cantidad),
    })),
    total: Number(venta.monto),
    horaRecogida: venta.hora_recogida == null
      ? null
      : String(venta.hora_recogida).slice(0, 5),
    motivo: venta.motivo_rechazo,
    montoReembolso: venta.monto_reembolso == null
      ? null
      : Number(venta.monto_reembolso),
  };
}

/** Prepara el correo con datos ya confirmados y nunca deja que una consulta o
 * un fallo SMTP altere la respuesta de la operación que cambió el pedido. */
export async function notificarEstadoPedido(idVenta, evento) {
  try {
    const datos = await datosCorreoPedido({ query }, idVenta, evento);
    if (datos) void enviarEstadoPedido(datos);
  } catch (error) {
    console.error(
      `No se pudieron preparar los datos del correo del pedido ${idVenta}: ${error?.code || error?.message || error}`,
    );
  }
  try {
    await notificarPushPedido(idVenta, evento);
  } catch (error) {
    console.error('No se pudo preparar el push del pedido.', {
      codigo: error?.code ?? 'FCM_ORDER_FAILED',
    });
  }
}
