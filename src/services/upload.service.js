import { subirImagen } from './imagenService.js';
import AppError from '../errors/AppError.js';

export function uploadFileToCloudinary(buffer, carpeta, mimetype) {
  if (carpeta === 'comprobantes') {
    throw new AppError('La carga de comprobantes requiere almacenamiento privado.', 400);
  }
  return subirImagen(buffer, `sivpro/${carpeta}`, mimetype);
}
