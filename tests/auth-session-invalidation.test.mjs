import assert from 'node:assert/strict';
import { test } from 'node:test';
import jwt from 'jsonwebtoken';
import { pool } from '../src/config/db.js';
import { verificarToken } from '../src/middlewares/auth.js';
import { createHash, randomBytes } from 'node:crypto';
import bcrypt from 'bcryptjs';
import nodemailer from 'nodemailer';
import { activarCuenta, obtenerDatosActivacion } from '../src/services/activacion.service.js';
import { actualizarPerfilUsuario, login } from '../src/services/auth.service.js';
import { reenviarInvitacion } from '../src/services/empleados.service.js';
import { procesarSolicitudRecuperacion, restablecerContrasena, verificarCodigoRecuperacion } from '../src/services/recuperacion.service.js';
import { editarCliente } from '../src/services/usuarios.service.js';
import { reenviarVerificacion, verificarCorreo } from '../src/services/verificacion.service.js';

const SECRET = 'test-secret-session-invalidation';

async function verificar(token, t, usuario) {
  const secretoAnterior = process.env.JWT_SECRET;
  t.after(() => {
    if (secretoAnterior === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = secretoAnterior;
  });
  process.env.JWT_SECRET = SECRET;
  t.mock.method(pool, 'query', async () => ({ rows: [usuario] }));

  const req = {
    headers: { authorization: `Bearer ${token}` },
  };
  const resultado = await new Promise((resolve) => {
    verificarToken(req, {}, (error) => resolve({ error, usuario: req.usuario }));
  });
  return resultado;
}

test('una contraseña cambiada invalida tokens con una versión anterior', async (t) => {
  const tokenAnterior = jwt.sign({ sub: 'usuario-prueba', tv: 0 }, SECRET, {
    algorithm: 'HS256',
    expiresIn: '1h',
  });
  const { error } = await verificar(tokenAnterior, t, {
    id_usuario: 'usuario-prueba',
    estado: true,
    token_version: 1,
    rol: 'Cliente',
    rol_estado: true,
  });

  assert.equal(error?.statusCode, 401);
  assert.equal(error?.code, 'SESION_INVALIDADA');
});

test('un token antiguo sin tv sigue válido cuando token_version es cero', async (t) => {
  const tokenAnterior = jwt.sign({ sub: 'usuario-prueba' }, SECRET, {
    algorithm: 'HS256',
    expiresIn: '1h',
  });
  const { error, usuario } = await verificar(tokenAnterior, t, {
    id_usuario: 'usuario-prueba',
    estado: true,
    token_version: 0,
    rol: 'Cliente',
    rol_estado: true,
  });

  assert.equal(error, undefined);
  assert.equal(usuario.id, 'usuario-prueba');
  assert.equal(usuario.rol, 'Cliente');
});

test('un token vencido responde con el código TOKEN_EXPIRADO', async (t) => {
  const tokenVencido = jwt.sign({ sub: 'usuario-prueba' }, SECRET, {
    algorithm: 'HS256',
    expiresIn: -1,
  });
  const { error } = await verificar(tokenVencido, t, {
    id_usuario: 'usuario-prueba',
    estado: true,
    token_version: 0,
    rol: 'Cliente',
    rol_estado: true,
  });

  assert.equal(error?.statusCode, 401);
  assert.equal(error?.code, 'TOKEN_EXPIRADO');
});

test('PostgreSQL aislado: recuperación, verificación y activación', {
  skip: process.env.SIVPRO_AUTH_TEST_CLUSTER !== 'aislado-3821',
  timeout: 30_000,
}, async (t) => {
  const destino = new URL(process.env.DATABASE_URL);
  assert.equal(destino.hostname, '127.0.0.1');
  assert.equal(destino.port, '55449');
  assert.equal(destino.pathname, '/sivpro_auth_3821_test');
  t.after(() => pool.end());
  const { rows: [servidor] } = await pool.query(`
    SELECT current_database() AS base, host(inet_server_addr()) AS host, inet_server_port() AS puerto,
           to_regclass('public.tb_usuarios') AS usuarios
  `);
  assert.deepEqual(servidor, { base: 'sivpro_auth_3821_test', host: '127.0.0.1', puerto: 55449, usuarios: null });

  await pool.query(`
    CREATE TABLE tb_roles (id_rol int PRIMARY KEY, nombre text NOT NULL, estado boolean NOT NULL DEFAULT TRUE);
    CREATE TABLE tb_usuarios (
      id_usuario text PRIMARY KEY, id_rol int NOT NULL REFERENCES tb_roles,
      nombre text NOT NULL, correo varchar(60) UNIQUE, telefono text, tipo_documento text,
      estado boolean NOT NULL DEFAULT TRUE, contrasena text, token_version int NOT NULL DEFAULT 0,
      token_activacion text UNIQUE, token_activacion_expira timestamptz,
      codigo_recuperacion text, codigo_expira timestamptz
    );
    CREATE TABLE tb_cliente (id_cliente int GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      id_usuario text UNIQUE REFERENCES tb_usuarios, estado boolean NOT NULL DEFAULT TRUE);
    CREATE TABLE tb_empleado (id_empleado int GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      id_usuario text UNIQUE REFERENCES tb_usuarios, estado boolean NOT NULL DEFAULT TRUE);
    CREATE TABLE tb_contratacion_empleado (id_contrato int PRIMARY KEY, id_empleado int, fecha_inicio date, fecha_final date);
    CREATE TABLE tb_empleado_roles (id_contrato int, id_rol int);
    CREATE TABLE tb_permisos (id_permiso int PRIMARY KEY, modulo text, nombre text, estado boolean);
    CREATE TABLE tb_privilegio (id_privilegio int PRIMARY KEY, nombre text);
    CREATE TABLE tb_roles_permiso (id_rol int, id_permiso int, id_privilegio int);
    INSERT INTO tb_roles (id_rol, nombre) VALUES (1,'Administrador'), (2,'Empleado'), (3,'Cliente');
  `);

  const envAnterior = { MAIL_PROVIDER: process.env.MAIL_PROVIDER, MAIL_USER: process.env.MAIL_USER,
    MAIL_PASS: process.env.MAIL_PASS, JWT_SECRET: process.env.JWT_SECRET };
  t.after(() => {
    for (const [clave, valor] of Object.entries(envAnterior)) {
      if (valor === undefined) delete process.env[clave];
      else process.env[clave] = valor;
    }
  });
  Object.assign(process.env, { MAIL_PROVIDER: 'smtp', MAIL_USER: 'buzon@example.test',
    MAIL_PASS: randomBytes(24).toString('hex'), JWT_SECRET: SECRET });
  const enviados = [];
  t.mock.method(nodemailer, 'createTransport', () => ({
    async sendMail(mensaje) {
      enviados.push(mensaje);
      return { accepted: [mensaje.to] };
    },
  }));

  const codigo = '246810';
  const codigoNuevo = '135791';
  const contrasena = 'ClaveSintetica-23';
  const contrasenaNueva = 'ClaveSintetica-52';
  const hashCodigo = await bcrypt.hash(codigo, 4);
  const hashNuevo = await bcrypt.hash(codigoNuevo, 4);
  const hashContrasena = await bcrypt.hash(contrasena, 4);
  const esEstado = (estado) => (error) => error?.statusCode === estado;
  const token = () => randomBytes(32).toString('hex');
  const hashToken = (valor) => createHash('sha256').update(valor).digest('hex');
  const consultaReal = pool.query.bind(pool);

  async function crearCuenta(id, opciones = {}) {
    const { pendiente = null, estado = true, rol = 3, correo = id + '@example.test', vencido = false } = opciones;
    await pool.query(`
      INSERT INTO tb_usuarios (id_usuario, nombre, id_rol, correo, telefono, tipo_documento, estado, contrasena,
          token_activacion, token_activacion_expira, codigo_recuperacion, codigo_expira)
      VALUES ($1, 'Persona sintética', $2, $3, '3000000000', 'CC', $4, $5, $6,
          clock_timestamp() + INTERVAL '10 minutes', $7, clock_timestamp() + $8::interval)
    `, [id, rol, correo, estado, hashContrasena, pendiente && hashToken(pendiente), hashCodigo,
      vencido ? '-1 minute' : '10 minutes']);
    if (rol === 2) await pool.query('INSERT INTO tb_empleado (id_usuario) VALUES ($1)', [id]);
    else if (rol === 3) await pool.query('INSERT INTO tb_cliente (id_usuario) VALUES ($1)', [id]);
    return correo;
  }

  function verificarSesion(origen, id) {
    const firmado = jwt.sign({ sub: id, tv: 0, origen }, SECRET, { algorithm: 'HS256', expiresIn: '1h' });
    return new Promise((resolve) => verificarToken({ headers: { authorization: 'Bearer ' + firmado } }, {}, resolve));
  }

  function leerMismoOriginal(subtest, prefijo) {
    let lecturas = 0;
    let liberar;
    const ambasLecturas = new Promise((resuelve) => { liberar = resuelve; });
    subtest.mock.method(pool, 'query', async (sql, valores) => {
      const resultado = await consultaReal(sql, valores);
      if (sql.trim().startsWith(prefijo)) {
        lecturas += 1;
        if (lecturas === 2) liberar();
        await ambasLecturas;
      }
      return resultado;
    });
  }

  await t.test('un solo consumo concurrente revoca JWT de ambos orígenes', async () => {
    const correo = await crearCuenta('consumo');
    for (const origen of ['contrasena', 'google']) assert.equal(await verificarSesion(origen, 'consumo'), undefined);
    assert.deepEqual(await verificarCodigoRecuperacion(correo, codigo), { valido: true });
    const resultados = await Promise.allSettled([
      restablecerContrasena(correo, codigo, contrasenaNueva),
      restablecerContrasena(correo, codigo, contrasenaNueva),
    ]);
    assert.equal(resultados.filter((r) => r.status === 'fulfilled').length, 1);
    assert.equal(resultados.find((r) => r.status === 'rejected').reason.statusCode, 400);
    for (const origen of ['contrasena', 'google']) {
      assert.equal((await verificarSesion(origen, 'consumo')).code, 'SESION_INVALIDADA');
    }
    await assert.rejects(restablecerContrasena(correo, codigo, contrasenaNueva), esEstado(400));
  });

  await t.test('revocar todas las sesiones valida contraseña y solo consume una versión', async () => {
    const { revocarSesionesUsuario } = await import('../src/services/auth.service.js');
    const id = 'revocar-todas';
    await crearCuenta(id);
    await assert.rejects(revocarSesionesUsuario(id, 0, randomBytes(20).toString('hex')), { statusCode: 403 });
    assert.equal(await verificarSesion('contrasena', id), undefined);
    const { default: app } = await import('../src/app.js');
    const servidor = app.listen(0, '127.0.0.1');
    await new Promise(resolve => servidor.once('listening', resolve));
    try {
      const firmado = jwt.sign({ sub: id, tv: 0, origen: 'contrasena' }, SECRET, { algorithm: 'HS256', expiresIn: '1h' });
      const revocar = body => fetch(`http://127.0.0.1:${servidor.address().port}/api/auth/sesiones/revocar`, {
        method: 'POST',
        headers: { authorization: 'Bearer ' + firmado, 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      assert.equal((await revocar({})).status, 400);
      const resultados = await Promise.all([revocar({ contrasena }), revocar({ contrasena })]);
      assert.deepEqual(resultados.map(r => r.status).sort(), [204, 401]);
      const exito = resultados.find(r => r.status === 204);
      assert.equal(exito.headers.get('cache-control'), 'no-store');
      assert.equal(await exito.text(), '');
    } finally {
      servidor.closeAllConnections();
      servidor.close();
    }
    const invalidas = await Promise.all(['contrasena', 'google'].map(origen => verificarSesion(origen, id)));
    assert.ok(invalidas.every(error => error?.code === 'SESION_INVALIDADA'));
    const { rows: [cuenta] } = await pool.query('SELECT token_version, codigo_recuperacion FROM tb_usuarios WHERE id_usuario = $1', [id]);
    assert.deepEqual(cuenta, { token_version: 1, codigo_recuperacion: null });
  });

  await t.test('la recuperación excluye cuentas pendientes, inactivas y códigos expirados', async () => {
    const pendiente = await crearCuenta('pendiente', { pendiente: token() });
    const inactiva = await crearCuenta('inactiva', { estado: false });
    const vencida = await crearCuenta('vencida', { vencido: true });
    const previos = enviados.length;
    for (const correo of [pendiente, inactiva]) await procesarSolicitudRecuperacion(correo);
    assert.equal(enviados.length, previos);
    for (const correo of [pendiente, inactiva, vencida]) {
      await assert.rejects(verificarCodigoRecuperacion(correo, codigo), esEstado(400));
      await assert.rejects(restablecerContrasena(correo, codigo, contrasenaNueva), esEstado(400));
    }
  });

  await t.test('una baja después de verificar impide completar la recuperación', async (subtest) => {
    const correo = await crearCuenta('baja');
    const hashReal = bcrypt.hash.bind(bcrypt);
    subtest.mock.method(bcrypt, 'hash', async (...args) => {
      await pool.query('UPDATE tb_usuarios SET estado = FALSE WHERE id_usuario = $1', ['baja']);
      return hashReal(...args);
    });
    await assert.rejects(restablecerContrasena(correo, codigo, contrasenaNueva), esEstado(400));
  });

  await t.test('agotar el código anterior conserva el desafío recién emitido', async (subtest) => {
    const correo = await crearCuenta('nuevo-codigo');
    // El hash representa una emisión única, igual que los hashes con sal generados por el servicio.
    await consultaReal('UPDATE tb_usuarios SET codigo_recuperacion = $1 WHERE id_usuario = $2',
      [await bcrypt.hash(codigo, 4), 'nuevo-codigo']);
    subtest.mock.method(pool, 'query', async (sql, valores) => {
      if (sql.includes('SET codigo_recuperacion = $1, codigo_expira = NULL')) {
        await consultaReal('UPDATE tb_usuarios SET codigo_recuperacion = $1 WHERE id_usuario = $2', [hashNuevo, 'nuevo-codigo']);
      }
      return consultaReal(sql, valores);
    });
    for (let intento = 0; intento < 4; intento += 1) {
      await assert.rejects(verificarCodigoRecuperacion(correo, codigoNuevo), esEstado(400));
    }
    await assert.rejects(verificarCodigoRecuperacion(correo, codigoNuevo), esEstado(429));
    assert.deepEqual(await verificarCodigoRecuperacion(correo, codigoNuevo), { valido: true });
  });

  await t.test('perfil y edición administrativa invalidan el código al cambiar el correo', async () => {
    const perfil = await crearCuenta('perfil');
    const cliente = await crearCuenta('cliente');
    await actualizarPerfilUsuario('perfil', perfil, '3110000000');
    assert.deepEqual(await verificarCodigoRecuperacion(perfil, codigo), { valido: true });
    for (const [anterior, nuevo, aplicar] of [
      [perfil, 'perfil-nuevo@example.test', (correo) => actualizarPerfilUsuario('perfil', correo, '3110000000')],
      [cliente, 'cliente-nuevo@example.test', (correo) => editarCliente('cliente', { nombre: 'Persona Sintética', correo, telefono: '3110000000' })],
    ]) {
      await aplicar(nuevo);
      for (const correo of [anterior, nuevo]) {
        await assert.rejects(restablecerContrasena(correo, codigo, contrasenaNueva), esEstado(400));
      }
    }
  });

  await t.test('normalización, ambigüedad histórica y colisiones de escritura', async (subtest) => {
    await crearCuenta('mixto', { correo: '  MIXTO@example.test  ' });
    assert.equal((await login('mixto@example.test', contrasena)).usuario.id, 'mixto');
    await crearCuenta('duplicado', { correo: 'mixto@example.test' });
    await assert.rejects(login('mixto@example.test', contrasena), esEstado(401));
    await assert.rejects(verificarCodigoRecuperacion('mixto@example.test', codigo), esEstado(400));
    await crearCuenta('colision-a');
    await crearCuenta('colision-b');
    leerMismoOriginal(subtest, 'SELECT 1 FROM tb_usuarios WHERE LOWER(BTRIM(correo))');
    const resultados = await Promise.allSettled([
      actualizarPerfilUsuario('colision-a', 'colision@example.test', '3110000000'),
      actualizarPerfilUsuario('colision-b', 'colision@example.test', '3110000000'),
    ]);
    assert.equal(resultados.filter((r) => r.status === 'fulfilled').length, 1);
    assert.equal(resultados.find((r) => r.status === 'rejected').reason.statusCode, 409);
  });

  await t.test('activación de empleado comprueba propósito y admite un único consumo', async () => {
    const invitacion = token();
    const cliente = token();
    const bloqueado = token();
    await crearCuenta('invitacion', { rol: 2, pendiente: invitacion });
    await crearCuenta('registro', { pendiente: cliente });
    await crearCuenta('deshabilitada', { rol: 2, pendiente: bloqueado, estado: false });
    await assert.rejects(obtenerDatosActivacion(bloqueado), esEstado(400));
    await assert.rejects(activarCuenta(bloqueado, contrasenaNueva), esEstado(400));
    await assert.rejects(activarCuenta(cliente, contrasenaNueva), esEstado(400));
    await assert.rejects(verificarCorreo(invitacion), esEstado(400));
    assert.ok((await obtenerDatosActivacion(invitacion)).correoEnmascarado);
    const resultados = await Promise.allSettled([activarCuenta(invitacion, contrasenaNueva), activarCuenta(invitacion, contrasenaNueva)]);
    assert.equal(resultados.filter((r) => r.status === 'fulfilled').length, 1);
    assert.equal(resultados.find((r) => r.status === 'rejected').reason.statusCode, 400);
    await verificarCorreo(cliente);
    await assert.rejects(verificarCorreo(cliente), esEstado(400));
  });

  await t.test('los reenvíos simultáneos de invitación emiten un único desafío', async (subtest) => {
    const anterior = token();
    await crearCuenta('reenviar-empleado', { rol: 2, pendiente: anterior });
    leerMismoOriginal(subtest, 'SELECT u.token_activacion, u.correo');
    const previos = enviados.length;
    const resultados = await Promise.allSettled([reenviarInvitacion('reenviar-empleado'), reenviarInvitacion('reenviar-empleado')]);
    assert.equal(resultados.filter((r) => r.status === 'fulfilled').length, 1);
    assert.equal(resultados.find((r) => r.status === 'rejected').reason.statusCode, 409);
    assert.equal(enviados.length, previos + 1);
    await assert.rejects(obtenerDatosActivacion(anterior), esEstado(400));
  });

  await t.test('los reenvíos simultáneos del registro conservan la respuesta genérica', async (subtest) => {
    const anterior = token();
    const correo = await crearCuenta('reenviar-cliente', { pendiente: anterior });
    leerMismoOriginal(subtest, 'SELECT u.id_usuario, u.correo, u.token_activacion');
    const previos = enviados.length;
    const resultados = await Promise.all([reenviarVerificacion(correo), reenviarVerificacion(correo)]);
    assert.deepEqual(resultados[0], resultados[1]);
    assert.equal(enviados.length, previos + 1);
    await assert.rejects(verificarCorreo(anterior), esEstado(400));
  });
});

test('PostgreSQL aislado: gobierno de accesos y contratos', {
  skip: process.env.SIVPRO_AUTH_TEST_CLUSTER !== 'aislado-3821',
  timeout: 30_000,
}, async (t) => {
  const destino = new URL(process.env.DATABASE_URL);
  assert.equal(destino.hostname, '127.0.0.1');
  assert.equal(destino.port, '55449');
  assert.equal(destino.pathname, '/sivpro_auth_3821_test');
  const { Pool } = (await import('pg')).default;
  const fixture = new Pool({ connectionString: destino.href, options: '-c search_path=gobierno_prueba,public' });
  const { rows: [servidor] } = await fixture.query('SELECT current_database() AS base, inet_server_port() AS puerto');
  assert.deepEqual(servidor, { base: 'sivpro_auth_3821_test', puerto: 55449 });
  // La suite de autenticación ejecutada antes cierra su pool. Los servicios
  // cargan el mismo objeto, por lo que sus consultas se redirigen a este fixture.
  t.mock.method(pool, 'connect', fixture.connect.bind(fixture));
  t.mock.method(pool, 'query', fixture.query.bind(fixture));
  await fixture.query('CREATE SCHEMA gobierno_prueba');
  t.after(async () => {
    await fixture.query('DROP SCHEMA gobierno_prueba CASCADE');
    await fixture.end();
  });

  await fixture.query(`
    CREATE TABLE tb_roles (id_rol int GENERATED BY DEFAULT AS IDENTITY (START WITH 20) PRIMARY KEY,
      nombre text NOT NULL, descripcion text, estado boolean NOT NULL DEFAULT TRUE);
    CREATE TABLE tb_usuarios (
      id_usuario text PRIMARY KEY, id_rol int NOT NULL REFERENCES tb_roles, nombre text NOT NULL,
      correo text UNIQUE, telefono text, tipo_documento text, estado boolean NOT NULL DEFAULT TRUE,
      contrasena text, token_version int NOT NULL DEFAULT 0, token_activacion text,
      token_activacion_expira timestamptz, codigo_recuperacion text, codigo_expira timestamptz
    );
    CREATE TABLE tb_empleado (id_empleado int GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      id_usuario text UNIQUE REFERENCES tb_usuarios, estado boolean NOT NULL DEFAULT TRUE);
    CREATE TABLE tb_cliente (id_cliente int GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      id_usuario text UNIQUE REFERENCES tb_usuarios, estado boolean NOT NULL DEFAULT TRUE);
    CREATE TABLE tb_contratacion_empleado (id_contrato int GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      id_empleado int REFERENCES tb_empleado, fecha_inicio date, fecha_final date);
    CREATE TABLE tb_empleado_roles (id_contrato int REFERENCES tb_contratacion_empleado, id_rol int REFERENCES tb_roles);
    CREATE TABLE tb_permisos (id_permiso int PRIMARY KEY, modulo text, nombre text, descripcion text, estado boolean DEFAULT TRUE);
    CREATE TABLE tb_privilegio (id_privilegio int PRIMARY KEY, nombre text, descripcion text);
    CREATE TABLE tb_roles_permiso (id_rol int REFERENCES tb_roles, id_permiso int REFERENCES tb_permisos, id_privilegio int REFERENCES tb_privilegio);
    CREATE TABLE tb_venta (id_venta int PRIMARY KEY, id_cliente int REFERENCES tb_cliente);
    CREATE TABLE tb_orden_produccion (id_orden_produccion int PRIMARY KEY, id_venta int REFERENCES tb_venta);
    INSERT INTO tb_roles (id_rol, nombre) VALUES
      (1, 'Administrador'), (2, 'Empleado'), (3, 'Cliente'), (4, 'Contratador'), (5, 'Supervisor');
    INSERT INTO tb_permisos (id_permiso, modulo, nombre) VALUES
      (1, 'Configuración', 'Roles'), (2, 'Configuración', 'Usuarios'), (3, 'Producción', 'Empleados'),
      (4, 'Ventas', 'Ventas');
    INSERT INTO tb_privilegio (id_privilegio, nombre) VALUES (1, 'Crear'), (2, 'Editar'), (3, 'Ver');
    INSERT INTO tb_roles_permiso VALUES
      (1,1,1), (1,1,2), (1,2,2), (1,3,1), (1,3,2), (1,4,3), (4,1,1), (4,3,1), (5,4,3);
    INSERT INTO tb_usuarios (id_usuario, id_rol, nombre, correo) VALUES
      ('admin-uno', 1, 'Admin Uno', 'admin-uno@example.test'),
      ('admin-dos', 1, 'Admin Dos', 'admin-dos@example.test'),
      ('contratador', 4, 'Contratador', 'contratador@example.test'),
      ('cliente', 3, 'Cliente', 'cliente@example.test');
    INSERT INTO tb_cliente (id_usuario) VALUES ('cliente');
  `);
  const { crearRol, editarRol, bloquearGobiernoAccesos, medirContinuidadAdministrativa,
    protegerContinuidadAdministrativa } = await import('../src/services/roles.service.js');
  const { crearEmpleado } = await import('../src/services/empleados.service.js');
  const { cambiarEstadoUsuario } = await import('../src/services/usuarios.service.js');
  const actor = { id: 'admin-uno', version: 0 };
  const limitado = { id: 'contratador', version: 0 };
  const administracion = { nombre: 'Acceso temporal', descripcion: '', activo: false,
    accesos: { 'Configuración::Usuarios': ['Editar'] } };
  const contratacion = { nombre: 'Persona de prueba', tipoDocumento: 'CC', telefono: '3110000000',
    estado: true, fechaInicio: '2035-01-01', cargos: ['Supervisor'], correo: 'distinto@example.test' };

  await t.test('valida delegación incluso sobre roles inactivos y cargos futuros', async () => {
    await assert.rejects(crearRol(administracion, limitado), { code: 'PRIVILEGIOS_NO_DELEGABLES' });
    await assert.rejects(crearEmpleado({ ...contratacion, numeroDocumento: 'cliente' }, limitado),
      { code: 'PRIVILEGIOS_NO_DELEGABLES' });
    const creado = await crearRol(administracion, actor);
    assert.equal(creado.activo, false);
    await assert.rejects(editarRol(1, administracion, actor), { statusCode: 403 });
  });

  await t.test('protege administrador y usa el correo almacenado durante un alta de personal', async (st) => {
    const anterior = Object.fromEntries(['MAIL_PROVIDER', 'RESEND_FROM', 'RESEND_API_KEY'].map(clave => [clave, process.env[clave]]));
    Object.assign(process.env, { MAIL_PROVIDER: 'resend', RESEND_FROM: 'equipo@example.test', RESEND_API_KEY: randomBytes(24).toString('hex') });
    st.after(() => {
      for (const [clave, valor] of Object.entries(anterior)) {
        if (valor === undefined) delete process.env[clave];
        else process.env[clave] = valor;
      }
    });
    const envios = [];
    st.mock.method(globalThis, 'fetch', async (url, opciones) => {
      assert.equal(url, 'https://api.resend.com/emails');
      envios.push(...JSON.parse(opciones.body).to);
      return Response.json({ id: 'dc6e36d1-053b-4f4a-927e-fde821b07d8d' });
    });
    const contrasena = await bcrypt.hash(randomBytes(24).toString('hex'), 4);
    await fixture.query("UPDATE tb_usuarios SET contrasena = $1 WHERE id_usuario = 'cliente'", [contrasena]);
    await assert.rejects(crearEmpleado({ ...contratacion, numeroDocumento: 'admin-dos' }, actor), { statusCode: 403 });
    const resultado = await crearEmpleado({ ...contratacion, numeroDocumento: 'cliente' }, actor);
    assert.equal(resultado.correo, 'cliente@example.test');
    assert.deepEqual(envios, ['cliente@example.test']);
    const { rows: [cuenta] } = await fixture.query("SELECT id_rol, token_version FROM tb_usuarios WHERE id_usuario = 'cliente'");
    assert.deepEqual(cuenta, { id_rol: 2, token_version: 1 });
  });

  await t.test('SSE consulta PostgreSQL y solo avisa al dueño de una venta', async () => {
    const { default: app } = await import('../src/app.js');
    const { emitirCambio } = await import('../src/services/eventos.service.js');
    await fixture.query(`INSERT INTO tb_venta SELECT 65, id_cliente FROM tb_cliente WHERE id_usuario = 'cliente'`);
    const anterior = process.env.JWT_SECRET;
    process.env.JWT_SECRET = SECRET;
    const servidor = app.listen(0, '127.0.0.1');
    await new Promise(resolve => servidor.once('listening', resolve));
    const control = new AbortController();
    try {
      const firmado = jwt.sign({ sub: 'cliente', tv: 1, rol: 'Cliente' }, SECRET, {
        algorithm: 'HS256', expiresIn: '1h',
      });
      const respuesta = await fetch(`http://127.0.0.1:${servidor.address().port}/api/eventos`, {
        headers: { authorization: 'Bearer ' + firmado },
        signal: AbortSignal.any([control.signal, AbortSignal.timeout(3000)]),
      });
      assert.equal(respuesta.status, 200);
      const lector = respuesta.body.getReader();
      const texto = new TextDecoder();
      assert.match(texto.decode((await lector.read()).value), /event: conectado/);
      emitirCambio('ventas', 65);
      assert.match(texto.decode((await lector.read()).value), /"recurso":"ventas","id":null/);
    } finally {
      control.abort();
      servidor.closeAllConnections();
      servidor.close();
      if (anterior === undefined) delete process.env.JWT_SECRET;
      else process.env.JWT_SECRET = anterior;
    }
  });

  await t.test('comprobar y actualizar continuidad bajo un mismo bloqueo impide dos bajas', async () => {
    const { transaction } = await import('../src/config/db.js');
    const baja = id => transaction(async client => {
      await bloquearGobiernoAccesos(client);
      const antes = await medirContinuidadAdministrativa(client);
      await client.query('UPDATE tb_usuarios SET estado = false WHERE id_usuario = $1', [id]);
      await protegerContinuidadAdministrativa(client, antes);
    });
    const resultados = await Promise.allSettled([baja('admin-uno'), baja('admin-dos')]);
    assert.equal(resultados.filter(r => r.status === 'fulfilled').length, 1);
    assert.equal(resultados.find(r => r.status === 'rejected').reason.code, 'ULTIMO_ACCESO_ADMINISTRATIVO');
    const { rows: [admin] } = await fixture.query('SELECT id_usuario FROM tb_usuarios WHERE id_rol = 1 AND estado');
    await assert.rejects(cambiarEstadoUsuario(admin.id_usuario, false, limitado), { statusCode: 403 });
  });
});
