import AppError from '../errors/AppError.js';
import { cerrarConversacion, idConversacionValido, resolverConversacion } from '../services/chatbotConversacion.service.js';
import { ejecutarConCupoChatbot, procesarConsultaChatbot } from '../services/chatbot.service.js';
import { prepararPropuesta, cancelarPropuesta } from '../services/chatbotPropuestas.service.js';
import { MAX_PREGUNTA } from '../validators/chatbot.validator.js';

export function limitarTiempoChatbot(req, res, next) {
  const controller = new AbortController();
  req.signalChatbot = controller.signal;
  const limite = setTimeout(() => {
    controller.abort();
    if (!res.headersSent && !res.destroyed) {
      const message = 'La consulta tardó demasiado. Intenta nuevamente.';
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
      pregunta, usuario: req.usuario, conversacion, signalExterno: signal,
    });

    if (signal.aborted || res.destroyed) {
      if (conversationId === null && !conversacion.controller.signal.aborted) cerrarConversacion(req, conversacion.id);
      return;
    }
    if (conversacion?.controller.signal.aborted) throw new AppError('La conversación está cerrada.', 410);
    return res.status(200).json(conversacion ? { ...resultado, conversationId: conversacion.id } : resultado);
  } catch (error) {
    if (conversationId === null && conversacion && !conversacion.controller.signal.aborted) cerrarConversacion(req, conversacion.id);
    if (!signal.aborted && !res.destroyed) next(error);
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

export function cancelarPropuestaChatbotController(req, res, next) {
  try {
    const { conversationId, id } = req.params;
    if (!idConversacionValido(conversationId) || !idConversacionValido(id)) {
      throw new AppError('Identificador de propuesta inválido.', 400);
    }
    cancelarPropuesta(resolverConversacion(req, conversationId), id);
    res.status(204).end();
  } catch (error) {
    next(error);
  }
}
