
import AppError from '../errors/AppError.js';
import { idConversacionValido } from '../services/chatbotConversacion.service.js';

export const MAX_PREGUNTA = 500;
export const MAX_CONTEXTO = 6;
export const MAX_MENSAJE = 1500;

export function validarConsultaChatbot(req, res, next) {
  try {
    const { question, context = [], conversationId } = req.body ?? {};

    if (typeof question !== 'string') {
      throw new AppError('Debes ingresar una pregunta.', 400);
    }

    const pregunta = question.trim();

    if (!pregunta) {
      throw new AppError('La pregunta no puede estar vacía.', 400);
    }

    if (pregunta.length > MAX_PREGUNTA) {
      throw new AppError(
        `La pregunta no puede superar ${MAX_PREGUNTA} caracteres.`,
        400
      );
    }

    if (!Array.isArray(context) || context.length > MAX_CONTEXTO) {
      throw new AppError('El contexto de la conversación no es válido.', 400);
    }

    if (conversationId != null && !idConversacionValido(conversationId)) {
      throw new AppError('Identificador de conversación inválido.', 400);
    }

    for (const mensaje of context) {
      if (
        !mensaje ||
        !['user', 'assistant'].includes(mensaje.role) ||
        typeof mensaje.content !== 'string' ||
        mensaje.content.length > MAX_MENSAJE
      ) {
        throw new AppError('El contexto contiene mensajes inválidos.', 400);
      }
    }

    req.consultaChatbot = { pregunta, conversationId };

    next();
  } catch (error) {
    next(error);
  }
}
