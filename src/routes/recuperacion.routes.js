import { Router } from 'express';
import { solicitarRateLimit, verificarRateLimit } from '../utils/recoveryLimiter.js';
import {
  validarSolicitudRecuperacion,
  validarVerificacionCodigo,
  validarRestablecimiento,
} from '../validators/recuperacion.validator.js';
import {
  solicitarCodigo,
  verificarCodigo,
  restablecer,
} from '../controllers/recuperacion.controller.js';

const router = Router();

router.post(
  '/auth/recuperar/solicitar',
  validarSolicitudRecuperacion,
  solicitarRateLimit,
  solicitarCodigo
);

router.post(
  '/auth/recuperar/verificar',
  validarVerificacionCodigo,
  verificarRateLimit,
  verificarCodigo
);

router.post(
  '/auth/recuperar/restablecer',
  validarRestablecimiento,
  verificarRateLimit,
  restablecer
);

export default router;
