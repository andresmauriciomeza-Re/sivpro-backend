import assert from 'node:assert/strict';
import test from 'node:test';
import { listarMisVentasController, listarVentasController, obtenerMiVentaController, obtenerVentaController } from '../src/controllers/ventas.controller.js';
import { pool } from '../src/config/db.js';
import { agruparFilasPorId, listarVentas } from '../src/services/ventas.service.js';

test('agruparFilasPorId conserva las filas y su orden por venta o devolución', () => {
  const filasDetalle = [
    { _id_venta: 21, id_detalle_venta: 212, nombre: 'Pizza' },
    { _id_venta: 20, id_detalle_venta: 201, nombre: 'Salsa' },
    { _id_venta: 21, id_detalle_venta: 211, nombre: 'Bebida' },
  ];
  const filasDevolucion = [
    { _id_devolucion: 4, id_detalle_venta: 212, motivo: 'Fría' },
    { _id_devolucion: 3, id_detalle_venta: 201, motivo: 'Tarde' },
    { _id_devolucion: 4, id_detalle_venta: 211, motivo: 'Otro' },
  ];

  const detallesPorVenta = agruparFilasPorId(filasDetalle, '_id_venta');
  const lineasPorDevolucion = agruparFilasPorId(filasDevolucion, '_id_devolucion');

  assert.deepEqual(detallesPorVenta.get('21'), [
    { _id_venta: 21, id_detalle_venta: 212, nombre: 'Pizza' },
    { _id_venta: 21, id_detalle_venta: 211, nombre: 'Bebida' },
  ]);
  assert.deepEqual(detallesPorVenta.get('20'), [
    { _id_venta: 20, id_detalle_venta: 201, nombre: 'Salsa' },
  ]);
  assert.deepEqual(lineasPorDevolucion.get('4'), [
    { _id_devolucion: 4, id_detalle_venta: 212, motivo: 'Fría' },
    { _id_devolucion: 4, id_detalle_venta: 211, motivo: 'Otro' },
  ]);
  assert.deepEqual(lineasPorDevolucion.get('3'), [
    { _id_devolucion: 3, id_detalle_venta: 201, motivo: 'Tarde' },
  ]);
});

test('el listado expone venta local y hora de finalización calculada con fecha_estado', async () => {
  const { query: original, connect: conectarOriginal } = pool;
  pool.query = async (sql, params) => {
    const consulta = sql.replace(/\s+/g, ' ').trim().toLowerCase();
    if (['begin', 'commit', 'rollback'].includes(consulta) || consulta.endsWith('for no key update')) return { rows: [] };
    if (consulta.startsWith('with completadas as')) return { rows: [] };
    if (consulta.startsWith('update tb_venta')) return { rows: [], rowCount: 0 };
    if (consulta.startsWith('select id_orden_produccion from tb_orden_produccion')) return { rows: [] };
    if (consulta.includes('from tb_venta v')) {
      assert.match(consulta, /v\.venta_local/);
      assert.match(consulta, /to_char\(case when op\.estado .*op\.tiempo_preparacion_min.*else v\.fecha_estado \+ interval '25 minutes' end, 'hh24:mi'\) as hora_completado_local/);
      assert.match(consulta, /as fin_venta_local_ms/);
      assert.match(consulta, /as fin_calentamiento_ms/);
      assert.match(consulta, /at time zone 'america\/bogota'/);
      assert.match(consulta, /v\.id_venta = \$1::int/);
      assert.deepEqual(params, [31]);
      return { rows: [{
        id_venta: 31, estado: 'Por entregar', venta_local: true,
        hora_completado_local: '00:10', estado_orden: null,
      }] };
    }
    if (consulta.includes('from tb_detalle_venta') || consulta.includes('from tb_pagos')) return { rows: [] };
    throw new Error(`Consulta no esperada en prueba: ${consulta}`);
  };
  pool.connect = async () => ({ query: pool.query, release() {} });
  try {
    const ventas = await listarVentas({ idVenta: 31 });
    assert.equal(ventas[0].venta_local, true);
    assert.equal(ventas[0].hora_completado_local, '00:10');
  } finally {
    pool.query = original;
    pool.connect = conectarOriginal;
  }
});

test('el panel del piloto lee lista y detalle sin ejecutar el avance operativo', async (t) => {
  const intentoAvance = new Error('se intentó iniciar el avance');
  const conectar = t.mock.method(pool, 'connect', async () => { throw intentoAvance; });
  t.mock.method(pool, 'query', async (sql) => {
    assert.match(sql.trim(), /^SELECT\b/i);
    return { rows: sql.includes('FROM tb_venta ') ? [{ id_venta: 31 }] : [] };
  });
  for (const controlador of [listarVentasController, obtenerVentaController]) {
    const req = { app: { locals: {} }, query: { avanzar: 'false' }, params: { id: '31' } };
    let respuesta;
    const res = { json: body => { respuesta = body; } };
    await controlador(req, res, error => assert.equal(error, intentoAvance));
    assert.equal(respuesta, undefined);
    req.app.locals.lecturasOperativasSinAvance = true;
    await controlador(req, res, error => { throw error; });
    const fila = Array.isArray(respuesta) ? respuesta[0] : respuesta;
    assert.equal(fila.id_venta, 31);
  }
  assert.equal(conectar.mock.callCount(), 2);
});

test('Mis pedidos conserva la titularidad y omite el avance solo en el piloto', async (t) => {
  const intentoAvance = new Error('se intentó iniciar el avance');
  const conectar = t.mock.method(pool, 'connect', async () => { throw intentoAvance; });
  const req = {
    app: { locals: {} },
    usuario: { id: 'titular' },
    query: { avanzar: 'false', idUsuario: 'otro' },
    params: { id: '31' },
  };
  t.mock.method(pool, 'query', async (sql, params) => {
    const consulta = sql.replace(/\s+/g, ' ').trim();
    assert.match(consulta, /^SELECT\b/i);
    if (consulta.startsWith('SELECT c.id_usuario')) {
      assert.deepEqual(params, [Number(req.params.id)]);
      return { rows: [{ id_usuario: req.params.id === '31' ? 'titular' : 'otro' }] };
    }
    if (consulta.includes('FROM tb_venta v')) {
      assert.match(consulta, /WHERE c\.id_usuario::text = \$1::text/);
      assert.deepEqual(params, consulta.includes('AND v.id_venta') ? ['titular', 31] : ['titular']);
      return { rows: [{ id_venta: 31 }] };
    }
    assert.match(consulta, /FROM tb_(detalle_venta|pagos)/);
    return { rows: [] };
  });
  let respuesta;
  const res = { json: body => { respuesta = body; } };
  for (const controlador of [listarMisVentasController, obtenerMiVentaController]) {
    req.app.locals.lecturasOperativasSinAvance = false;
    respuesta = undefined;
    await controlador(req, res, error => assert.equal(error, intentoAvance));
    assert.equal(respuesta, undefined);

    req.app.locals.lecturasOperativasSinAvance = true;
    await controlador(req, res, error => { throw error; });
    const fila = Array.isArray(respuesta) ? respuesta[0] : respuesta;
    assert.equal(fila.id_venta, 31);
  }
  req.params.id = '32';
  respuesta = undefined;
  await obtenerMiVentaController(req, res, error => assert.equal(error.statusCode, 403));
  assert.equal(respuesta, undefined);
  assert.equal(conectar.mock.callCount(), 2);
});
