import { randomUUID } from 'node:crypto';
import AppError from '../errors/AppError.js';
import { cerrarConversacion, idConversacionValido, resolverConversacion } from '../services/chatbotConversacion.service.js';
import { ejecutarConCupoChatbot, procesarConsultaChatbot } from '../services/chatbot.service.js';
import { prepararPropuesta, cancelarPropuesta } from '../services/chatbotPropuestas.service.js';
import { emitirCambio } from '../services/eventos.service.js';
import { buscarConfirmacion, confirmarPropuesta, propuestaRegistrada } from '../services/chatbotConfirmaciones.service.js';
import { reportesChatbot } from '../services/chatbotReportes.service.js';
import { MAX_PREGUNTA } from '../validators/chatbot.validator.js';

export function limitarTiempoChatbot(req, res, next) {
  const controller = new AbortController();
  req.signalChatbot = controller.signal;
  const requestId = randomUUID();
  const inicio = performance.now();
  res.setHeader('X-Request-Id', requestId);
  let registrado = false;
  const registrar = () => {
    if (registrado) return;
    registrado = true;
    console.info('chatbot.http', {
      requestId, metodo: req.method, ruta: req.route?.path ?? null,
      estado: res.headersSent ? res.statusCode : null,
      resultado: res.writableFinished ? 'respondida' : 'desconectada',
      duracionMs: Math.round(performance.now() - inicio),
    });
  };
  res.once('close', registrar);
  res.once('finish', registrar);
  const limite = setTimeout(() => {
    controller.abort();
    if (!res.headersSent && !res.destroyed) {
      const message = req.path?.endsWith('/confirmacion')
        ? 'La solicitud superó el plazo. Consulta o reintenta con la misma clave.'
        : 'La consulta tardó demasiado. Intenta nuevamente.';
      res.status(504).json({ type: 'error', message, error: { message, statusCode: 504 } });
    }
  }, 10000);
  const liberar = () => {
    clearTimeout(limite);
    if (!res.writableEnded) controller.abort();
  };
  res.once('close', liberar);
  res.once('finish', liberar);
  next();
}

export async function consultarChatbotController(req, res, next) {
  const signal = req.signalChatbot;
  if (signal.aborted || res.destroyed) return;

  const { pregunta, conversationId } = req.consultaChatbot;
  let conversacion;
  try {
    conversacion = resolverConversacion(req, conversationId);
    const resultado = await procesarConsultaChatbot({
      pregunta, usuario: req.usuario, conversacion, permisosVigentes: req.permisosVigentes, signalExterno: signal,
    });

    if (signal.aborted || res.destroyed) {
      if (conversationId === null && !conversacion.controller.signal.aborted) cerrarConversacion(req, conversacion.id);
      return;
    }
    if (conversacion?.controller.signal.aborted) throw new AppError('La conversación está cerrada.', 410);
    if (resultado.data?.reporte) res.set('Cache-Control', 'no-store');
    return res.status(200).json(conversacion ? { ...resultado, conversationId: conversacion.id } : resultado);
  } catch (error) {
    if (conversationId === null && conversacion && !conversacion.controller.signal.aborted) cerrarConversacion(req, conversacion.id);
    if (!signal.aborted && !res.destroyed) next(error);
  }
}

export function descargarReporteChatbotController(req, res, next) {
  if (req.signalChatbot.aborted || res.destroyed) return;
  try {
    const { archivo, resumen } = reportesChatbot.descargar(req.params.id, req.usuario, req.permisosVigentes);
    res.set({
      'Cache-Control': 'private, no-store',
      'Content-Type': resumen.mime,
      'Content-Length': String(resumen.tamanoBytes),
      'Content-Disposition': 'attachment; filename="' + resumen.nombre + '"',
    });
    res.status(200).end(archivo);
  } catch (error) {
    next(error);
  }
}

export function cerrarChatbotController(req, res, next) {
  try {
    cerrarConversacion(req, req.params.id);
    res.status(204).end();
  } catch (error) {
    next(error);
  }
}

export async function prepararPropuestaChatbotController(req, res, next) {
  const signalExterno = req.signalChatbot;
  if (signalExterno.aborted || res.destroyed) return;
  try {
    const { conversationId, question } = req.body ?? {};
    if (!idConversacionValido(conversationId) || typeof question !== 'string' || !question.trim() || question.length > MAX_PREGUNTA) {
      throw new AppError('Indica una conversación activa y los datos del pedido.', 400);
    }
    const conversacion = resolverConversacion(req, conversationId);
    const resultado = await ejecutarConCupoChatbot({ usuario: req.usuario, conversacion, signalExterno },
      (signal) => prepararPropuesta(question, conversacion, signal));
    if (!signalExterno.aborted && !res.destroyed) res.status(200).json(resultado);
  } catch (error) {
    if (!signalExterno.aborted && !res.destroyed) next(error);
  }
}

export async function cancelarPropuestaChatbotController(req, res, next) {
  try {
    const { conversationId, id } = req.params;
    if (!idConversacionValido(conversationId) || !idConversacionValido(id)) {
      throw new AppError('Identificador de propuesta inválido.', 400);
    }
    const conversacion = resolverConversacion(req, conversationId);
    try {
      cancelarPropuesta(conversacion, id);
    } catch (error) {
      if (error.statusCode === 410 && await propuestaRegistrada({
        actor: req.usuario.id, conversationId, proposalId: id,
      }, req.signalChatbot)) {
        throw new AppError('La propuesta ya produjo un pedido. Consulta el recibo de confirmación.', 409, 'PROPUESTA_REGISTRADA');
      }
      throw error;
    }
    if (!req.signalChatbot.aborted && !res.destroyed) res.status(204).end();
  } catch (error) {
    if (!req.signalChatbot.aborted && !res.destroyed) next(error);
  }
}

function identidadConfirmacion(req) {
  const { conversationId, id: proposalId } = req.params;
  const clave = req.get('Idempotency-Key');
  if (![conversationId, proposalId, clave].every(idConversacionValido)) {
    throw new AppError('Indica identificadores válidos y una clave de idempotencia UUID v4.', 400);
  }
  return { actor: req.usuario.id, conversationId, proposalId, clave };
}

export async function confirmarPropuestaChatbotController(req, res, next) {
  const signal = req.signalChatbot;
  if (signal.aborted || res.destroyed) return;
  try {
    const identidad = identidadConfirmacion(req);
    if (req.body?.confirmar !== true || Object.keys(req.body).length !== 1) {
      throw new AppError('Se requiere la confirmación explícita del pedido.', 400);
    }
    const { recibo, repetida } = await confirmarPropuesta(identidad,
      () => resolverConversacion(req, identidad.conversationId), signal);
    if (!repetida) emitirCambio('ventas', recibo.ventaId);
    if (!signal.aborted && !res.destroyed) {
      res.set('Cache-Control', 'no-store').status(repetida ? 200 : 201).json({
        type: 'success', message: 'Pedido registrado. El pago está pendiente.', data: recibo,
      });
    }
  } catch (error) {
    if (!signal.aborted && !res.destroyed) next(error);
  }
}

export async function recuperarConfirmacionChatbotController(req, res, next) {
  if (req.signalChatbot.aborted || res.destroyed) return;
  try {
    const recibo = await buscarConfirmacion(identidadConfirmacion(req), req.signalChatbot);
    if (req.signalChatbot.aborted || res.destroyed) return;
    if (!recibo) throw new AppError('Todavía no hay un registro confirmado para esta solicitud.', 404, 'CONFIRMACION_SIN_RESULTADO');
    res.set('Cache-Control', 'no-store').status(200).json({ type: 'success', message: 'Resultado original del registro.', data: recibo });
  } catch (error) {
    if (!req.signalChatbot.aborted && !res.destroyed) next(error);
  }
}
