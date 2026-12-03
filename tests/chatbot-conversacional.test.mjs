import assert from 'node:assert/strict';
import { test } from 'node:test';
import { pool } from '../src/config/db.js';
import { procesarConsultaChatbot } from '../src/services/chatbot.service.js';
import { reconocerCortesia } from '../src/services/chatbotCortesia.service.js';
import { interpretarPregunta } from '../src/services/chatbotIntenciones.service.js';
import { ejecutarLectura } from '../src/services/chatbotLectura.service.js';

const usuario = { id: 'sesion-sintetica', idRol: 1, nombre: 'Gloria de prueba' };

test('cortesía personalizada y cortes de hora de América/Bogotá', async (t) => {
  for (const [hora, saludo] of [['16:59', 'Buenos días'], ['17:00', 'Buenas tardes'], ['23:59', 'Buenas tardes']]) {
    const ahora = new Date('2026-12-03T' + hora + ':00Z');
    assert.match(reconocerCortesia('¡Buenas!', usuario.nombre, ahora).respuesta.message, new RegExp(saludo + ', Gloria'));
  }
  assert.match(reconocerCortesia('Hola', 'Gloria', new Date('2026-12-04T00:00:00Z')).respuesta.message, /Buenas noches/);
  assert.doesNotMatch(reconocerCortesia('Buenas noches').respuesta.message, /Gloria|undefined/);
  const red = t.mock.method(globalThis, 'fetch', () => assert.fail('Un saludo no requiere Gemini'));
  const bd = t.mock.method(pool, 'connect', () => assert.fail('La cortesía no consulta datos empresariales'));
  const respuestas = await Promise.all(['Hola', '¿Cómo estás?', 'Muchas gracias']
    .map((pregunta, i) => procesarConsultaChatbot({ pregunta, usuario: { ...usuario, id: usuario.id + i } })));
  assert.ok(respuestas.every(({ type }) => type === 'success'));
  for (const pregunta of ['Gracias por la información', 'Hasta luego']) {
    assert.equal((await procesarConsultaChatbot({ pregunta, usuario })).type, 'success');
  }
  assert.equal(red.mock.callCount(), 0);
  assert.equal(bd.mock.callCount(), 0);
  assert.equal(reconocerCortesia('¡Hola! ¿Cuánto vendimos hoy?').pregunta, 'Cuánto vendimos hoy');
});

test('reconoce sinónimos, errores de escritura, periodos y cambios de módulo', () => {
  const ahora = new Date('2026-12-03T20:00:00Z');
  for (const [pregunta, herramienta] of [
    ['¿Cuánto vendimos hoy?', 'consultarVentas'], ['¿Cuánta plata hicimos hoy?', 'consultarVentas'],
    ['¿Cuáles fueron los ingresos de hoy?', 'consultarVentas'], ['Dame las vnetas de hoy', 'consultarVentas'],
    ['¿Cuánta masa tenemos?', 'consultarInsumos'], ['¿Tenemos masa disponible?', 'consultarInsumos'],
    ['¿Nos queda harina?', 'consultarInsumos'], ['¿Qué insumos están por agotarse?', 'consultarInsumos'],
    ['¿Cuáles proveedores están activos?', 'consultarProveedores'],
    ['¿Qué proveedor nos vende la harina?', 'proveedoresInsumo'],
    ['¿Cuándo fue la última compra de queso?', 'consultarInsumosComprados'],
    ['¿Qué productos compró más el cliente «Gloria de prueba»?', 'productosVendidos'],
  ]) {
    assert.equal(interpretarPregunta(pregunta, { ultima: 'insumos', insumo: 1 }, ahora).herramienta, herramienta, pregunta);
  }
  assert.deepEqual(interpretarPregunta('Ventas este año', null, ahora).argumentos, { desde: '2026-01-01', hasta: '2026-12-03' });
  assert.deepEqual(interpretarPregunta('Ventas en noviembre de 2025', null, ahora).argumentos, { desde: '2025-11-01', hasta: '2025-11-30' });
});

test('un timeout de PostgreSQL se distingue de una interrupción técnica', async (t) => {
  let codigo = '57014';
  const liberar = t.mock.fn();
  const sentencias = [];
  t.mock.method(pool, 'connect', async () => ({
    release: liberar,
    async query(sql, params) {
      sentencias.push(sql);
      if (params) throw Object.assign(new Error('detalle interno'), { code: codigo });
    },
  }));
  await assert.rejects(ejecutarLectura('SELECT 1', []), { statusCode: 504, message: /tiempo permitido/ });
  codigo = '08006';
  await assert.rejects(ejecutarLectura('SELECT 1', []), { statusCode: 503, message: 'No fue posible consultar la información.' });
  assert.equal(sentencias.filter((s) => s === 'ROLLBACK').length, 2);
  assert.equal(liberar.mock.callCount(), 2);
});
