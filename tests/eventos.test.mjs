import assert from 'node:assert/strict';
import http from 'node:http';
import { EventEmitter } from 'node:events';
import test from 'node:test';
import jwt from 'jsonwebtoken';
import app from '../src/app.js';
import { pool } from '../src/config/db.js';
import { avanzarAutomaticamente } from '../src/services/avanceAutomatico.service.js';
import { admiteConexion, contarConexiones, emitirCambio, emitirCambios, MAX_CONEXIONES_GLOBALES, RELACIONES, registrarConexion } from '../src/services/eventos.service.js';

const SECRET = 'test-secret-eventos';
const LECTURAS = [
  ['Ventas', 'Ventas'], ['Ventas', 'Clientes'], ['Compras', 'Insumos'], ['Compras', 'Proveedores'],
  ['Compras', 'Compra'], ['Compras', 'Orden de Compra'], ['Producción', 'Productos'],
  ['Producción', 'Orden de Producción'], ['Producción', 'Producto No Conforme'],
  ['Producción', 'Categoría de Producto'], ['Producción', 'Empleados'],
  ['Configuración', 'Usuarios'], ['Configuración', 'Roles'],
];
const esperarLote = () => new Promise(resolve => setTimeout(resolve, 325));

// Servidor real en un puerto libre y base de datos simulada: nada toca Neon.
async function levantar(t, { rol = 'Administrador', rolToken = rol, expiresIn = '1h' } = {}) {
  // La prueba puede cambiar la cuenta para simular que la sesión deja de valer.
  const cuenta = { id_usuario: '10001', estado: true, token_version: 0, id_rol: 1, rol, rol_estado: true, permisos: LECTURAS, pedidos: [] };
  const secretoAnterior = process.env.JWT_SECRET;
  process.env.JWT_SECRET = SECRET;
  t.mock.method(pool, 'query', async (sql, params) => {
    if (sql.includes('propietarios AS')) {
      if (cuenta.caida) throw new Error('Base no disponible');
      const pedido_propio = params[1].some(id => cuenta.pedidos.includes(id));
      return { rows: cuenta.estado && cuenta.rol_estado ? [{ ...cuenta, pedido_propio }] : [] };
    }
    if (sql.includes('FROM tb_usuarios u')) {
      if (cuenta.caida) throw new Error('Base no disponible');
      return { rows: [{ ...cuenta }] };
    }
    throw new Error('Consulta inesperada en la prueba');
  });
  const servidor = app.listen(0);
  await new Promise((resolve) => servidor.once('listening', resolve));
  t.after(() => {
    servidor.closeAllConnections();
    servidor.close();
    if (secretoAnterior === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = secretoAnterior;
  });
  const base = `http://127.0.0.1:${servidor.address().port}/api`;
  const token = jwt.sign({ sub: '10001', rol: rolToken, tv: 0 }, SECRET, { algorithm: 'HS256', expiresIn });
  return { base, cuenta, headers: { authorization: `Bearer ${token}` } };
}

async function esperar(condicion) {
  for (let intento = 0; intento < 200; intento += 1) {
    if (condicion()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.fail('La condición esperada no se cumplió a tiempo.');
}

function conectar(t, { base, headers }) {
  return new Promise((resolve, reject) => {
    const peticion = http.get(`${base}/eventos`, { headers }, (respuesta) => {
      const flujo = { respuesta, texto: '', terminado: false, cerrar: () => peticion.destroy() };
      respuesta.on('end', () => { flujo.terminado = true; });
      respuesta.setEncoding('utf8');
      respuesta.on('data', (bloque) => { flujo.texto += bloque; });
      respuesta.on('error', () => {});
      resolve(flujo);
    });
    peticion.on('error', reject);
    t.after(() => peticion.destroy());
  });
}

const cambios = (texto) =>
  [...texto.matchAll(/event: cambio\ndata: (.*)\n\n/g)].map(([, datos]) => JSON.parse(datos));

// Respuesta mínima para observar lo que se emite sin abrir una conexión.
function oyente(t, idUsuario = 'oyente', permisos = LECTURAS) {
  const consulta = pool.query.bind(pool);
  t.mock.method(pool, 'query', async (sql, params) => {
    if (sql.includes('propietarios AS')) {
      return { rows: params[0].map(id_usuario => ({ id_usuario, token_version: 0, permisos })) };
    }
    return consulta(sql, params);
  });
  const res = Object.assign(new EventEmitter(), {
    texto: '',
    writableEnded: false,
    write(b) { this.texto += b; return true; },
    end() { this.writableEnded = true; },
  });
  t.after(registrarConexion(idUsuario, res, { version: 0, expira: Date.now() + 10_000 }));
  return res;
}

test('GET /api/eventos sin token responde 401, también con el token en la URL', async (t) => {
  const { base, headers } = await levantar(t);
  assert.equal((await fetch(`${base}/eventos`)).status, 401);
  const token = headers.authorization.split(' ')[1];
  assert.equal((await fetch(`${base}/eventos?token=${token}`)).status, 401);
  assert.equal(contarConexiones(), 0);
});

test('con token abre el flujo, saluda y limpia el latido al cerrar', async (t) => {
  const contexto = await levantar(t);
  const { setInterval: crearOriginal, clearInterval: limpiarOriginal } = globalThis;
  const latidos = [];
  const limpiados = [];
  t.mock.method(globalThis, 'setInterval', (fn, ms, ...args) => {
    const intervalo = crearOriginal(fn, ms, ...args);
    if (ms === 25_000) latidos.push({ intervalo, fn });
    return intervalo;
  });
  t.mock.method(globalThis, 'clearInterval', (intervalo) => {
    limpiados.push(intervalo);
    limpiarOriginal(intervalo);
  });

  const flujo = await conectar(t, contexto);
  assert.equal(flujo.respuesta.statusCode, 200);
  assert.equal(flujo.respuesta.headers['content-type'], 'text/event-stream');
  assert.equal(flujo.respuesta.headers['cache-control'], 'no-cache');
  assert.equal(flujo.respuesta.headers.connection, 'keep-alive');
  assert.equal(flujo.respuesta.headers['x-accel-buffering'], 'no');
  await esperar(() => flujo.texto.includes('event: conectado\n'));
  assert.equal(latidos.length, 1);
  latidos[0].fn();
  await esperar(() => flujo.texto.includes(': ping\n\n'));
  assert.equal(contarConexiones(), 1);

  flujo.cerrar();
  await esperar(() => contarConexiones() === 0);
  assert.ok(limpiados.includes(latidos[0].intervalo));
});

test('un PATCH exitoso emite el recurso e id; uno que falla no emite nada', async (t) => {
  const contexto = await levantar(t);
  const autenticar = pool.query;
  // Permiso Compras > Proveedores > Editar para el usuario de la prueba.
  t.mock.method(pool, 'query', async (sql, params) => {
    if (sql.includes('FROM tb_usuarios u') || sql.includes('propietarios AS')) return autenticar(sql, params);
    if (sql.includes('tb_roles_permiso')) {
      return { rows: [{ modulo: 'Compras', permiso: 'Proveedores', privilegio: 'Editar' }] };
    }
    return { rows: [{ id_rol: 1, nombre: 'Administrador' }] };
  });
  // El proveedor 81 se actualiza (200); el 82 no existe (404).
  const consulta = async (sql, params) => {
    if (sql.startsWith('UPDATE tb_proveedores')) return { rows: [], rowCount: params[0] === 81 ? 1 : 0 };
    if (sql.startsWith('SELECT')) return { rows: [{ id_proveedor: 81 }] };
    return { rows: [] };
  };
  t.mock.method(pool, 'connect', async () => ({ query: consulta, release() {} }));
  const flujo = await conectar(t, contexto);
  await esperar(() => flujo.texto.includes('event: conectado'));
  const patch = (id) => fetch(`${contexto.base}/proveedores/${id}/estado`, {
    method: 'PATCH',
    headers: { ...contexto.headers, 'content-type': 'application/json' },
    body: JSON.stringify({ estado: true }),
  });

  assert.equal((await patch(82)).status, 404);
  assert.equal((await patch(81)).status, 200);
  await esperar(() => cambios(flujo.texto).length > 0);
  // Los avisos llegan en orden: si el 404 hubiera emitido, habría dos.
  assert.equal(cambios(flujo.texto).length, 1);
  const [evento] = cambios(flujo.texto);
  assert.deepEqual(Object.keys(evento), ['recurso', 'id', 'ts']);
  assert.equal(evento.recurso, 'proveedores');
  assert.equal(evento.id, '81');
  assert.equal(typeof evento.ts, 'number');
});

// Ejecuta solo el middleware de avisos de la app con una respuesta dada.
function simular(metodo, ruta, estado = 200) {
  const capa = app.router.stack.find((c) => c.handle.toString().includes('recursoModificado'));
  assert.ok(capa, 'No se encontró el middleware de avisos');
  const finales = [];
  const res = { statusCode: estado, on: (_evento, fn) => finales.push(fn) };
  capa.handle({ method: metodo, path: ruta }, res, () => {});
  for (const fn of finales) fn();
}

test('el recurso y el id salen de la ruta, sin documentos ni rutas excluidas', async (t) => {
  const observador = oyente(t);
  const emitido = async (metodo, ruta, estado) => {
    observador.texto = '';
    simular(metodo, ruta, estado);
    await esperarLote();
    return cambios(observador.texto)
      .filter(({ recurso }) => recurso !== 'permisos')
      .slice(0, 1)
      .map(({ recurso, id }) => [recurso, id]);
  };

  assert.deepEqual(await emitido('PATCH', '/ventas/81/estado'), [['ventas', '81']]);
  assert.deepEqual(await emitido('POST', '/ordenes-compra/4/recepcion'), [['ordenes-compra', '4']]);
  assert.deepEqual(await emitido('POST', '/ventas/panel', 201), [['ventas', null]]);
  assert.deepEqual(await emitido('PUT', '/parametros-costos'), [['parametros-costos', null]]);
  assert.deepEqual(await emitido('DELETE', '/roles/3', 204), [['roles', '3']]);
  assert.deepEqual(await emitido('PATCH', '/devoluciones/9/resolver'), [['ventas', null]]);
  assert.deepEqual(await emitido('PATCH', '/usuarios/10001/estado'), [['usuarios', null]]);
  assert.deepEqual(await emitido('PUT', '/clientes/10001'), [['clientes', null]]);
  assert.deepEqual(await emitido('POST', '/empleados/10001/reenviar-invitacion'), [['empleados', null]]);
  assert.deepEqual(await emitido('PUT', '/auth/perfil'), [['usuarios', null]]);
  for (const ruta of ['/auth/login', '/auth/register', '/auth/verificacion', '/auth/verificacion/reenviar',
    '/auth/recuperar/restablecer', '/auth/activacion', '/uploads', '/eventos']) {
    assert.deepEqual(await emitido('POST', ruta), [], ruta);
  }
  assert.deepEqual(await emitido('GET', '/ventas/81'), []);
  assert.deepEqual(await emitido('PATCH', '/ventas/81/estado', 409), []);
});

test('la sexta conexión de un usuario cierra la más vieja', async (t) => {
  await esperar(() => contarConexiones() === 0);
  const abiertas = Array.from({ length: 6 }, () => oyente(t, 'mismo-usuario'));
  assert.deepEqual(abiertas.map((res) => res.writableEnded), [true, false, false, false, false, false]);
  assert.equal(contarConexiones(), 5);
  emitirCambio('ventas', 81);
  await esperarLote();
  const porCambio = 1 + RELACIONES.ventas.length;
  assert.deepEqual(abiertas.map((res) => cambios(res.texto).length), [0, ...Array(5).fill(porCambio)]);
});

test('los cambios de roles notifican refresco de permisos sin filtrar recursos', async (t) => {
  const observador = oyente(t, 'sin-permisos', []);
  emitirCambio('roles', 3);
  await esperarLote();
  assert.deepEqual(cambios(observador.texto).map(({ recurso, id }) => [recurso, id]), [['permisos', null]]);
});

test('la admisión respeta simultáneamente los límites global y por usuario', async (t) => {
  await esperar(() => contarConexiones() === 0);
  const cierres = [];
  for (let usuario = 0; usuario < MAX_CONEXIONES_GLOBALES / 5; usuario += 1) {
    for (let conexion = 0; conexion < 5; conexion += 1) {
      const res = Object.assign(new EventEmitter(), {
        writableEnded: false,
        destroyed: false,
        write() { return true; },
        end() { this.writableEnded = true; },
      });
      cierres.push(registrarConexion(`capacidad-${usuario}`, res, {
        version: 0,
        expira: Date.now() + 60_000,
      }));
    }
  }
  assert.equal(contarConexiones(), MAX_CONEXIONES_GLOBALES);
  assert.equal(admiteConexion('nuevo-usuario'), false);
  assert.equal(admiteConexion('capacidad-0'), false);
  for (const cerrar of cierres) cerrar();
  assert.equal(contarConexiones(), 0);
});

test('el avance automático solo avisa cuando cambia algún estado', async (t) => {
  let completadas = [];
  const consulta = async (sql) => {
    if (sql.includes('WITH completadas')) return { rows: completadas };
    return { rows: [] };
  };
  t.mock.method(pool, 'query', consulta);
  t.mock.method(pool, 'connect', async () => ({ query: consulta, release() {} }));
  const observador = oyente(t);

  await avanzarAutomaticamente();
  assert.deepEqual(cambios(observador.texto), []);

  completadas = [{ id_orden_produccion: 1, id_venta: null }];
  await avanzarAutomaticamente();
  await esperarLote();
  const recursos = cambios(observador.texto).map((c) => c.recurso);
  assert.deepEqual(recursos.slice(0, 2), ['ordenes-produccion', 'ventas']);
  assert.equal(new Set(recursos).size, recursos.length);
});

test('el avance automático avisa cuando completa una preparación', async (t) => {
  const escrituras = [];
  const consulta = async (sql) => {
    const texto = sql.replace(/\s+/g, ' ').trim();
    if (texto.startsWith('SELECT id_orden_produccion FROM tb_orden_produccion')) {
      return { rows: [{ id_orden_produccion: 7 }] };
    }
    if (texto.includes('WHERE op.id_orden_produccion = $1::int')) {
      return { rows: [{
        id_orden_produccion: 7, id_venta: null, tipo: 'Preparacion', estado: 'En proceso',
        preparacion_vencida: true, stock_aplicado: false, historial: [], insumos_requeridos: [],
      }] };
    }
    if (texto.includes('FROM tb_detalle_orden_produccion d')) {
      return { rows: [{
        id_detalle_op: 1, id_producto: null, id_insumo: 3, nombre: 'Salsa', unidad: 'g',
        cantidad_estimada: 2, cantidad_debida: 2, insumos_consumidos: {},
      }] };
    }
    if (texto.startsWith('UPDATE')) {
      escrituras.push(texto.split(' ')[1]);
      return { rows: [], rowCount: 1 };
    }
    return { rows: [] };
  };
  t.mock.method(pool, 'query', consulta);
  t.mock.method(pool, 'connect', async () => ({ query: consulta, release() {} }));
  const observador = oyente(t);

  await avanzarAutomaticamente();

  assert.ok(escrituras.includes('tb_orden_produccion'));
  await esperarLote();
  assert.deepEqual(
    cambios(observador.texto).map(({ recurso, id }) => [recurso, id]),
    [['ordenes-produccion', '7'], ...RELACIONES['ordenes-produccion'].map((recurso) => [recurso, null])],
  );
});

const resumen = (texto) => cambios(texto).map(({ recurso, id }) => [recurso, id]);

test('cada cambio emite sus relacionados una sola vez y solo el directo lleva id', async (t) => {
  const observador = oyente(t);
  emitirCambio('compras', 5);
  await esperarLote();
  assert.deepEqual(resumen(observador.texto), [
    ['compras', '5'], ['insumos', null], ['productos', null], ['ordenes-compra', null],
  ]);

  // Dos cambios directos que se relacionan entre sí y comparten relacionados.
  observador.texto = '';
  emitirCambios([{ recurso: 'compras', id: 5 }, { recurso: 'ordenes-compra', id: 9 }]);
  await esperarLote();
  assert.deepEqual(resumen(observador.texto), [
    ['compras', '5'], ['ordenes-compra', '9'], ['insumos', null], ['productos', null],
  ]);

  observador.texto = '';
  emitirCambio('proveedores', 2);
  await esperarLote();
  assert.deepEqual(resumen(observador.texto), [['proveedores', '2']]);
});

test('el cliente recibe solo avisos de ventas propias y cambios públicos sin identificadores', async (t) => {
  const contexto = await levantar(t, { rol: 'Cliente' });
  contexto.cuenta.pedidos = ['81'];
  const cliente = await conectar(t, contexto);
  await esperar(() => cliente.texto.includes('event: conectado'));

  emitirCambio('ventas', 82);
  emitirCambio('proveedores', 2);
  await esperarLote();
  assert.deepEqual(resumen(cliente.texto), []);

  emitirCambios([{ recurso: 'ventas', id: 81 }, { recurso: 'ventas', id: 82 }, { recurso: 'categorias-productos', id: 4 }]);
  await esperar(() => cambios(cliente.texto).length === 2);
  assert.deepEqual(resumen(cliente.texto), [['ventas', null], ['categorias-productos', null]]);
});

test('un empleado recibe solo recursos con lectura y pierde acceso antes del siguiente envío', async (t) => {
  const contexto = await levantar(t, { rol: 'Empleado' });
  contexto.cuenta.permisos = [['Compras', 'Proveedores']];
  const flujo = await conectar(t, contexto);
  emitirCambios([{ recurso: 'ventas', id: 81 }, { recurso: 'proveedores', id: 2 }]);
  await esperar(() => cambios(flujo.texto).length === 1);
  assert.deepEqual(resumen(flujo.texto), [['proveedores', '2']]);

  contexto.cuenta.permisos = [];
  emitirCambio('proveedores', 3);
  await esperarLote();
  assert.equal(cambios(flujo.texto).length, 1);
});

test('basta que el token o la cuenta digan Cliente para filtrar', async (t) => {
  for (const roles of [{ rol: 'Empleado', rolToken: 'Cliente' }, { rol: 'Cliente', rolToken: 'Empleado' }]) {
    await t.test(JSON.stringify(roles), async (st) => {
      const flujo = await conectar(st, await levantar(st, roles));
      await esperar(() => flujo.texto.includes('event: conectado'));
      emitirCambios([{ recurso: 'proveedores' }, { recurso: 'productos', id: 1 }]);
      await esperar(() => cambios(flujo.texto).length > 0);
      assert.deepEqual(resumen(flujo.texto), [['productos', null]]);
      flujo.cerrar();
      await esperar(() => contarConexiones() === 0);
    });
  }
});

test('la revalidación cierra con "sesion-cerrada" solo si la sesión dejó de valer', async (t) => {
  await esperar(() => contarConexiones() === 0);
  const contexto = await levantar(t);
  const crearOriginal = globalThis.setInterval;
  const limpiarOriginal = globalThis.clearInterval;
  let revalidar;
  let intervalo;
  const limpiados = [];
  t.mock.method(globalThis, 'setInterval', (fn, ms, ...args) => {
    const creado = crearOriginal(fn, ms, ...args);
    if (ms === 25_000) [revalidar, intervalo] = [fn, creado];
    return creado;
  });
  t.mock.method(globalThis, 'clearInterval', (creado) => {
    limpiados.push(creado);
    limpiarOriginal(creado);
  });
  const flujo = await conectar(t, contexto);
  await esperar(() => flujo.texto.includes('event: conectado'));
  const revalidarYEsperar = async () => {
    revalidar();
    await esperarLote();
  };

  await revalidarYEsperar();
  contexto.cuenta.caida = true;
  emitirCambio('ventas', 81);
  await revalidarYEsperar();
  assert.deepEqual(cambios(flujo.texto), []);
  assert.equal(contarConexiones(), 1);
  assert.doesNotMatch(flujo.texto, /sesion-cerrada/);

  contexto.cuenta.caida = false;
  contexto.cuenta.token_version = 1;
  await revalidarYEsperar();
  await esperar(() => flujo.terminado);
  assert.match(flujo.texto, /event: sesion-cerrada\ndata: \{\}\n\n/);
  assert.equal(contarConexiones(), 0);
  await esperar(() => limpiados.includes(intervalo));
});

test('el flujo cierra al vencer el JWT aunque no haya cambios', async (t) => {
  const contexto = await levantar(t, { expiresIn: '2s' });
  const flujo = await conectar(t, contexto);
  assert.equal(flujo.respuesta.statusCode, 200);
  await esperar(() => flujo.terminado);
  assert.match(flujo.texto, /event: sesion-cerrada/);
});

test('la capacidad SSE devuelve 503, código y Retry-After sin abrir una conexión adicional', async t => {
  const { base, headers } = await levantar(t);
  for (let i = 0; i < MAX_CONEXIONES_GLOBALES; i++) {
    const res = Object.assign(new EventEmitter(), { write: () => true });
    t.after(registrarConexion('fixture-' + i, res, { version: 0, expira: Date.now() + 10_000 }));
  }
  const respuesta = await fetch(base + '/eventos', { headers });
  assert.equal(respuesta.status, 503);
  assert.equal(respuesta.headers.get('retry-after'), '25');
  assert.deepEqual((await respuesta.json()).error.code, 'EVENTOS_CAPACIDAD');
  assert.equal(contarConexiones(), MAX_CONEXIONES_GLOBALES);
});
