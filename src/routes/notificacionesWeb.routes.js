import { Router } from 'express';
import { verificarToken } from '../middlewares/auth.js';
import {
  contarNotificacionesWeb,
  listarNotificacionesWeb,
  marcarTodasNotificacionesWebLeidas,
  marcarNotificacionWebLeida,
} from '../controllers/notificacionesWeb.controller.js';

const router = Router();

router.use('/notificaciones', verificarToken);
router.get('/notificaciones', listarNotificacionesWeb);
router.get('/notificaciones/no-leidas', contarNotificacionesWeb);
router.patch('/notificaciones/leidas', marcarTodasNotificacionesWebLeidas);
router.patch('/notificaciones/:id/leida', marcarNotificacionWebLeida);

export default router;
