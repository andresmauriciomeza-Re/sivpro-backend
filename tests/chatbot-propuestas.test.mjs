import assert from 'node:assert/strict';
import { test } from 'node:test';
import { pool } from '../src/config/db.js';
import { prepararPropuesta, cancelarPropuesta } from '../src/services/chatbotPropuestas.service.js';

const cliente = { id: 123, nombre: 'Cliente de prueba' };
const pizza = { id_producto: 1, nombre: 'Pizza de prueba', tipo: 'Elaborado', categoria_nombre: 'Pizza', categoria_activa: true,
  estado: 'Disponible', stock_partes: 12, precio_venta: 10000, precio_grande: 15000 };
const ejemplo = 'cliente #123; pago efectivo; productos dos "Pizza de prueba" Mediana';
const contexto = () => ({ controller: new AbortController() });

function lectura(t, productos, clientes = [cliente]) {
  const comandos = [];
  t.mock.method(pool, 'connect', async () => ({
    release() {},
    async query(sql, params) {
      comandos.push(sql);
      if (!params) return {};
      assert.match(sql, /^SELECT/);
      assert.equal(params[2], 61);
      return { rows: [{ clientes, productos }] };
    },
  }));
  return comandos;
}

test('la propuesta calcula el precio del panel y usa una transacción de solo lectura', async (t) => {
  const comandos = lectura(t, [pizza]);
  const conv = contexto();
  const resultado = await prepararPropuesta(ejemplo, conv, conv.controller.signal);
  assert.equal(resultado.data.total, 20000);
  assert.equal(resultado.data.metodoSolicitado, 'Efectivo');
  assert.match(resultado.message, /Vista previa/);
  assert.equal(comandos[0], 'BEGIN READ ONLY');
  assert.equal(comandos.at(-1), 'COMMIT');
  assert.equal(comandos.length, 4);
  assert.equal(conv.propuesta.id, resultado.data.proposalId);
  cancelarPropuesta(conv, resultado.data.proposalId);
  assert.throws(() => cancelarPropuesta(conv, resultado.data.proposalId), { statusCode: 410 });
});

test('pedidos sin cliente, sin tamaño o con productos homónimos requieren aclaración', async (t) => {
  const comandos = lectura(t, [pizza]);
  const conv = contexto();
  const invitado = await prepararPropuesta(ejemplo.replace('#123', 'invitado'), conv, conv.controller.signal);
  assert.deepEqual(invitado.data.campos, ['cliente']);
  assert.equal(comandos.length, 0);
  const sinTamano = await prepararPropuesta(ejemplo.replace(' Mediana', ''), conv, conv.controller.signal);
  assert.deepEqual(sinTamano.data.campos, ['productos']);
  lectura(t, [pizza, { ...pizza, id_producto: 2 }]);
  const homonimo = await prepararPropuesta(ejemplo, conv, conv.controller.signal);
  assert.deepEqual(homonimo.data.campos, ['productos']);
  assert.equal(conv.propuesta, null);
});

test('rechaza el stock insuficiente y las cancelaciones cruzadas o vencidas', async (t) => {
  lectura(t, [{ ...pizza, stock_partes: 3 }]);
  const conv = contexto();
  await assert.rejects(prepararPropuesta(ejemplo, conv, conv.controller.signal), { statusCode: 409 });
  assert.equal(conv.propuesta, null);
  assert.throws(() => cancelarPropuesta({ propuesta: { id: 'uno', vence: Infinity } }, 'dos'), { statusCode: 410 });
  assert.throws(() => cancelarPropuesta({ propuesta: { id: 'uno', vence: 0 } }, 'uno'), { statusCode: 410 });
});

test('recopila datos en lenguaje natural y reemplaza la propuesta al corregir la cantidad', async (t) => {
  const comandos = lectura(t, [pizza]);
  const conv = contexto();
  const signal = conv.controller.signal;
  assert.deepEqual((await prepararPropuesta('Hazme un pedido de dos pizzas de prueba', conv, signal)).data.campos, ['productos']);
  assert.deepEqual((await prepararPropuesta('Medianas', conv, signal)).data.campos, ['cliente']);
  assert.deepEqual((await prepararPropuesta('Para Cliente de prueba', conv, signal)).data.campos, ['pago']);
  const lista = await prepararPropuesta('Efectivo', conv, signal);
  assert.equal(lista.data.total, 20000);
  const corregida = await prepararPropuesta('Mejor que sean tres pizzas', conv, signal);
  assert.equal(corregida.data.total, 30000);
  assert.notEqual(corregida.data.proposalId, lista.data.proposalId);
  assert.throws(() => cancelarPropuesta(conv, lista.data.proposalId), { statusCode: 410 });
  assert.equal((await prepararPropuesta('Descarta la propuesta', conv, signal)).data.estado, 'cancelada');
  assert.equal(conv.borrador, null);
  assert.equal(comandos.filter((sql) => sql === 'BEGIN READ ONLY').length, 2);
});

test('los homónimos exigen selección y los datos sensibles quedan fuera de las alternativas', async (t) => {
  lectura(t, [pizza], [{ id: 123, nombre: 'Juan Pérez' }, { id: 124, nombre: 'Juan Pérez' }]);
  const conv = contexto();
  const r = await prepararPropuesta('Hazme un pedido de dos pizzas de prueba medianas para Juan Pérez en efectivo', conv, conv.controller.signal);
  assert.equal(r.type, 'clarification');
  assert.deepEqual(r.data.campos, ['cliente']);
  assert.deepEqual(r.data.alternativas.map(({ id }) => id), [123, 124]);
  assert.equal(conv.propuesta, null);
});

test('agregar y quitar líneas vuelve a cotizar la propuesta y una transferencia sin método requiere aclaración', async (t) => {
  const bebida = { id_producto: 2, nombre: 'Bebida de prueba', tipo: 'Reventa', categoria_nombre: 'Bebidas', categoria_activa: true,
    estado: 'Disponible', stock: 5, precio_venta: 4000 };
  lectura(t, [pizza, bebida]);
  const conv = contexto();
  const signal = conv.controller.signal;
  await prepararPropuesta(ejemplo, conv, signal);
  assert.equal((await prepararPropuesta('Agrega dos "Bebida de prueba"', conv, signal)).data.total, 28000);
  assert.equal((await prepararPropuesta('Quita una "Bebida de prueba"', conv, signal)).data.total, 24000);
  const r = await prepararPropuesta('Cambia el método de pago a transferencia', conv, signal);
  assert.deepEqual(r.data.campos, ['pago']);
  assert.equal(conv.propuesta, null);
});

test('una falta ortográfica propone un producto real sin cotizarlo automáticamente', async (t) => {
  const conv = contexto();
  const comandos = [];
  t.mock.method(pool, 'connect', async () => ({
    release() {},
    async query(sql, parametros) {
      if (!parametros) return {};
      comandos.push(sql);
      if (sql.includes(' AS clientes')) return { rows: [{ clientes: [cliente], productos: [] }] };
      assert.deepEqual(parametros, ['Disponible', 'pruveba', 60]);
      return { rows: [{ nombre: 'Pizza de prueba' }, { nombre: 'Pizza especial' }] };
    },
  }));
  const r = await prepararPropuesta('cliente #123; pago efectivo; productos dos "Pizza de pruveba" Mediana', conv, conv.controller.signal);
  assert.equal(r.type, 'clarification');
  assert.deepEqual(r.data.alternativas, ['Pizza de prueba']);
  assert.equal(conv.propuesta, null);
  assert.equal(comandos.length, 2);
});
