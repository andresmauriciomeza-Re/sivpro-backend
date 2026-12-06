import assert from 'node:assert/strict';
import { test } from 'node:test';
import jwt from 'jsonwebtoken';
import nodemailer from 'nodemailer';
import app from '../src/app.js';
import { pool } from '../src/config/db.js';
import { enviarComprobantePorCorreo, generarPDFComprobante } from '../src/services/comprobanteVenta.service.js';
import { enviarComprobanteVenta } from '../src/services/mail.service.js';

const venta = {
  id_venta: 48,
  fecha: '2026-12-01T13:05:00',
  cliente_nombre: 'Cliente de prueba',
  monto: 51000,
  detalles: [
    { nombre: 'Pizza artesanal con un nombre largo de varios ingredientes', cantidad: 2, precio_unitario: 20000, sub_total: 40000 },
    { nombre: 'Lasaña de la casa', cantidad: 1, precio_unitario: 11000, sub_total: 11000 },
  ],
  pagos: [{ tipo: 'Efectivo' }],
};

test('el PDF incluye el logo, los ítems y las medidas térmicas', async () => {
  for (const ancho of [58, 80]) {
    const pdf = (await generarPDFComprobante(venta, ancho)).toString('latin1');
    assert.ok(pdf.startsWith('%PDF-'));
    assert.match(pdf, /\/Subtype \/Image/);
    const [, puntos] = pdf.match(/\/MediaBox \[0 0 ([\d.]+)/);
    assert.ok(Math.abs(Number(puntos) * 25.4 / 72 - ancho) < 0.01);
    for (const texto of ['Pedido #48', 'Pizza artesanal', 'ingredientes', 'Lasaña de la casa', 'Total pagado']) {
      assert.ok(pdf.includes(texto), texto);
    }
  }
  const individual = (await generarPDFComprobante({ ...venta, detalles: venta.detalles.slice(0, 1) })).toString('latin1');
  assert.match(individual, /Pizza artesanal/);
  assert.doesNotMatch(individual, /Lasaña de la casa/);
  await assert.rejects(() => generarPDFComprobante(venta, 210), /80 o 58/);
});

test('el SMTP adjunta el PDF y requiere confirmación del destinatario', async (t) => {
  const usuarioAnterior = process.env.MAIL_USER;
  const claveAnterior = process.env.MAIL_PASS;
  process.env.MAIL_USER = 'smtp@example.test';
  process.env.MAIL_PASS = 'valor-de-prueba';
  t.after(() => {
    if (usuarioAnterior === undefined) delete process.env.MAIL_USER;
    else process.env.MAIL_USER = usuarioAnterior;
    if (claveAnterior === undefined) delete process.env.MAIL_PASS;
    else process.env.MAIL_PASS = claveAnterior;
  });
  const destinatario = 'destino@example.test';
  const pdf = await generarPDFComprobante(venta);
  let estado = 'aceptado';
  t.mock.method(nodemailer, 'createTransport', () => ({
    async sendMail(mensaje) {
      assert.deepEqual(mensaje.to, { address: destinatario, name: '' });
      assert.equal(mensaje.attachments[0].content, pdf);
      assert.equal(mensaje.attachments[0].contentType, 'application/pdf');
      if (estado === 'fallo') throw Object.assign(new Error('Proveedor no disponible'), { code: 'ECONNECTION' });
      return { accepted: estado === 'aceptado' ? [destinatario] : [] };
    },
  }));
  const enviar = () => enviarComprobanteVenta({ idVenta: 48, destinatario, pdf });
  await enviar();
  estado = 'rechazado';
  await assert.rejects(enviar, /no aceptó el destinatario/);
  estado = 'fallo';
  await assert.rejects(enviar, /no aceptó el envío/);
});

test('el envío rechaza correos inválidos antes de consultar la venta', async () => {
  await assert.rejects(() => enviarComprobantePorCorreo(48, 'no-es-correo', 80), { statusCode: 400 });
});

test('las rutas protegen el PDF, el correo y el borrado de clientes', async (t) => {
  const secretoAnterior = process.env.JWT_SECRET;
  process.env.JWT_SECRET = 'clave-local-prueba-permisos-comprobante';
  t.mock.method(pool, 'query', async (sql) => {
    if (sql.includes('u.token_version')) {
      return { rows: [{ id_usuario: '10', id_rol: 3, estado: true, rol_estado: true, rol: 'Cajero' }] };
    }
    if (sql.includes('AS es_empleado')) return { rows: [{ id_rol: 3, activo: true }] };
    if (sql.includes('FROM tb_roles_permiso rp')) {
      return { rows: [{ modulo: 'Ventas', permiso: 'Ventas', privilegio: 'Ver' }] };
    }
    if (sql.includes('FROM tb_empleado e')) return { rows: [] };
    assert.fail('El flujo sin permiso llegó a una consulta de datos.');
  });
  const servidor = app.listen(0, '127.0.0.1');
  await new Promise(resolve => servidor.once('listening', resolve));
  t.after(() => {
    servidor.closeAllConnections();
    servidor.close();
    if (secretoAnterior === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = secretoAnterior;
  });
  const base = `http://127.0.0.1:${servidor.address().port}/api`;
  const token = jwt.sign({ sub: '10' }, process.env.JWT_SECRET, { algorithm: 'HS256' });
  const headers = { authorization: `Bearer ${token}` };
  assert.equal((await fetch(`${base}/ventas/48/tirilla`)).status, 401);
  assert.equal((await fetch(`${base}/ventas/48/tirilla/correo`, { method: 'POST', headers })).status, 403);
  assert.equal((await fetch(`${base}/clientes/20`, { method: 'DELETE', headers })).status, 403);
});

test('solo el titular y el personal con lectura reciben las referencias de pago por HTTP', async t => {
  const secretoAnterior = process.env.JWT_SECRET;
  const secreto = 'solo-fixture-consulta-pagos';
  process.env.JWT_SECRET = secreto;
  const referencia = 'https://res.cloudinary.com/prueba/image/upload/comprobante.png';
  const consultas = [];

  t.mock.method(pool, 'query', async (sql, params) => {
    if (sql.includes('u.token_version')) {
      const esPersonal = Number(params[0]) >= 23;
      return { rows: [{ id_usuario: params[0], id_rol: esPersonal ? 1 : 3, estado: true,
        rol_estado: true, rol: esPersonal ? 'Personal' : 'Cliente', token_version: 0 }] };
    }
    if (sql.includes('AS es_empleado')) return { rows: [{ id_rol: params[0], activo: true }] };
    if (sql.includes('FROM tb_roles_permiso rp')) {
      return { rows: params[0] === 1 ? [{ modulo: 'Ventas', permiso: 'Ventas', privilegio: 'Ver' }] : [] };
    }
    if (sql.includes('FROM tb_empleado e')) return { rows: [] };
    assert.match(sql, /c\.id_cliente = v\.id_cliente AND c\.id_usuario::text = \$2/);
    consultas.push(params);
    if (params[1] !== null && params[1] !== '21') return { rows: [] };
    return { rows: [{ total: 30000, recibido: 0, en_revision: 30000, falta: 30000, saldo_a_favor: 0,
      pagos: [{ id_pago: 9, comprobante: referencia }] }] };
  });

  const servidor = app.listen(0, '127.0.0.1');
  await new Promise(resolve => servidor.once('listening', resolve));
  t.after(() => {
    servidor.closeAllConnections();
    servidor.close();
    if (secretoAnterior === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = secretoAnterior;
  });
  const base = `http://127.0.0.1:${servidor.address().port}/api/ventas`;
  const pagos = (ruta, id) => {
    const firmado = jwt.sign({ sub: id, tv: 0 }, secreto, { algorithm: 'HS256', expiresIn: '2m' });
    return fetch(base + ruta, { headers: { authorization: 'Bearer ' + firmado } });
  };
  const propia = await pagos('/mias/48/pagos', '21');
  assert.equal(propia.status, 200);
  assert.equal(propia.headers.get('cache-control'), 'private, no-store');
  assert.equal((await propia.json()).pagos[0].comprobante, referencia);
  assert.equal((await pagos('/mias/48/pagos', '22')).status, 404);
  assert.equal((await pagos('/48/pagos', '22')).status, 403);
  const personal = await pagos('/48/pagos', '23');
  assert.equal(personal.status, 200);
  assert.equal((await personal.json()).pagos[0].comprobante, referencia);
  assert.deepEqual(consultas, [[48, '21'], [48, '22'], [48, null]]);
});
