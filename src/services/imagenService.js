import cloudinary from '../config/cloudinary.js';
import AppError from '../errors/AppError.js';
import { randomUUID } from 'node:crypto';

export function subirImagen(buffer, carpeta = 'sivpro/productos', mimetype) {
  const esPdf = mimetype === 'application/pdf';
  return new Promise((resolve, reject) => {
    const stream = cloudinary.uploader.upload_stream(
      {
        folder: carpeta,
        resource_type: esPdf ? 'raw' : 'image',
        ...(esPdf ? { public_id: `${randomUUID()}.pdf` } : {}),
      },
      (error, result) => {
        if (error) {
          console.error('Falló la subida a Cloudinary', {
            estadoProveedor: Number.isInteger(error.http_code) ? error.http_code : undefined,
          });
          return reject(
            new AppError('No se pudo subir el archivo a Cloudinary.', 502)
          );
        }
        resolve({
          url: result.secure_url,
          publicId: result.public_id,
        });
      }
    );

    stream.end(buffer);
  });
}
