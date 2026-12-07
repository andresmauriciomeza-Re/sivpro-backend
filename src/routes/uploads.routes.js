import { Router } from 'express';
import { uploadMiddleware } from '../middlewares/upload.js';
import normalizeFolderMiddleware from '../middlewares/normalizeFolder.js';
import { verificarToken } from '../middlewares/auth.js';
import { uploadRateLimit } from '../utils/uploadLimiter.js';
import { descargarArchivoComprobante, obtenerAccesoComprobante, uploadFile } from '../controllers/upload.controller.js';

const router = Router();

router.post(
  '/uploads',
  verificarToken,
  uploadRateLimit,
  uploadMiddleware,
  normalizeFolderMiddleware,
  uploadFile
);

router.use('/comprobantes', (_req, res, next) => {
  res.set('Cache-Control', 'private, no-store');
  res.set('Referrer-Policy', 'no-referrer');
  next();
}, verificarToken);
router.get('/comprobantes/:id', obtenerAccesoComprobante);
router.get('/comprobantes/:id/archivo', descargarArchivoComprobante);

export default router;
