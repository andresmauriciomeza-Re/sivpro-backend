import assert from 'node:assert/strict';
import { once } from 'node:events';
import { test } from 'node:test';
import app from '../src/app.js';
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
