import { Router } from 'express';
import AppError from '../errors/AppError.js';
import { verificarToken } from '../middlewares/auth.js';
import { admiteConexion, registrarConexion } from '../services/eventos.service.js';

const router = Router();

router.get('/eventos', verificarToken, (req, res, next) => {
  if (req.socket.destroyed) return;
  if (!Number.isFinite(req.sesion.expira)) {
    return next(new AppError('Inicia sesión nuevamente para abrir el flujo.', 401, 'TOKEN_INVALIDO'));
  }
  if (!admiteConexion(req.usuario.id)) {
    res.set('Retry-After', '25');
    return next(new AppError('El servicio de eventos alcanzó su capacidad.', 503, 'EVENTOS_CAPACIDAD'));
  }
  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  res.flushHeaders();
  registrarConexion(req.usuario.id, res, req.sesion);
});

export default router;
