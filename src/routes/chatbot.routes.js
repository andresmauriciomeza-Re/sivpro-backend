
import { Router } from 'express';

import AppError from '../errors/AppError.js';

import {
  verificarToken,
} from '../middlewares/auth.js';

import {
  requierePermiso,
} from '../middlewares/permisos.js';

import {
  validarConsultaChatbot,
} from '../validators/chatbot.validator.js';

import {
  consultarChatbotController,
} from '../controllers/chatbot.controller.js';

const router = Router();

function verificarAdministrador(req, res, next) {
  const rol = String(req.usuario?.rol ?? '')
    .trim()
    .toLowerCase();

  if (rol !== 'administrador') {
    return next(
      new AppError(
        'No tienes autorización para utilizar el asistente.',
        403
      )
    );
  }

  next();
}

// Permiso provisional para las operaciones iniciales de ventas.
// Sustituir por el permiso específico del chatbot cuando sea aprobado.

const permisoChatbot = requierePermiso({
  modulo: 'Ventas',
  nombre: 'Ventas',
  privilegio: 'Ver',
  mensaje:
    'No tienes permiso para utilizar el asistente.',
});

router.post(
  '/chatbot/consulta',
  verificarToken,
  verificarAdministrador,
  permisoChatbot,
  validarConsultaChatbot,
  consultarChatbotController
);

router.use('/chatbot/consulta', (error, req, res, next) => {
  if (req.method !== 'POST' || res.headersSent) return next(error);
  if (!(error instanceof AppError)) return next(error);

  const { message, statusCode, code } = error;
  return res.status(statusCode).json({
    type: 'error',
    message,
    error: { message, statusCode, ...(code ? { code } : {}) },
  });
});

export default router;
