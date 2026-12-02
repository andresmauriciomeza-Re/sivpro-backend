import assert from 'node:assert/strict';
import { once } from 'node:events';
import { test } from 'node:test';
process.env.FRONTEND_URL = 'http://localhost:5173, https://panel.example.test/';
const { default: app } = await import('../src/app.js');
import { pool, transaction } from '../src/config/db.js';

test('una conexión con rollback fallido se descarta y se conserva el error original', async (t) => {
  const original = new Error('Error de la operación');
  const liberaciones = [];
  t.mock.method(pool, 'connect', async () => ({
    async query(sql) {
      if (sql === 'ROLLBACK') throw new Error('Conexión interrumpida');
    },
    release(descartar) { liberaciones.push(descartar); },
  }));

  await assert.rejects(transaction(() => { throw original; }), (error) => error === original);
  assert.deepEqual(liberaciones, [true]);
});

test('el contrato HTTP informa JSON malformado y cuerpos demasiado grandes', async (t) => {
  const servidor = app.listen(0, '127.0.0.1');
  t.after(() => new Promise((resolve) => {
    servidor.close(resolve);
    servidor.closeAllConnections();
  }));
  await once(servidor, 'listening');
  const url = 'http://127.0.0.1:' + servidor.address().port + '/api/chatbot/consulta';
  for (const [body, status] of [['{', 400], [JSON.stringify({ question: 'x'.repeat(103000) }), 413]]) {
    const respuesta = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body });
    assert.equal(respuesta.status, status);
    const resultado = await respuesta.json();
    assert.equal(resultado.type, 'error');
    assert.equal(resultado.error.message, resultado.message);
    assert.equal(resultado.error.statusCode, status);
  }
});

test('CORS exposes only the request ID to configured origins', async (t) => {
  const servidor = app.listen(0, '127.0.0.1');
  t.after(() => new Promise((resolve) => {
    servidor.close(resolve);
    servidor.closeAllConnections();
  }));
  await once(servidor, 'listening');
  const base = 'http://127.0.0.1:' + servidor.address().port + '/api';
  const consulta = base + '/chatbot/consulta';

  for (const origin of ['http://localhost:5173', 'https://panel.example.test']) {
    const preflight = await fetch(consulta, { method: 'OPTIONS', headers: {
      Origin: origin,
      'Access-Control-Request-Method': 'POST',
      'Access-Control-Request-Headers': 'authorization,content-type,idempotency-key',
    } });
    assert.equal(preflight.status, 204);
    assert.equal(preflight.headers.get('Access-Control-Allow-Origin'), origin);
    assert.match(preflight.headers.get('Access-Control-Allow-Methods'), /\bPOST\b/);
    assert.equal(preflight.headers.get('Access-Control-Allow-Headers'),
      'authorization,content-type,idempotency-key');

    const error = await fetch(consulta, { method: 'POST', headers: {
      Origin: origin, 'Content-Type': 'application/json',
    }, body: '{' });
    assert.equal(error.status, 400);
    assert.match(error.headers.get('X-Request-Id'), /^[0-9a-f-]{36}$/);

    const exito = await fetch(base + '/health', { headers: { Origin: origin } });
    assert.equal(exito.status, 200);
    for (const respuesta of [exito, error]) {
      assert.equal(respuesta.headers.get('Access-Control-Allow-Origin'), origin);
      assert.equal(respuesta.headers.get('Access-Control-Expose-Headers'), 'X-Request-Id');
      await respuesta.body.cancel();
    }
  }

  const rechazada = await fetch(consulta, { method: 'OPTIONS', headers: {
    Origin: 'https://otro.example.test', 'Access-Control-Request-Method': 'POST',
  } });
  assert.equal(rechazada.headers.get('Access-Control-Allow-Origin'), null);
  assert.equal(rechazada.headers.get('Access-Control-Expose-Headers'), null);
  await rechazada.body.cancel();
});
