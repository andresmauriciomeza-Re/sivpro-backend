import AppError from '../errors/AppError.js';

export const MAX_FILE_SIZE = 5 * 1024 * 1024;

export const ALLOWED_MIME_TYPES = [
  'image/jpeg',
  'image/png',
  'image/webp',
  'application/pdf',
];

export const ALLOWED_FOLDERS = [
  'productos',
  'comprobantes',
  'proveedores',
  'no-conformes',
];

export const DEFAULT_FOLDER = 'otros';

export function idReferenciaComprobante(valor) {
  return typeof valor === 'string' && valor.length === 54
    ? /^\/api\/comprobantes\/([a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})$/.exec(valor)?.[1] ?? null
    : null;
}

export function origenPublicoComprobantes() {
  const configurado = process.env.PUBLIC_API_ORIGIN?.trim();
  if (!configurado) return '';
  let url;
  try {
    url = new URL(configurado);
  } catch {
    throw new AppError('El origen público de comprobantes no está configurado correctamente.', 503, 'COMPROBANTES_ORIGEN_INVALIDO');
  }
  if (url.protocol !== 'https:' || url.username || url.password || url.pathname !== '/' || url.search || url.hash) {
    throw new AppError('El origen público de comprobantes no está configurado correctamente.', 503, 'COMPROBANTES_ORIGEN_INVALIDO');
  }
  return url.origin;
}

export function normalizarReferenciaComprobante(valor) {
  if (idReferenciaComprobante(valor)) return valor;
  const origen = origenPublicoComprobantes();
  const prefijo = origen + '/api/comprobantes/';
  if (!origen || typeof valor !== 'string' || !valor.startsWith(prefijo)) return null;
  const ruta = valor.slice(origen.length);
  return idReferenciaComprobante(ruta) ? ruta : null;
}

export function fileFilter(req, file, cb) {
  if (!ALLOWED_MIME_TYPES.includes(file.mimetype)) {
    return cb(
      new AppError('Tipo de archivo no permitido. Use JPG, PNG, WEBP o PDF.', 415)
    );
  }
  cb(null, true);
}

function contenidoComprobanteValido(bytes, tipo) {
  if (!Buffer.isBuffer(bytes)) return false;
  switch (tipo) {
    case 'application/pdf':
      return /^%PDF-\d\.\d(?:\r\n?|\n)/.test(bytes.subarray(0, 16).toString('ascii'))
        && /startxref\s+\d+\s+%%EOF\s*$/.test(bytes.subarray(-1024).toString('latin1'));
    case 'image/jpeg':
      return bytes.length > 12 && bytes.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]))
        && bytes.includes(Buffer.from([0xff, 0xda]), 3) && bytes.readUInt16BE(bytes.length - 2) === 0xffd9;
    case 'image/png':
      return bytes.length >= 57 && bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))
        && bytes.readUInt32BE(8) === 13 && bytes.toString('ascii', 12, 16) === 'IHDR'
        && bytes.readUInt32BE(16) > 0 && bytes.readUInt32BE(20) > 0
        && bytes.includes(Buffer.from('IDAT'), 33)
        && bytes.subarray(-12).equals(Buffer.from('0000000049454e44ae426082', 'hex'));
    case 'image/webp':
      return bytes.length >= 20 && bytes.toString('ascii', 0, 4) === 'RIFF'
        && bytes.readUInt32LE(4) === bytes.length - 8 && bytes.toString('ascii', 8, 12) === 'WEBP'
        && ['VP8 ', 'VP8L', 'VP8X'].includes(bytes.toString('ascii', 12, 16))
        && bytes.readUInt32LE(16) > 0 && bytes.readUInt32LE(16) <= bytes.length - 20;
    default:
      return false;
  }
}

export function validateFile(file, carpeta) {
  if (!file) {
    throw new AppError('El campo "archivo" es obligatorio.', 400);
  }
  if (!ALLOWED_MIME_TYPES.includes(file.mimetype)) {
    throw new AppError(
      'Tipo de archivo no permitido. Use JPG, PNG, WEBP o PDF.',
      415
    );
  }
  if (file.size > MAX_FILE_SIZE || file.buffer?.length > MAX_FILE_SIZE) {
    throw new AppError('El archivo supera el máximo permitido de 5 MB.', 413);
  }
  if (file.mimetype === 'application/pdf' && carpeta !== 'comprobantes') {
    throw new AppError('Los PDF solo se permiten en comprobantes.', 415);
  }
  if (carpeta === 'comprobantes' && !contenidoComprobanteValido(file.buffer, file.mimetype)) {
    const mensaje = file.mimetype === 'application/pdf'
      ? 'El archivo no es un PDF válido.'
      : 'El contenido de la imagen no coincide con su tipo.';
    throw new AppError(mensaje, 415);
  }
}

export function normalizeFolder(value) {
  const carpeta = typeof value === 'string' ? value.trim().toLowerCase() : '';
  return ALLOWED_FOLDERS.includes(carpeta) ? carpeta : DEFAULT_FOLDER;
}
