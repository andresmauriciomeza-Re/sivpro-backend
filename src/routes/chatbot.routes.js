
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
  cancelarPropuestaChatbotController, cerrarChatbotController, consultarChatbotController, prepararPropuestaChatbotController,
  confirmarPropuestaChatbotController, recuperarConfirmacionChatbotController, descargarReporteChatbotController,
} from '../controllers/chatbot.controller.js';

const router = Router();

function verificarAdministrador(req, res, next) {
  if (req.signalChatbot?.aborted) return;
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
  guardarPermisos: true,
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

router.get('/chatbot/reportes/:id', verificarToken, verificarAdministrador, permisoChatbot, descargarReporteChatbotController);

const permisoPreparar = requierePermiso({
  modulo: 'Ventas', nombre: 'Ventas', privilegio: 'Crear',
  mensaje: 'No tienes permiso para preparar pedidos.',
});

router.post('/chatbot/pedidos/propuestas', verificarToken, verificarAdministrador, permisoChatbot, permisoPreparar, prepararPropuestaChatbotController);
const rutaConfirmacion = '/chatbot/conversaciones/:conversationId/propuestas/:id/confirmacion';
router.post(rutaConfirmacion, verificarToken, verificarAdministrador, permisoChatbot, permisoPreparar, confirmarPropuestaChatbotController);
router.get(rutaConfirmacion, verificarToken, verificarAdministrador, permisoChatbot, permisoPreparar, recuperarConfirmacionChatbotController);
router.delete('/chatbot/conversaciones/:conversationId/propuestas/:id', verificarToken, cancelarPropuestaChatbotController);
router.delete('/chatbot/conversaciones/:id', verificarToken, cerrarChatbotController);

router.use('/chatbot', (error, req, res, next) => {
  if (res.destroyed || req.signalChatbot?.aborted) return;
  if (res.headersSent) return next(error);

  const { message, statusCode, code } = error instanceof AppError
    ? error : new AppError('No se pudo procesar la consulta del asistente.', 503);
  return res.status(statusCode).json({
    type: 'error',
    message,
    error: { message, statusCode, ...(code ? { code } : {}) },
  });
});

export default router;
