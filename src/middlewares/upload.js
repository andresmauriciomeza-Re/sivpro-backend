import multer from 'multer';
import { MAX_FILE_SIZE, fileFilter } from '../validators/file.validator.js';

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_FILE_SIZE, files: 1, fields: 4, parts: 6, fieldSize: 1024 },
  fileFilter,
});

export const uploadMiddleware = upload.single('archivo');
