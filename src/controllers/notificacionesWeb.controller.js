import AppError from '../errors/AppError.js';
import {
  contarNotificacionesNoLeidas,
  marcarNotificacionLeida,
  marcarTodasNotificacionesLeidas,
  obtenerNotificacionesUsuario,
  validarAccesoNotificaciones,
} from '../services/notificacionesWeb.service.js';

async function obtenerPermisosActuales(req) {
  const permisos = await validarAccesoNotificaciones(req.usuario);
  if (!permisos) throw new AppError('No autorizado.', 403);
  return permisos;
}

export async function listarNotificacionesWeb(req, res, next) {
  try {
    const permisos = await obtenerPermisosActuales(req);
    res.json(await obtenerNotificacionesUsuario(req.usuario.id, permisos));
  } catch (error) {
    next(error);
  }
}

export async function contarNotificacionesWeb(req, res, next) {
  try {
    const permisos = await obtenerPermisosActuales(req);
    res.json({ cantidad: await contarNotificacionesNoLeidas(req.usuario.id, permisos) });
  } catch (error) {
    next(error);
  }
}

export async function marcarNotificacionWebLeida(req, res, next) {
  try {
    const permisos = await obtenerPermisosActuales(req);
    if (!/^[1-9]\d{0,18}$/.test(req.params.id) || BigInt(req.params.id) > 9223372036854775807n) {
      throw new AppError('Identificador de notificación no válido.', 400);
    }
    const notificacion = await marcarNotificacionLeida(req.usuario.id, req.params.id, permisos);
    if (!notificacion) throw new AppError('Notificación no encontrada.', 404);
    res.json(notificacion);
  } catch (error) {
    next(error);
  }
}

export async function marcarTodasNotificacionesWebLeidas(req, res, next) {
  try {
    const permisos = await obtenerPermisosActuales(req);
    const cantidad = await marcarTodasNotificacionesLeidas(req.usuario.id, permisos);
    res.json({ actualizadas: cantidad });
  } catch (error) {
    next(error);
  }
}
