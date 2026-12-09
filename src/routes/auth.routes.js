import { Router } from 'express';
import {
  limitarCambiosGoogle,
  limitarConfirmacionGoogle,
  limitarIngresoGoogle,
  limitarRegistroGoogle,
  limitarSolicitudCambioCorreoIp,
  limitarSolicitudCambioCorreoCuenta,
  limitarRevocacionSesionesCuenta,
  limitarRevocacionSesionesIp,
  loginRateLimit,
  perfilRateLimit,
} from '../utils/loginLimiter.js';
import { registerRateLimit } from '../utils/registerLimiter.js';
import { activacionRateLimit } from '../utils/activacionLimiter.js';
import { reenvioVerificacionRateLimit } from '../utils/verificacionLimiter.js';
import {
  validarReenvioVerificacion,
  validarVerificacion,
} from '../validators/verificacion.validator.js';
import {
  validarActualizacionPerfil,
  validarSolicitudCambioCorreo,
  validarConfirmacionCambioCorreo,
  validarDesvinculacionGoogle,
  validarIngresoGoogle,
  validarLogin,
  validarRegistro,
  validarRegistroGoogle,
  validarRevocacionSesiones,
  validarVinculacionGoogle,
} from '../validators/auth.validator.js';
import { verificarToken } from '../middlewares/auth.js';
import {
  desvincularDispositivoFcmController,
  registrarDispositivoFcmController,
} from '../controllers/dispositivosPush.controller.js';
import {
  validarDesvinculacionDispositivoFcm,
  validarRegistroDispositivoFcm,
} from '../validators/dispositivosPush.validator.js';
import {
  actualizarPerfil,
  confirmarCambioCorreoControlador,
  solicitarCambioCorreoControlador,
  desvincularCuentaGoogle,
  exigirGoogleHabilitado,
  iniciarSesion,
  iniciarSesionGoogle,
  obtenerPerfil,
  reenviarVerificacionControlador,
  registrar,
  registrarGoogle,
  revocarSesiones,
  verificarCorreoControlador,
  verificarSesionParaGoogle,
  vincularCuentaGoogle,
} from '../controllers/auth.controller.js';

const router = Router();

router.post('/auth/register', registerRateLimit, validarRegistro, registrar);
// Verificación de correo (PÚBLICAS, sin sesión). POST y no GET: el enlace del
// correo abre el frontend y es este el que confirma, así los escáneres de
// correo que abren enlaces no consumen el token.
router.post('/auth/verificacion', activacionRateLimit, validarVerificacion, verificarCorreoControlador);
router.post(
  '/auth/verificacion/reenviar',
  validarReenvioVerificacion,
  reenvioVerificacionRateLimit,
  reenviarVerificacionControlador
);
router.post('/auth/login', loginRateLimit, validarLogin, iniciarSesion);
router.post('/auth/google', exigirGoogleHabilitado, limitarIngresoGoogle, validarIngresoGoogle, iniciarSesionGoogle);
router.post(
  '/auth/google/registro',
  exigirGoogleHabilitado,
  limitarRegistroGoogle,
  validarIngresoGoogle,
  validarRegistroGoogle,
  registrarGoogle
);
router.post(
  '/auth/google/vincular',
  exigirGoogleHabilitado,
  limitarCambiosGoogle,
  verificarSesionParaGoogle,
  limitarConfirmacionGoogle,
  validarVinculacionGoogle,
  vincularCuentaGoogle
);
router.post(
  '/auth/google/desvincular',
  exigirGoogleHabilitado,
  limitarCambiosGoogle,
  verificarSesionParaGoogle,
  limitarConfirmacionGoogle,
  validarDesvinculacionGoogle,
  desvincularCuentaGoogle
);
router.post(
  '/auth/sesiones/revocar',
  (_req, res, next) => { res.set('Cache-Control', 'no-store'); next(); },
  limitarRevocacionSesionesIp,
  verificarToken,
  limitarRevocacionSesionesCuenta,
  validarRevocacionSesiones,
  revocarSesiones
);
router.get('/auth/me', verificarToken, obtenerPerfil);
router.post(
  '/auth/dispositivos/fcm',
  verificarToken,
  validarRegistroDispositivoFcm,
  registrarDispositivoFcmController,
);
router.post(
  '/auth/dispositivos/fcm/desvincular',
  verificarToken,
  validarDesvinculacionDispositivoFcm,
  desvincularDispositivoFcmController,
);
router.put(
  '/auth/perfil',
  verificarToken,
  perfilRateLimit,
  validarActualizacionPerfil,
  actualizarPerfil
);

router.use('/auth/perfil/correo', (_req, res, next) => {
  res.set('Cache-Control', 'no-store');
  next();
}, verificarToken);
router.post('/auth/perfil/correo/solicitar',
  limitarSolicitudCambioCorreoIp, limitarSolicitudCambioCorreoCuenta,
  validarSolicitudCambioCorreo, solicitarCambioCorreoControlador);
router.post('/auth/perfil/correo/confirmar',
  validarConfirmacionCambioCorreo, confirmarCambioCorreoControlador);

export default router;
