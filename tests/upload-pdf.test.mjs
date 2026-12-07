import assert from 'node:assert/strict';
import test from 'node:test';
import { validateFile, fileFilter, MAX_FILE_SIZE } from '../src/validators/file.validator.js';

import { validarComprobante } from '../src/validators/ventas.validator.js';

const pdfBytes = Buffer.from('%PDF-1.7\n1 0 obj\n<< /Type /Catalog >>\nendobj\nstartxref\n9\n%%EOF\n');
const pdf = { mimetype: 'application/pdf', size: pdfBytes.length, buffer: pdfBytes };
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jA5sAAAAASUVORK5CYII=', 'base64');

test('admite PDF en comprobantes y conserva imágenes en otras carpetas', () => {
  validateFile(pdf, 'comprobantes');
  validateFile({ mimetype: 'image/png', size: 1 }, 'productos');
  validateFile({ mimetype: 'image/png', size: png.length, buffer: png }, 'comprobantes');
  fileFilter({}, pdf, (error, aceptado) => {
    assert.equal(error, null);
    assert.equal(aceptado, true);
  });
});

test('rechaza PDF fuera de comprobantes, inválidos o mayores de 5 MB', () => {
  assert.throws(() => validateFile(pdf, 'productos'), /solo se permiten en comprobantes/);
  assert.throws(() => validateFile({ ...pdf, buffer: Buffer.from('imagen') }, 'comprobantes'), /PDF válido/);
  assert.throws(() => validateFile({ ...pdf, size: MAX_FILE_SIZE + 1 }, 'comprobantes'), /5 MB/);
  assert.throws(() => validateFile({ ...pdf, mimetype: 'image/png' }, 'comprobantes'), /no coincide/);
});

test('rechaza archivos truncados aunque declaren su firma original', () => {
  assert.throws(() => validateFile({ ...pdf, buffer: pdfBytes.subarray(0, 15) }, 'comprobantes'), { statusCode: 415 });
  assert.throws(() => validateFile({ mimetype: 'image/png', buffer: png.subarray(0, 20) }, 'comprobantes'), { statusCode: 415 });
});

test('un comprobante solo acepta referencias privadas emitidas por la API', () => {
  const tipo = 'Nequi';
  const comprobante = '/api/comprobantes/12345678-1234-1234-1234-123456789abc';
  assert.equal(validarComprobante({ tipo, comprobante }).comprobante, comprobante);
  for (const url of ['https://example.test/a', '//example.test/a', comprobante + '?permiso=otro', comprobante + '/archivo']) {
    assert.throws(() => validarComprobante({ tipo, comprobante: url }), { statusCode: 400, code: 'COMPROBANTE_REFERENCIA_INVALIDA' });
  }
});

test('Cloudinary conserva la carga de productos y excluye comprobantes privados', async t => {
  const { default: cloudinary } = await import('../src/config/cloudinary.js');
  const { uploadFileToCloudinary } = await import('../src/services/upload.service.js');
  const mock = t.mock.method(cloudinary.uploader, 'upload_stream', (opciones, callback) => {
    assert.equal(opciones.folder, 'sivpro/productos');
    assert.equal(opciones.resource_type, 'image');
    return {
      end(bytes) {
        assert.equal(bytes, png);
        callback(null, {
          secure_url: 'https://res.cloudinary.com/ejemplo/image/upload/referencia.png',
          public_id: 'sivpro/productos/referencia',
        });
      },
    };
  });
  assert.throws(() => uploadFileToCloudinary(pdfBytes, 'comprobantes', 'application/pdf'), { statusCode: 400 });
  assert.equal(mock.mock.callCount(), 0);
  const resultado = await uploadFileToCloudinary(png, 'productos', 'image/png');
  assert.equal(mock.mock.callCount(), 1);
  assert.deepEqual(Object.keys(resultado), ['url', 'publicId']);
});
