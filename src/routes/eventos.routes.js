import { Router } from 'express';
import jwt from 'jsonwebtoken';
import { verificarToken } from '../middlewares/auth.js';
import { registrarConexion } from '../services/eventos.service.js';

const INTERVALO_LATIDO_MS = 25_000;
const INTERVALO_REVALIDACION_MS = 5 * 60_000;

const router = Router();

// El token viaja solo en el encabezado Authorization, nunca en la URL.
router.get('/eventos', verificarToken, (req, res) => {
  // El cliente pudo irse mientras se validaba el token: no registrar nada.
  if (req.socket.destroyed) return;

  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  res.flushHeaders();
  res.write(`event: conectado\ndata: ${JSON.stringify({ ts: Date.now() })}\n\n`);

  const { authorization } = req.headers;
  // El token ya lo verificó verificarToken; aquí solo se lee el rol que trae,
  // que es el efectivo al iniciar sesión (un empleado inactivo entra como Cliente).
  const rolDelToken = jwt.decode(authorization.split(' ')[1])?.rol;
  // Se aplica el más restrictivo entre el rol del token y el de la cuenta.
  const esCliente = (rolCuenta) =>
    [rolDelToken, rolCuenta].some((rol) => String(rol ?? '').trim().toLowerCase() === 'cliente');
  const sesion = { esCliente: esCliente(req.usuario.rol) };

  const quitar = registrarConexion(req.usuario.id, res, sesion);
  // Evita que Render corte la conexión por inactividad.
  const latido = setInterval(() => {
    if (!res.writableEnded) res.write(': ping\n\n');
  }, INTERVALO_LATIDO_MS);

  // La conexión puede durar más que la sesión: se repite la misma validación de
  // las demás rutas (vigencia, usuario y rol activos, token_version).
  const revalidacion = setInterval(() => {
    const peticion = { headers: { authorization } };
    void verificarToken(peticion, res, (error) => {
      if (res.writableEnded) return;
      if (!error) {
        sesion.esCliente = esCliente(peticion.usuario.rol);
        return;
      }
      // Un fallo de la base no cierra la sesión: se reintenta en la próxima ronda.
      if (error.statusCode !== 401) return;
      quitar();
      res.end('event: sesion-cerrada\ndata: {}\n\n');
    });
  }, INTERVALO_REVALIDACION_MS);

  res.on('close', () => {
    clearInterval(latido);
    clearInterval(revalidacion);
    quitar();
  });
});

export default router;
