import AppError from '../errors/AppError.js';
import { transaction } from '../config/db.js';
import { ejecutarLectura } from './chatbotLectura.service.js';
import { crearVentaPendienteChatbot } from './ventas.service.js';
import { limpiarBorrador } from './chatbotConversacion.service.js';
import { notificarPersonalWeb } from './notificacionesWeb.service.js';

async function recuperarConfirmacion(leer, { actor, conversationId, proposalId, clave }) {
  const [recibo] = await leer(
    'SELECT id_propuesta, id_conversacion, clave, resultado FROM tb_chatbot_confirmaciones WHERE id_actor=$1 AND (clave=$2 OR id_propuesta=$3)',
    [actor, clave, proposalId],
  );
  if (!recibo) return null;
  if (recibo.id_propuesta !== proposalId || recibo.id_conversacion !== conversationId || recibo.clave !== clave) {
    throw new AppError('La confirmación está vinculada a otra solicitud.', 409, 'CONFIRMACION_CONFLICTO');
  }
  return recibo.resultado;
}

export const buscarConfirmacion = (identidad, signal) =>
  recuperarConfirmacion((sql, params) => ejecutarLectura(sql, params, signal), identidad);

export async function propuestaRegistrada({ actor, conversationId, proposalId }, signal) {
  const [recibo] = await ejecutarLectura(
    'SELECT 1 FROM tb_chatbot_confirmaciones WHERE id_actor=$1 AND id_conversacion=$2 AND id_propuesta=$3 AND id_venta IS NOT NULL',
    [actor, conversationId, proposalId], signal,
  );
  return Boolean(recibo);
}

export async function confirmarPropuesta(identidad, obtenerConversacion, signal) {
  const recibo = await buscarConfirmacion(identidad, signal);
  if (recibo) return { recibo, repetida: true };
  if (signal.aborted) throw new AppError('La confirmación superó el tiempo disponible.', 504);

  let conversacion;
  try {
    conversacion = obtenerConversacion();
  } catch (error) {
    if (error.statusCode !== 410) throw error;
    const confirmado = await buscarConfirmacion(identidad, signal);
    if (confirmado) return { recibo: confirmado, repetida: true };
    throw error;
  }
  const propuesta = conversacion.propuesta;
  if (conversacion.confirmando || conversacion.propuestaEnEdicion) {
    throw new AppError('Hay una operación en curso sobre la propuesta. Reintenta con la misma clave.', 409);
  }
  if (!propuesta || propuesta.id !== identidad.proposalId || propuesta.vence <= Date.now()) {
    const confirmado = await buscarConfirmacion(identidad, signal);
    if (confirmado) return { recibo: confirmado, repetida: true };
    throw new AppError('La propuesta no está disponible.', 410);
  }

  conversacion.confirmando = true;
  let iniciada = false;
  try {
    const resultado = await transaction(async (client) => {
      await client.query("SET LOCAL statement_timeout = '3500ms'");
      await client.query("SET LOCAL lock_timeout = '2000ms'");
      if (signal.aborted || conversacion.controller.signal.aborted || propuesta.vence <= Date.now()) {
        throw new AppError('La propuesta ya no está disponible.', 410);
      }
      const { actor, conversationId, proposalId, clave } = identidad;
      const params = [actor, conversationId, proposalId, clave];
      const { rowCount } = await client.query(
        'INSERT INTO tb_chatbot_confirmaciones (id_actor,id_conversacion,id_propuesta,clave) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING',
        params,
      );
      if (!rowCount) {
        const existente = await recuperarConfirmacion(async (sql, params) => (await client.query(sql, params)).rows, identidad);
        if (existente) return { recibo: existente, repetida: true };
        throw new AppError('La propuesta ya tiene una confirmación.', 409);
      }
      if (signal.aborted || conversacion.controller.signal.aborted || propuesta.vence <= Date.now()) {
        throw new AppError('La propuesta ya no está disponible.', 410);
      }
      iniciada = true;
      const venta = await crearVentaPendienteChatbot(client, propuesta);
      const recibo = {
        proposalId, conversationId, ventaId: venta.id_venta, estado: venta.estado,
        pago: { metodo: venta.pagos[0].tipo, estado: 'Pendiente', recibido: 0 },
        modalidad: 'recogida', total: Number(venta.monto), horaRecogida: venta.hora_recogida,
      };
      await client.query(
        'UPDATE tb_chatbot_confirmaciones SET id_venta=$2, resultado=$3 WHERE id_propuesta=$1',
        [proposalId, venta.id_venta, recibo],
      );
      return { recibo, repetida: false };
    });
    limpiarBorrador(conversacion);
    if (!resultado.repetida) {
      void notificarPersonalWeb({
        modulo: 'Ventas',
        titulo: 'Nuevo pedido',
        mensaje: `Recibiste el pedido #${resultado.recibo.ventaId}.`,
        tipo: 'pedido_nuevo',
        referencia: resultado.recibo.ventaId,
        claveEvento: `pedido-nuevo:${resultado.recibo.ventaId}`,
      });
    }
    return resultado;
  } catch (error) {
    if (error instanceof AppError) {
      if (iniciada && [400, 409].includes(error.statusCode)) {
        limpiarBorrador(conversacion);
        throw new AppError('La disponibilidad o los precios cambiaron. Prepara otra propuesta.', 409, 'PROPUESTA_DESACTUALIZADA');
      }
      throw error;
    }
    throw new AppError('No se pudo determinar el resultado. Consulta o reintenta con la misma clave.', 503, 'CONFIRMACION_INCIERTA');
  } finally {
    conversacion.confirmando = false;
  }
}
