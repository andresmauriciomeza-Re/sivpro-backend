import {
  desvincularDispositivoFcm,
  registrarDispositivoFcm,
} from '../services/notificacionesPush.service.js';

export async function registrarDispositivoFcmController(req, res, next) {
  try {
    await registrarDispositivoFcm(
      req.usuario.id,
      req.body.token,
      req.body.plataforma,
    );
    res.status(204).end();
  } catch (error) {
    next(error);
  }
}

export async function desvincularDispositivoFcmController(req, res, next) {
  try {
    await desvincularDispositivoFcm(req.usuario.id, req.body.token);
    res.status(204).end();
  } catch (error) {
    next(error);
  }
}
