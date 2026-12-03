import AppError from '../errors/AppError.js';
import { pool } from '../config/db.js';
import { obtenerPermisos } from './auth.service.js';

export function tienePermisosLectura(permisos, requeridos) {
  return requeridos.every(([modulo, nombre, privilegio = 'Ver']) => permisos.some((permiso) =>
    permiso.modulo === modulo && permiso.nombre === nombre && permiso.privilegios.includes(privilegio)
  ));
}

export async function verificarPermisoLectura(usuario, permisosRequeridos, permisosVigentes) {
  const permisos = permisosVigentes ?? await obtenerPermisos(usuario.idRol, usuario.id);
  if (!tienePermisosLectura(permisos, permisosRequeridos)) {
    throw new AppError('No tienes permiso para consultar esta información.', 403);
  }
  return permisos;
}

export async function ejecutarLectura(sql, parametros, signal) {
  if (signal?.aborted) throw new AppError('La consulta ha expirado.', 504);
  let client;
  let transaccion = false;
  let descartar = false;
  try {
    client = await pool.connect();
    if (signal?.aborted) throw new AppError('La consulta ha expirado.', 504);
    await client.query('BEGIN READ ONLY');
    transaccion = true;
    await client.query("SET LOCAL statement_timeout = '3000ms'");
    if (signal?.aborted) throw new AppError('La consulta ha expirado.', 504);
    const { rows } = await client.query(sql, parametros);
    if (signal?.aborted) throw new AppError('La consulta ha expirado.', 504);
    await client.query('COMMIT');
    transaccion = false;
    return rows;
  } catch (error) {
    if (transaccion) {
      try { await client.query('ROLLBACK'); } catch { descartar = true; }
    }
    if (error instanceof AppError) throw error;
    if (error.code === '57014') throw new AppError('La consulta de datos superó el tiempo permitido.', 504);
    throw new AppError('No fue posible consultar la información.', 503);
  } finally {
    client?.release(descartar);
  }
}
