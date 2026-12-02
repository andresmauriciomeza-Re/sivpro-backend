import assert from 'node:assert/strict';
import { test } from 'node:test';
import { pool } from '../src/config/db.js';
import { interpretarTurnoPedido } from '../src/services/chatbotBorradores.service.js';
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

test('cancelar una propuesta mientras se recalcula evita que reaparezca', async (t) => {
  lectura(t, [pizza]);
  const conv = contexto();
  const signal = conv.controller.signal;
  const inicial = await prepararPropuesta(ejemplo, conv, signal);
  let terminar;
  let iniciar;
  const iniciada = new Promise((resolve) => { iniciar = resolve; });
  const bloqueada = new Promise((resolve) => { terminar = resolve; });
  t.mock.method(pool, 'connect', async () => ({
    release() {},
    async query(sql, params) {
      if (!params) return {};
      iniciar();
      await bloqueada;
      return { rows: [{ clientes: [cliente], productos: [pizza] }] };
    },
  }));
  const edicion = prepararPropuesta('Mejor que sean tres pizzas', conv, signal);
  await iniciada;
  cancelarPropuesta(conv, inicial.data.proposalId);
  terminar();
  await assert.rejects(edicion, { statusCode: 410 });
  assert.equal(conv.propuesta, null);
  assert.equal(conv.borrador, null);
});

test('elige una alternativa guardada y conserva cantidad, tamaño, cliente y pago', async (t) => {
  const conv = contexto();
  const signal = conv.controller.signal;
  t.mock.method(pool, 'connect', async () => ({
    release() {},
    async query(sql, params) {
      if (!params) return {};
      if (params[2] === 60) return { rows: [{ nombre: pizza.nombre }] };
      return { rows: [{ clientes: [cliente], productos: params[1].includes('pizza de prueba') ? [pizza] : [] }] };
    },
  }));
  const sugerencia = await prepararPropuesta(ejemplo.replace('prueba', 'pruveba'), conv, signal);
  assert.deepEqual(sugerencia.data.alternativas, [pizza.nombre]);
  const propuesta = await prepararPropuesta('Elige Pizza de prueba', conv, signal);
  assert.equal(propuesta.data.total, 20000);
  assert.equal(propuesta.data.cliente.id, 123);
  assert.equal(propuesta.data.metodoSolicitado, 'Efectivo');
});
test('un cliente aproximado solo se ofrece como alternativa de selección explícita', async (t) => {
  const conv = contexto();
  t.mock.method(pool, 'connect', async () => ({
    release() {},
    async query(sql, params) {
      if (!params) return {};
      if (sql.includes(' AS clientes')) {
        return { rows: [{ clientes: params[0] === 123 ? [{ id: 123, nombre: 'Juan Pérez' }] : [], productos: [pizza] }] };
      }
      assert.deepEqual(params, ['juan peres', 60]);
      return { rows: [{ id: 123, nombre: 'Juan Pérez' }] };
    },
  }));
  const sugerencia = await prepararPropuesta(ejemplo.replace('#123', 'Juan Peres'), conv, conv.controller.signal);
  assert.deepEqual(sugerencia.data.alternativas, [{ id: 123, nombre: 'Juan Pérez' }]);
  assert.equal(conv.propuesta, null);
  assert.equal((await prepararPropuesta('cliente #123', conv, conv.controller.signal)).data.total, 20000);
});

test('las alternativas de una línea no incluyen productos de otra línea del pedido', async (t) => {
  const bebida = { ...pizza, id_producto: 2, nombre: 'Bebida' };
  lectura(t, [pizza, bebida]);
  const conv = contexto();
  const resultado = await prepararPropuesta(
    'cliente #123; pago efectivo; productos dos "Pizza de prueba" Mediana, una "Bebi"',
    conv, conv.controller.signal,
  );
  assert.deepEqual(resultado.data.alternativas, ['Bebida']);
});

test('reanuda el borrador y exige una hora vigente del mismo día si se solicita recogida', async (t) => {
  const FechaReal = Date;
  t.mock.method(globalThis, 'Date', class extends FechaReal {
    constructor(...args) {
      super(...(args.length ? args : ['2026-12-02T18:00:00Z']));
    }
    static now() { return FechaReal.parse('2026-12-02T18:00:00Z'); }
  });
  lectura(t, [pizza]);
  const conv = contexto();
  const signal = conv.controller.signal;
  const pedidoConHora = await prepararPropuesta('Hazme un pedido de dos pizzas de prueba mediana para recoger a las 19:00', conv, signal);
  assert.equal(conv.borrador.entrada.lineas[0].cantidad, 2);
  assert.equal(conv.borrador.entrada.horaRecogida, '19:00:00');
  assert.deepEqual(pedidoConHora.data.campos, ['cliente']);
  const primera = await prepararPropuesta(ejemplo, conv, signal);
  const ambigua = await prepararPropuesta('Es para recoger a las siete', conv, signal);
  assert.deepEqual(ambigua.data.campos, ['horaRecogida']);
  assert.equal(conv.propuesta, null);
  const valida = await prepararPropuesta('A las siete de la noche', conv, signal);
  assert.equal(valida.data.horaRecogida, '19:00:00');
  assert.equal(conv.propuesta.horaRecogida, '19:00:00');
  assert.notEqual(valida.data.proposalId, primera.data.proposalId);
  const retomada = await prepararPropuesta('Listo, sigamos con el pedido', conv, signal);
  assert.equal(retomada.data.total, primera.data.total);
  assert.equal(retomada.data.horaRecogida, '19:00:00');
  const otroDia = await prepararPropuesta('Es para recoger mañana a las 19:00', conv, signal);
  assert.deepEqual(otroDia.data.campos, ['horaRecogida']);
  assert.equal(conv.propuesta, null);
});


test('la recogida relativa usa la hora de Bogotá y no cruza al día siguiente', () => {
  const ahora = new Date('2026-12-02T18:40:00Z');
  assert.equal(interpretarTurnoPedido('para recoger dentro de dos horas', {}, ahora).borrador.horaRecogida, '15:40:00');
  assert.equal(interpretarTurnoPedido('dentro de dos horas', {}, new Date('2026-12-03T04:10:00Z')).borrador.horaRecogida, null);
});
