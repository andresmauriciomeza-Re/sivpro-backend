import { validateFile } from '../validators/file.validator.js';
import { uploadFileToCloudinary } from '../services/upload.service.js';
import { descargarComprobantePrivado, emitirAccesoComprobante, guardarComprobantePrivado } from '../services/comprobanteArchivo.service.js';

const extension = { 'application/pdf': 'pdf', 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };

export async function uploadFile(req, res, next) {
  try {
    const { carpeta } = req.body;
    validateFile(req.file, carpeta);
    const { url, publicId } = carpeta === 'comprobantes'
      ? await guardarComprobantePrivado(req.usuario.id, req.file)
      : await uploadFileToCloudinary(req.file.buffer, carpeta, req.file.mimetype);

    res.set('Cache-Control', 'private, no-store').status(201).json({ url, publicId });
  } catch (error) {
    next(error);
  }
}

export async function obtenerAccesoComprobante(req, res) {
  res.json(await emitirAccesoComprobante(req.params.id, req.usuario, req.sesion.version));
}

export async function descargarArchivoComprobante(req, res) {
  const { mime, contenido } = await descargarComprobantePrivado(
    req.params.id, req.query.permiso, req.usuario, req.sesion.version
  );
  res.set('X-Content-Type-Options', 'nosniff');
  res.set('Content-Security-Policy', "default-src 'none'; sandbox");
  res.set('Content-Disposition', 'attachment; filename="comprobante.' + extension[mime] + '"');
  res.type(mime).send(contenido);
}
