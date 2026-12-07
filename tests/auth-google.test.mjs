import assert from 'node:assert/strict';
import { EventEmitter, once } from 'node:events';
import { test } from 'node:test';
import bcrypt from 'bcryptjs';
import { Auth } from 'firebase-admin/auth';
import jwt from 'jsonwebtoken';
import nodemailer from 'nodemailer';
import app from '../src/app.js';
import { pool } from '../src/config/db.js';

const proyecto = 'sivpro-77efe';
const claveLocal = 'ClaveLocalDePrueba1';
const secretoPruebas = 'firma-local-solo-pruebas-google';
const roles = new Map([[1, 'Administrador'], [2, 'Empleado'], [3, 'Cliente'], [4, 'Cocina']]);
const permiso = { modulo: 'Producción', permiso: 'Categoría de Producto', privilegio: 'Ver' };
const permisoAdmin = { modulo: 'Configuración', permiso: 'Roles', privilegio: 'Ver' };

test('Google Sign-In por HTTP con Firebase y PostgreSQL simulados', async t => {
  const variables = {
    MAIL_PROVIDER: 'smtp', MAIL_USER: 'pruebas@example.test', MAIL_PASS: 'prueba',
    JWT_SECRET: secretoPruebas, JWT_EXPIRES_IN: '8h', SUPER_ADMIN_ID: '99999999',
    FIREBASE_PROJECT_ID: proyecto, GOOGLE_APPLICATION_CREDENTIALS: undefined,
    GOOGLE_SIGN_IN_ENABLED: 'true', FIREBASE_AUTH_EMULATOR_HOST: undefined,
  };
  for (const [clave, valor] of Object.entries(variables)) {
    const original = process.env[clave];
    t.after(() => {
      if (original === undefined) delete process.env[clave];
      else process.env[clave] = original;
    });
    if (valor === undefined) delete process.env[clave];
    else process.env[clave] = valor;
  }

  const usuarios = new Map();
  const tokens = new Map();
  const bloqueos = new Map();
  const correos = [];
  const buzon = new EventEmitter();
  t.mock.method(nodemailer, 'createTransport', () => ({
    async sendMail(mensaje) {
      correos.push(mensaje);
      const codigo = mensaje.text?.match(/es (\d{6})\./)?.[1];
      if (codigo) buzon.emit('recuperacion', codigo);
      return { messageId: 'prueba', accepted: [mensaje.to] };
    },
  }));
  const hash = await bcrypt.hash(claveLocal, 4);
  let secuencia = 0;
  let ip = 0;
  let escrituras = 0;
  let esquemaGooglePreparado = true;
  let fallarLectura = false;
  let fallarTransaccion = false;
  let antesDelBloqueo;
  let restriccionAlInsertar;
  const transaccion = [];

  function usuario(idRol = 3, datos = {}) {
    const id = String(10000000 + ++secuencia);
    const cuenta = {
      id_usuario: id, tipo_documento: 'CC', nombre: 'Persona de Prueba',
      correo: 'prueba' + id + '@example.test', telefono: '3000000000',
      contrasena: hash, id_rol: idRol, rol: roles.get(idRol), estado: true,
      rol_estado: true, token_activacion: null, token_version: 0,
      firebase_uid: null, google_subject: null, ficha: idRol === 2, vigente: true,
      fichaActiva: true, cargoActivo: true, permisoCargoActivo: true,
      ...datos,
    };
    usuarios.set(cuenta.id_usuario, cuenta);
    return cuenta;
  }

  function tokenGoogle(cuenta, opciones = {}) {
    const { uid = cuenta.firebase_uid ?? 'firebase-' + cuenta.id_usuario,
      subject = cuenta.google_subject ?? 'google-' + cuenta.id_usuario, ...datos } = opciones;
    const token = 'ejemplo.' + ++secuencia + '.firma';
    tokens.set(token, {
      iss: 'https://securetoken.google.com/' + proyecto, aud: proyecto, uid, sub: uid,
      email: cuenta.correo.toLowerCase(), email_verified: true,
      auth_time: Math.floor(Date.now() / 1000),
      firebase: { sign_in_provider: 'google.com', identities: { 'google.com': [subject] } },
      ...datos,
    });
    return token;
  }

  function vinculoExistente(cuenta) {
    cuenta.firebase_uid = 'firebase-' + cuenta.id_usuario;
    cuenta.google_subject = 'google-' + cuenta.id_usuario;
    return tokenGoogle(cuenta);
  }

  const sdk = t.mock.method(Auth.prototype, 'verifyIdToken', async (token, revocacion) => {
    assert.equal(revocacion, true);
    const datos = tokens.get(token);
    if (datos instanceof Error) throw datos;
    if (!datos) throw Object.assign(new Error('Detalle interno'), { code: 'auth/argument-error' });
    return datos;
  });

  function ejecutar(sql, args = []) {
    const consulta = sql.replace(/\s+/g, ' ').trim();
    if (['BEGIN', 'COMMIT', 'ROLLBACK'].includes(consulta)) return { rows: [] };
    const [primero, segundo, tercero, cuarto, quinto] = args;
    const cuenta = usuarios.get(primero);
    const porCorreo = correo => [...usuarios.values()].find(u => u.correo?.trim().toLowerCase() === correo.trim().toLowerCase());
    const cargoVigente = u => u.ficha && u.fichaActiva && u.vigente && u.cargoActivo;
    const fila = datos => ({ rows: datos ? [{ ...datos }] : [] });
    const filaPerfil = datos => {
      if (!datos) return fila(null);
      const ambosPresentes = datos.firebase_uid !== null && datos.google_subject !== null;
      const ambosNulos = datos.firebase_uid === null && datos.google_subject === null;
      return fila({ ...datos, google_vinculado: esquemaGooglePreparado && (ambosPresentes || ambosNulos)
        ? ambosPresentes : null });
    };
    if (consulta.includes('AS esquema_google_preparado')) {
      return fila({ esquema_google_preparado: esquemaGooglePreparado });
    }
    if (consulta.includes("AS tiene_ficha")) {
      const trabajador = usuarios.get(segundo);
      return fila({ id_rol: primero, nombre: roles.get(primero), es_empleado: primero === 2,
        tiene_ficha: trabajador.ficha, activo: trabajador.fichaActiva && trabajador.vigente });
    }
    if (consulta.includes("LOWER(TRIM(nombre)) = 'cliente'")) {
      return fila({ id_rol: 3, nombre: 'Cliente' });
    }
    if (consulta.includes('SELECT id_rol, nombre FROM tb_roles')) {
      return fila({ id_rol: primero, nombre: roles.get(primero) });
    }
    if (consulta.includes('SELECT DISTINCT r.id_rol, r.nombre')) {
      return fila(cargoVigente(cuenta) ? { id_rol: 4, nombre: 'Cocina' } : null);
    }
    if (consulta.includes('SELECT p.modulo, p.nombre AS permiso')) {
      const datos = consulta.includes('FROM tb_empleado e')
        ? (cargoVigente(cuenta) && cuenta.permisoCargoActivo ? permiso : null)
        : ({ 1: permisoAdmin, 4: permiso }[primero]);
      return fila(datos);
    }
    if (consulta.includes('COUNT(DISTINCT asignados.id_usuario)') ||
        consulta.startsWith('SELECT rp.id_rol, p.modulo') ||
        consulta.includes('FROM tb_categoria_productos c')) return fila(null);
    if (consulta.startsWith('SELECT 1 FROM tb_usuarios WHERE id_usuario')) return fila(cuenta);
    if (consulta.startsWith('SELECT 1 FROM tb_usuarios WHERE LOWER(BTRIM(correo))')) {
      const encontrada = porCorreo(primero);
      return fila(encontrada?.id_usuario === segundo ? null : encontrada);
    }
    if (consulta === "SELECT id_rol FROM tb_roles WHERE nombre = 'Cliente'") return fila({ id_rol: 3 });
    if (consulta === 'SELECT 1 FROM tb_usuarios WHERE firebase_uid = $1 OR google_subject = $2') {
      return fila([...usuarios.values()].find(u => u.firebase_uid === primero || u.google_subject === segundo));
    }
    if (consulta.startsWith('INSERT INTO tb_usuarios') && consulta.includes('google_subject')) {
      assert.doesNotMatch(consulta, /token_activacion/);
      const [id, tipoDocumento, nombre, correo, contrasena, telefono, idRol, uid, subject] = args;
      const existentes = [...usuarios.values()];
      const restriccion = restriccionAlInsertar ??
        (usuarios.has(id) ? 'tb_usuarios_pkey'
          : porCorreo(correo) ? 'ux_usuarios_correo_normalizado'
          : existentes.some(u => u.firebase_uid === uid) ? 'tb_usuarios_firebase_uid_key'
          : existentes.some(u => u.google_subject === subject) ? 'tb_usuarios_google_subject_key' : null);
      if (restriccion) {
        throw Object.assign(new Error('Detalle de la restricción'), { code: '23505', constraint: restriccion });
      }
      return fila(usuario(idRol, { id_usuario: id, tipo_documento: tipoDocumento, nombre,
        correo, contrasena, telefono, firebase_uid: uid, google_subject: subject }));
    }
    if (consulta.startsWith('INSERT INTO tb_usuarios')) {
      const [id, tipoDocumento, nombre, correo, contrasena, telefono, idRol, activacion] = args;
      return fila(usuario(idRol, { id_usuario: id, tipo_documento: tipoDocumento, nombre,
        correo, contrasena, telefono, token_activacion: activacion }));
    }
    if (consulta.startsWith('INSERT INTO tb_cliente')) return fila(null);
    if (consulta.startsWith('UPDATE tb_usuarios u SET token_activacion = NULL')) {
      const activa = [...usuarios.values()].find(u => u.token_activacion === primero);
      if (activa) activa.token_activacion = null;
      return fila(activa);
    }
    if (consulta.startsWith('SELECT id_usuario FROM tb_usuarios WHERE')) return fila(cuenta);
    if (consulta.startsWith('SELECT u.id_usuario, u.correo, u.codigo_recuperacion')) {
      const candidata = porCorreo(primero);
      const elegible = candidata?.estado && candidata.rol_estado && candidata.contrasena && !candidata.token_activacion;
      const exigeCodigo = consulta.includes('u.codigo_expira > clock_timestamp()');
      return fila(elegible && (!exigeCodigo || candidata.codigo_recuperacion)
        ? { codigo_recuperacion: null, ...candidata } : null);
    }
    if (consulta.startsWith('UPDATE tb_usuarios u SET codigo_recuperacion = $1')) {
      const candidata = usuarios.get(segundo);
      candidata.codigo_recuperacion = primero;
      return fila(candidata);
    }
    if (consulta.startsWith('UPDATE tb_usuarios u SET contrasena = $1')) {
      const candidata = usuarios.get(segundo);
      if (candidata?.codigo_recuperacion !== tercero || candidata.correo !== cuarto ||
          candidata.token_version !== quinto || !candidata.estado) return fila(null);
      Object.assign(candidata, { contrasena: primero, codigo_recuperacion: null,
        token_version: candidata.token_version + 1 });
      return fila(candidata);
    }
    if (consulta.startsWith('UPDATE tb_usuarios SET firebase_uid')) {
      escrituras += 1;
      if (consulta.includes('token_version = token_version + 1')) {
        Object.assign(cuenta, { firebase_uid: null, google_subject: null,
          token_version: cuenta.token_version + 1 });
      } else {
        for (const otra of usuarios.values()) {
          if (otra.id_usuario === tercero) continue;
          const campo = otra.firebase_uid === primero ? 'firebase_uid'
            : otra.google_subject === segundo ? 'google_subject' : null;
          if (campo) {
            throw Object.assign(new Error('Detalle de la restricción'), {
              code: '23505', constraint: 'tb_usuarios_' + campo + '_key',
            });
          }
        }
        Object.assign(usuarios.get(tercero), { firebase_uid: primero, google_subject: segundo });
      }
      return { rows: [], rowCount: 1 };
    }
    if (consulta.includes('WHERE u.firebase_uid = $1 AND u.google_subject = $2')) {
      return filaPerfil([...usuarios.values()].find(u => u.firebase_uid === primero && u.google_subject === segundo));
    }
    if (consulta.includes('WHERE LOWER(BTRIM(u.correo)) = LOWER(BTRIM($1))')) {
      return filaPerfil(porCorreo(primero));
    }
    if (consulta.includes('WHERE u.id_usuario = $1')) {
      return consulta.includes('AS google_vinculado') ? filaPerfil(cuenta) : fila(cuenta);
    }
    throw new Error('Consulta no prevista por la prueba');
  }

  const lecturas = t.mock.method(pool, 'query', async (sql, args) => {
    if (fallarLectura) throw new Error('Detalle privado de PostgreSQL');
    return ejecutar(sql, args);
  });
  t.mock.method(pool, 'connect', async () => {
    if (fallarTransaccion) throw new Error('Detalle privado de PostgreSQL');
    let desbloquear;
    return {
      async query(sql, args) {
        if (sql.includes('FOR UPDATE OF u')) {
          const [id] = args;
          const anterior = bloqueos.get(id);
          bloqueos.set(id, new Promise(resolve => { desbloquear = resolve; }));
          await anterior;
          antesDelBloqueo?.(usuarios.get(id));
        }
        transaccion.push(sql.trim().split(/\s+/)[0]);
        return ejecutar(sql, args);
      },
      release() { desbloquear?.(); },
    };
  });

  const trustProxy = app.get('trust proxy');
  app.set('trust proxy', 1);
  t.after(() => app.set('trust proxy', trustProxy));
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = 'http://127.0.0.1:' + server.address().port + '/api';

  function clienteHttp() {
    const direccion = '198.51.100.' + ++ip;
    return async (ruta, { token, body, method = 'POST' } = {}) => {
      const headers = { 'X-Forwarded-For': direccion };
      if (token) headers.Authorization = 'Bearer ' + token;
      if (body !== undefined) headers['Content-Type'] = 'application/json';
      const res = await fetch(base + ruta, { headers, method,
        body: body === undefined ? undefined : JSON.stringify(body) });
      return { status: res.status, body: res.status === 204 ? null : await res.json(),
        cache: res.headers.get('cache-control') };
    };
  }

  async function login(http, cuenta) {
    const res = await http('/auth/login', { body: { correo: cuenta.correo, contrasena: claveLocal } });
    assert.equal(res.status, 200);
    return res.body;
  }

  function vincular(http, token, firebaseIdToken, contrasena = claveLocal) {
    return http('/auth/google/vincular', { token, body: { contrasena, firebaseIdToken } });
  }

  function verificarError(resultado, status, code) {
    assert.equal(resultado.status, status);
    assert.equal(resultado.body.error.statusCode, status);
    assert.equal(resultado.body.error.code, code);
    assert.equal(typeof resultado.body.error.message, 'string');
  }

  let documento = 70000000;
  function datosRegistro(cambios = {}) {
    return {
      tipoDocumento: 'CC', numeroDocumento: String(++documento), nombre: 'cliente de google',
      telefono: '300 000 0000', contrasena: claveLocal, aceptaTerminos: true, ...cambios,
    };
  }

  // Persona que aún no tiene cuenta: solo existe su identidad en Firebase.
  function tokenNuevo(opciones = {}) {
    const id = 'nuevo' + ++secuencia;
    return tokenGoogle({ id_usuario: id, correo: id + '@example.test' }, opciones);
  }

  const registrarConGoogle = (http, token, body = datosRegistro()) =>
    http('/auth/google/registro', { token, body });

  await t.test('registro con Google crea un Cliente activado y vinculado, y luego permite entrar', async () => {
    const http = clienteHttp();
    const token = tokenNuevo();
    const { email, uid } = tokens.get(token);
    const body = datosRegistro({ tipoDocumento: 'PP' });
    const enviados = correos.length;
    transaccion.length = 0;
    const res = await registrarConGoogle(http, token, body);
    assert.equal(res.status, 201);
    assert.equal(res.cache, 'no-store');
    assert.deepEqual([transaccion[0], transaccion.at(-1)], ['BEGIN', 'COMMIT']);
    assert.equal(transaccion.filter(sentencia => sentencia === 'INSERT').length, 2);

    const cuenta = usuarios.get(body.numeroDocumento);
    assert.equal(cuenta.correo, email);
    assert.equal(cuenta.id_rol, 3);
    assert.equal(cuenta.token_activacion, null);
    assert.equal(cuenta.tipo_documento, 'Pasaporte');
    assert.equal(cuenta.telefono, '3000000000');
    assert.equal(cuenta.nombre, 'Cliente de Google');
    assert.equal(cuenta.firebase_uid, uid);
    assert.equal(cuenta.google_subject, tokens.get(token).firebase.identities['google.com'][0]);
    assert.equal(await bcrypt.compare(claveLocal, cuenta.contrasena), true);
    assert.equal(bcrypt.getRounds(cuenta.contrasena), 10);

    assert.deepEqual(Object.keys(res.body).sort(), ['token', 'usuario']);
    assert.equal(res.body.usuario.rol, 'Cliente');
    assert.equal(res.body.usuario.googleVinculado, true);
    const claims = jwt.verify(res.body.token, secretoPruebas);
    assert.deepEqual([claims.sub, claims.rol, claims.origen], [body.numeroDocumento, 'Cliente', 'google']);

    // Solo la bienvenida: sin correo de verificación.
    assert.equal(correos.length, enviados + 1);
    assert.equal(correos.at(-1).to, email);
    assert.doesNotMatch(correos.at(-1).text, /verificar=/);

    const ingreso = await http('/auth/google', { token });
    assert.equal(ingreso.status, 200);
    assert.deepEqual(ingreso.body.usuario, res.body.usuario);
    const tradicional = await http('/auth/login', { body: { correo: email, contrasena: claveLocal } });
    assert.equal(tradicional.status, 200);
  });

  await t.test('registro con Google rechaza el correo del body y valida como el registro normal', async () => {
    const http = clienteHttp();
    const antes = usuarios.size;
    const token = tokenNuevo();
    for (const cambios of [
      { correo: 'otro@example.test' }, { id_rol: 1 }, { numeroDocumento: undefined },
      { contrasena: 'debil' }, { aceptaTerminos: undefined }, { aceptaTerminos: 'true' },
    ]) {
      const res = await registrarConGoogle(http, token, datosRegistro(cambios));
      assert.equal(res.status, 400, JSON.stringify(cambios));
      assert.equal(res.body.error.statusCode, 400);
      assert.equal(typeof res.body.error.message, 'string');
    }
    const largo = tokenNuevo({ email: 'a'.repeat(60) + '@example.test' });
    assert.equal((await registrarConGoogle(http, largo)).status, 400);
    assert.equal(usuarios.size, antes);
  });

  await t.test('registro con Google responde 409 ante correo, documento o identidad en uso', async () => {
    const http = clienteHttp();
    const cuenta = usuario();
    vinculoExistente(cuenta);
    const antes = usuarios.size;
    const enviados = correos.length;
    verificarError(await registrarConGoogle(http, tokenNuevo({ email: cuenta.correo.toUpperCase() })), 409, 'CORREO_DUPLICADO');
    for (const identidad of [{ uid: cuenta.firebase_uid }, { subject: cuenta.google_subject }]) {
      verificarError(await registrarConGoogle(http, tokenNuevo(identidad)), 409, 'GOOGLE_VINCULO_EN_CONFLICTO');
    }
    verificarError(await registrarConGoogle(http, tokenNuevo(),
      datosRegistro({ numeroDocumento: cuenta.id_usuario })), 409, 'DOCUMENTO_DUPLICADO');
    assert.equal(usuarios.size, antes);
    assert.equal(correos.length, enviados);
  });

  await t.test('registro con Google convierte las carreras en 409 y no en 500', async () => {
    const http = clienteHttp();
    for (const [restriccion, code] of [
      ['ux_usuarios_correo_normalizado', 'CORREO_DUPLICADO'],
      ['tb_usuarios_correo_key', 'CORREO_DUPLICADO'],
      ['tb_usuarios_pkey', 'DOCUMENTO_DUPLICADO'],
      ['tb_usuarios_firebase_uid_key', 'GOOGLE_VINCULO_EN_CONFLICTO'],
      ['tb_usuarios_google_subject_key', 'GOOGLE_VINCULO_EN_CONFLICTO'],
    ]) {
      restriccionAlInsertar = restriccion;
      transaccion.length = 0;
      try {
        verificarError(await registrarConGoogle(http, tokenNuevo()), 409, code);
        assert.equal(transaccion.at(-1), 'ROLLBACK');
      } finally {
        restriccionAlInsertar = undefined;
      }
    }
    const token = tokenNuevo();
    const simultaneos = await Promise.all([registrarConGoogle(http, token), registrarConGoogle(http, token)]);
    assert.deepEqual(simultaneos.map(r => r.status).sort(), [201, 409]);
  });

  await t.test('registro con Google responde a un token rechazado igual que /auth/google', async () => {
    const http = clienteHttp();
    const antes = usuarios.size;
    const fallo = code => {
      const token = tokenNuevo();
      tokens.set(token, Object.assign(new Error('Detalle sensible simulado'), { code }));
      return token;
    };
    for (const [token, status, code] of [
      [tokenNuevo({ email_verified: false }), 403, 'ACCESO_GOOGLE_NO_HABILITADO'],
      [tokenNuevo({ firebase: { sign_in_provider: 'password', identities: { 'google.com': ['1'] } } }), 403, 'ACCESO_GOOGLE_NO_HABILITADO'],
      [tokenNuevo({ firebase: { tenant: 't', sign_in_provider: 'google.com', identities: { 'google.com': ['1'] } } }), 403, 'ACCESO_GOOGLE_NO_HABILITADO'],
      [fallo('auth/id-token-revoked'), 401, 'GOOGLE_TOKEN_REVOCADO'],
      [fallo('auth/id-token-expired'), 401, 'GOOGLE_TOKEN_EXPIRADO'],
      [undefined, 401, 'GOOGLE_TOKEN_INVALIDO'],
    ]) {
      const registro = await registrarConGoogle(http, token);
      verificarError(registro, status, code);
      assert.deepEqual(registro.body, (await http('/auth/google', { token })).body);
    }
    assert.equal(usuarios.size, antes);
  });

  await t.test('registro con Google falla cerrado y limita los intentos por IP', async () => {
    const http = clienteHttp();
    fallarTransaccion = true;
    try {
      verificarError(await registrarConGoogle(http, tokenNuevo()), 503, 'AUTENTICACION_NO_DISPONIBLE');
    } finally {
      fallarTransaccion = false;
    }
    for (let i = 1; i < 10; i += 1) {
      assert.equal((await registrarConGoogle(http, tokenNuevo(), {})).status, 400);
    }
    verificarError(await registrarConGoogle(http, tokenNuevo()), 429, 'DEMASIADOS_INTENTOS');
  });

  await t.test('deshabilitado por defecto sin llamar Firebase o PostgreSQL y conserva login y perfil', async () => {
    const http = clienteHttp();
    const cuenta = usuario();
    delete process.env.GOOGLE_SIGN_IN_ENABLED;
    try {
      const dbAntes = lecturas.mock.callCount();
      const sdkAntes = sdk.mock.callCount();
      for (const ruta of ['/auth/google', '/auth/google/registro', '/auth/google/vincular', '/auth/google/desvincular']) {
        verificarError(await http(ruta), 503, 'GOOGLE_SIGN_IN_DESHABILITADO');
      }
      assert.equal(lecturas.mock.callCount(), dbAntes);
      assert.equal(sdk.mock.callCount(), sdkAntes);
      const sesion = await login(http, cuenta);
      const perfil = await http('/auth/me', { method: 'GET', token: sesion.token });
      assert.equal(perfil.status, 200);
      assert.equal(sesion.usuario.googleVinculado, false);
      assert.deepEqual(perfil.body, sesion.usuario);
      vinculoExistente(cuenta);
      assert.equal((await login(http, cuenta)).usuario.googleVinculado, true);
      assert.equal((await http('/auth/me', { method: 'GET', token: sesion.token })).body.googleVinculado, true);
    } finally {
      process.env.GOOGLE_SIGN_IN_ENABLED = 'true';
    }
  });

  await t.test('sin migración omite el estado y responde 503 controlado para Google habilitado', async () => {
    const http = clienteHttp();
    const cuenta = usuario();
    esquemaGooglePreparado = false;
    delete process.env.GOOGLE_SIGN_IN_ENABLED;
    try {
      const { token, usuario: perfilLogin } = await login(http, cuenta);
      const perfil = await http('/auth/me', { method: 'GET', token });
      assert.equal(perfil.status, 200);
      assert.equal(Object.hasOwn(perfilLogin, 'googleVinculado'), false);
      assert.deepEqual(perfil.body, perfilLogin);

      process.env.GOOGLE_SIGN_IN_ENABLED = 'true';
      const firebase = tokenGoogle(cuenta);
      const verificaciones = sdk.mock.callCount();
      verificarError(await http('/auth/google', { token: firebase }), 503, 'AUTENTICACION_NO_DISPONIBLE');
      verificarError(await vincular(http, token, firebase), 503, 'AUTENTICACION_NO_DISPONIBLE');
      verificarError(await http('/auth/google/desvincular', {
        token, body: { contrasena: claveLocal },
      }), 503, 'AUTENTICACION_NO_DISPONIBLE');
      assert.equal(sdk.mock.callCount(), verificaciones);
      assert.equal((await http('/auth/me', { method: 'GET', token })).status, 200);
    } finally {
      process.env.GOOGLE_SIGN_IN_ENABLED = 'true';
      esquemaGooglePreparado = true;
    }
  });

  for (const [idRol, superAdmin] of [[1, false], [1, true], [2, false], [3, false]]) {
    const etiqueta = superAdmin ? 'super administrador' : roles.get(idRol);
    await t.test('completa el ciclo de Google como ' + etiqueta + ' con permisos locales', async () => {
      const http = clienteHttp();
      const cuenta = usuario(idRol, superAdmin ? { id_usuario: '99999999' } : {});
      const firebase = tokenGoogle(cuenta, { rol: 'Administrador', esSuperAdmin: true });
      const tradicional = await login(http, cuenta);
      assert.equal(tradicional.usuario.googleVinculado, false);
      assert.equal(jwt.verify(tradicional.token, secretoPruebas).origen, 'contrasena');
      const vinculo = await vincular(http, tradicional.token, firebase);
      assert.deepEqual(vinculo, { status: 204, body: null, cache: 'no-store' });
      assert.equal(cuenta.firebase_uid, tokens.get(firebase).uid);
      assert.equal(cuenta.google_subject, tokens.get(firebase).firebase.identities['google.com'][0]);
      const perfilTrasVincular = await http('/auth/me', { method: 'GET', token: tradicional.token });
      assert.equal(perfilTrasVincular.status, 200);
      assert.equal(perfilTrasVincular.body.googleVinculado, true);
      // El vínculo persiste, pero no habilita un correo verificado que discrepa del registrado.
      cuenta.correo = 'nuevo' + cuenta.id_usuario + '@example.test';
      verificarError(await http('/auth/google', { token: firebase }), 403, 'ACCESO_GOOGLE_NO_HABILITADO');
      const google = await http('/auth/google', { token: tokenGoogle(cuenta) });
      assert.equal(google.status, 200);
      assert.equal(google.cache, 'no-store');
      assert.deepEqual(google.body.usuario, { ...tradicional.usuario, correo: cuenta.correo, googleVinculado: true });
      for (const perfil of [tradicional.usuario, perfilTrasVincular.body, google.body.usuario]) {
        for (const campo of ['firebase_uid', 'google_subject', 'contrasena', 'firebaseIdToken', 'google_vinculado']) {
          assert.equal(Object.hasOwn(perfil, campo), false);
        }
      }
      const claims = jwt.verify(google.body.token, secretoPruebas);
      assert.equal(claims.origen, 'google');
      assert.equal(claims.sub, cuenta.id_usuario);
      assert.equal(claims.rol, roles.get(idRol));
      assert.equal(google.body.usuario.esSuperAdmin, superAdmin);
      if (idRol === 2) assert.deepEqual(google.body.usuario.roles.map(rol => rol.nombre), ['Empleado', 'Cocina']);
      assert.equal((await http('/roles', { method: 'GET', token: google.body.token })).status, idRol === 1 ? 200 : 403);
      const perfil = await http('/auth/me', { method: 'GET', token: google.body.token });
      assert.deepEqual(perfil.body, google.body.usuario);
      verificarError(await vincular(http, google.body.token, firebase), 403, 'SESION_TRADICIONAL_REQUERIDA');
      const desvincular = contrasena => http('/auth/google/desvincular', { token: google.body.token, body: { contrasena } });
      verificarError(await desvincular('incorrecta'), 403, 'CONFIRMACION_LOCAL_RECHAZADA');
      assert.equal((await desvincular(claveLocal)).status, 204);
      assert.deepEqual([cuenta.firebase_uid, cuenta.google_subject, cuenta.token_version], [null, null, 1]);
      verificarError(await http('/auth/google', { token: tokenGoogle(cuenta) }), 403, 'GOOGLE_CUENTA_SIN_VINCULAR');
      for (const token of [tradicional.token, google.body.token]) {
        verificarError(await http('/auth/me', { method: 'GET', token }), 401, 'SESION_INVALIDADA');
      }
      // El token viejo trae el correo anterior, que ya no tiene cuenta.
      verificarError(await http('/auth/google', { token: firebase }), 403, 'GOOGLE_CUENTA_NO_REGISTRADA');
      const nueva = await login(http, cuenta);
      assert.equal(jwt.verify(nueva.token, secretoPruebas).tv, 1);
      assert.deepEqual(nueva.usuario, { ...tradicional.usuario, correo: cuenta.correo });
    });
  }

  await t.test('distingue correo inexistente y cuenta sin vincular; UID o subject incorrectos no', async () => {
    const http = clienteHttp();
    const cuenta = usuario();
    verificarError(await http('/auth/google', { token: tokenNuevo() }), 403, 'GOOGLE_CUENTA_NO_REGISTRADA');
    verificarError(await http('/auth/google', { token: tokenGoogle(cuenta) }), 403, 'GOOGLE_CUENTA_SIN_VINCULAR');
    vinculoExistente(cuenta);
    for (const opcion of [{ uid: 'uid-distinto' }, { subject: 'subject-distinto' }]) {
      verificarError(await http('/auth/google', { token: tokenGoogle(cuenta, opcion) }), 403, 'ACCESO_GOOGLE_NO_HABILITADO');
    }
  });

  await t.test('el correo se compara sin distinguir mayúsculas, al ingresar y al registrarse', async () => {
    const http = clienteHttp();
    const cuenta = usuario(3, { correo: 'Persona.Mayusculas@Example.TEST' });
    const antes = usuarios.size;
    verificarError(await http('/auth/google', { token: tokenGoogle(cuenta) }), 403, 'GOOGLE_CUENTA_SIN_VINCULAR');
    for (const email of ['persona.mayusculas@example.test', 'PERSONA.MAYUSCULAS@EXAMPLE.TEST']) {
      verificarError(await registrarConGoogle(http, tokenNuevo({ email })), 409, 'CORREO_DUPLICADO');
    }
    assert.equal(usuarios.size, antes);
    const vinculada = await http('/auth/google', { token: vinculoExistente(cuenta) });
    assert.equal(vinculada.status, 200);
  });

  await t.test('pendiente de activación tiene código propio; inactivo, rol inactivo o identidad ajena no', async () => {
    const http = clienteHttp();
    const pendiente = usuario(3, { token_activacion: 'pendiente' });
    verificarError(await http('/auth/google', { token: tokenGoogle(pendiente) }), 403, 'CUENTA_PENDIENTE_ACTIVACION');
    for (const datos of [{ estado: false }, { rol_estado: false }]) {
      for (const extra of [{}, { token_activacion: 'pendiente' }]) {
        const cuenta = usuario(3, { ...datos, ...extra });
        verificarError(await http('/auth/google', { token: tokenGoogle(cuenta) }), 403, 'ACCESO_GOOGLE_NO_HABILITADO');
      }
    }
    // Una identidad ya vinculada a otra cuenta no puede registrarse ni vincularse.
    const duena = usuario();
    vinculoExistente(duena);
    const identidad = { uid: duena.firebase_uid, subject: duena.google_subject };
    for (const token of [tokenNuevo(identidad), tokenGoogle(usuario(), identidad)]) {
      verificarError(await http('/auth/google', { token }), 403, 'ACCESO_GOOGLE_NO_HABILITADO');
    }
  });

  await t.test('un token que no pasa la verificación responde igual exista o no la cuenta, sin buscarla', async () => {
    const http = clienteHttp();
    const cuenta = usuario();
    const fallo = (token, code) => {
      tokens.set(token, Object.assign(new Error('Detalle sensible simulado'), { code }));
      return token;
    };
    for (const crear of [
      datos => tokenGoogle(datos, { email_verified: false }),
      datos => tokenGoogle(datos, { firebase: { sign_in_provider: 'password', identities: { 'google.com': ['1'] } } }),
      datos => tokenGoogle(datos, { aud: 'otro' }),
      datos => fallo(tokenGoogle(datos), 'auth/id-token-revoked'),
      datos => fallo(tokenGoogle(datos), 'auth/argument-error'),
    ]) {
      const consultas = lecturas.mock.callCount();
      const existente = await http('/auth/google', { token: crear(cuenta) });
      const inexistente = await http('/auth/google', { token: crear({ id_usuario: 'nadie', correo: 'nadie@example.test' }) });
      assert.deepEqual(existente, inexistente);
      assert.ok([401, 403].includes(existente.status));
      assert.ok(['GOOGLE_TOKEN_INVALIDO', 'GOOGLE_TOKEN_REVOCADO', 'ACCESO_GOOGLE_NO_HABILITADO'].includes(existente.body.error.code));
      // Solo la comprobación del esquema de cada solicitud.
      assert.equal(lecturas.mock.callCount(), consultas + 2);
    }
  });

  await t.test('verifica contraseña, correo, autenticación reciente y campos de vinculación', async () => {
    const http = clienteHttp();
    const cuenta = usuario();
    const { token } = await login(http, cuenta);
    const firebase = tokenGoogle(cuenta);
    verificarError(await vincular(http, token, firebase, 'incorrecta'), 403, 'CONFIRMACION_LOCAL_RECHAZADA');
    verificarError(await vincular(http, token, tokenGoogle(cuenta, { email: 'otro@example.test' })), 403, 'ACCESO_GOOGLE_NO_HABILITADO');
    verificarError(await vincular(http, token, tokenGoogle(cuenta, { auth_time: 1 })), 403, 'GOOGLE_AUTENTICACION_REQUERIDA');
    verificarError(await http('/auth/google/vincular', {
      token, body: { contrasena: claveLocal, firebaseIdToken: firebase, id_rol: 1 },
    }), 400, 'CONFIRMACION_GOOGLE_INVALIDA');
    assert.equal(cuenta.firebase_uid, null);
  });

  await t.test('duplicados idempotentes y conflictos concurrentes por UID o subject', async () => {
    const http = clienteHttp();
    const cuenta = usuario();
    const { token } = await login(http, cuenta);
    const firebase = tokenGoogle(cuenta);
    const antes = escrituras;
    const repetidas = await Promise.all([vincular(http, token, firebase), vincular(http, token, firebase)]);
    assert.deepEqual(repetidas.map(r => r.status), [204, 204]);
    assert.equal(escrituras - antes, 1);
    verificarError(await vincular(http, token, tokenGoogle(cuenta, { uid: 'otro', subject: 'otro' })), 409, 'GOOGLE_VINCULO_EN_CONFLICTO');

    for (const campo of ['uid', 'subject']) {
      const uno = usuario();
      const dos = usuario();
      const [a, b] = await Promise.all([login(http, uno), login(http, dos)]);
      const identidad = { [campo]: 'compartida-' + campo };
      const respuestas = await Promise.all([
        vincular(http, a.token, tokenGoogle(uno, identidad)),
        vincular(http, b.token, tokenGoogle(dos, identidad)),
      ]);
      assert.deepEqual(respuestas.map(r => r.status).sort(), [204, 409]);
      verificarError(respuestas.find(r => r.status === 409), 409, 'GOOGLE_VINCULO_EN_CONFLICTO');
      assert.equal([uno, dos].filter(u => u.firebase_uid !== null && u.google_subject !== null).length, 1);
    }
  });

  await t.test('el bloqueo revalida versión y elegibilidad antes de escribir', async () => {
    const http = clienteHttp();
    const cuenta = usuario();
    const { token } = await login(http, cuenta);
    antesDelBloqueo = fila => { fila.token_version += 1; };
    try {
      verificarError(await vincular(http, token, tokenGoogle(cuenta)), 403, 'CONFIRMACION_LOCAL_RECHAZADA');
      assert.equal(cuenta.firebase_uid, null);
    } finally {
      antesDelBloqueo = undefined;
    }
  });

  await t.test('usuario inactivo, rol deshabilitado y activación pendiente; empleado vencido entra como Cliente', async () => {
    const http = clienteHttp();
    for (const [datos, code] of [
      [{ estado: false }, 'ACCESO_GOOGLE_NO_HABILITADO'],
      [{ rol_estado: false }, 'ACCESO_GOOGLE_NO_HABILITADO'],
      [{ token_activacion: 'pendiente' }, 'CUENTA_PENDIENTE_ACTIVACION'],
      [{ contrasena: null }, 'ACCESO_GOOGLE_NO_HABILITADO'],
    ]) {
      const cuenta = usuario(3, datos);
      verificarError(await http('/auth/google', { token: vinculoExistente(cuenta) }), 403, code);
    }
    const empleado = usuario(2, { vigente: false });
    const resultado = await http('/auth/google', { token: vinculoExistente(empleado) });
    assert.equal(resultado.status, 200);
    assert.equal(resultado.body.usuario.rol, 'Cliente');
    assert.deepEqual(resultado.body.usuario.roles.map(rol => rol.nombre), ['Cliente']);
    assert.deepEqual(resultado.body.usuario.permisos, []);
  });

  await t.test('las sesiones de personal reflejan permisos, cargos y estado vigentes', async () => {
    const http = clienteHttp();
    const empleado = usuario(2);
    const firebase = vinculoExistente(empleado);
    const google = await http('/auth/google', { token: firebase });
    assert.equal(google.status, 200);
    const token = google.body.token;
    const get = ruta => http(ruta, { token, method: 'GET' });
    assert.deepEqual(google.body.usuario.permisos, [
      { modulo: permiso.modulo, nombre: permiso.permiso, privilegios: ['Ver'] },
    ]);
    assert.equal((await get('/categorias-productos/gestion')).status, 200);
    assert.equal((await get('/roles')).status, 403);
    assert.equal((await http('/roles/1', { method: 'PUT', token, body: { estado: true } })).status, 403);

    empleado.permisoCargoActivo = false;
    assert.deepEqual((await get('/auth/me')).body.permisos, []);
    assert.equal((await get('/categorias-productos/gestion')).status, 403);
    assert.equal((await http('/auth/google', { token: firebase })).status, 200);

    empleado.permisoCargoActivo = true;
    empleado.cargoActivo = false;
    assert.deepEqual((await get('/auth/me')).body.roles.map(rol => rol.nombre), ['Empleado']);
    assert.equal((await get('/categorias-productos/gestion')).status, 403);

    empleado.cargoActivo = true;
    for (const campo of ['vigente', 'fichaActiva']) {
      empleado[campo] = false;
      const perfil = await get('/auth/me');
      assert.equal(perfil.body.rol, 'Cliente');
      assert.deepEqual(perfil.body.permisos, []);
      assert.equal((await get('/categorias-productos/gestion')).status, 403);
      const nuevoLogin = await http('/auth/google', { token: firebase });
      assert.equal(nuevoLogin.body.usuario.rol, 'Cliente');
      assert.equal(empleado.id_rol, 2);
      empleado[campo] = true;
    }

    for (const campo of ['estado', 'rol_estado']) {
      empleado[campo] = false;
      verificarError(await get('/auth/me'), 401, 'SESION_INVALIDADA');
      verificarError(await http('/auth/google', { token: firebase }), 403, 'ACCESO_GOOGLE_NO_HABILITADO');
      empleado[campo] = true;
    }
  });

  await t.test('JWT vencido y campos de otra cuenta se rechazan en las rutas de vínculo', async () => {
    const http = clienteHttp();
    const cuenta = usuario(1);
    const otra = usuario(2);
    const firebase = tokenGoogle(otra);
    const { token } = await login(http, cuenta);
    const expirado = jwt.sign({ sub: cuenta.id_usuario, tv: 0 }, secretoPruebas, { expiresIn: -1 });
    verificarError(await vincular(http, expirado, firebase), 401, 'TOKEN_EXPIRADO');
    verificarError(await vincular(http, token, firebase), 403, 'ACCESO_GOOGLE_NO_HABILITADO');
    verificarError(await http('/auth/google/vincular', {
      token, body: { contrasena: claveLocal, firebaseIdToken: firebase, idUsuario: otra.id_usuario },
    }), 400, 'CONFIRMACION_GOOGLE_INVALIDA');
    verificarError(await http('/auth/google/desvincular', {
      token, body: { contrasena: claveLocal, idUsuario: otra.id_usuario },
    }), 400, 'CONFIRMACION_GOOGLE_INVALIDA');
    assert.equal(otra.firebase_uid, null);
    assert.equal(otra.token_version, 0);
  });

  await t.test('registro y recuperación conservan el contrato HTTP con Google deshabilitado', async () => {
    const http = clienteHttp();
    const datos = {
      tipoDocumento: 'CC', numeroDocumento: '60003401', nombre: 'Cliente Registro',
      correo: 'registro@example.test', telefono: '3000000000', contrasena: claveLocal,
    };
    const claveNueva = 'NuevaClaveDePrueba2';
    process.env.GOOGLE_SIGN_IN_ENABLED = 'false';
    try {
      assert.equal((await http('/auth/register', { body: { ...datos, id_rol: 1 } })).status, 400);
      const registrada = await http('/auth/register', { body: datos });
      assert.equal(registrada.status, 201);
      assert.equal(registrada.body.usuario.rol, 'Cliente');
      assert.equal(registrada.body.pendienteVerificacion, true);
      assert.equal(registrada.body.correoEnviado, true);
      const enlace = correos.at(-1).text.match(/verificar=([a-f0-9]{64})/);
      assert.ok(enlace);
      const acceso = () => http('/auth/login', { body: { correo: datos.correo, contrasena: claveLocal } });
      assert.equal((await acceso()).status, 403);
      assert.equal((await http('/auth/verificacion', { body: { token: enlace[1] } })).status, 200);
      const tradicional = await acceso();
      assert.equal(tradicional.status, 200);

      const recibido = once(buzon, 'recuperacion', { signal: AbortSignal.timeout(3000) });
      const solicitud = await http('/auth/recuperar/solicitar', { body: { correo: datos.correo } });
      assert.equal(solicitud.status, 200);
      const [codigo] = await recibido;
      const confirmacion = { correo: datos.correo, codigo };
      assert.equal((await http('/auth/recuperar/verificar', { body: confirmacion })).status, 200);
      assert.equal((await http('/auth/recuperar/restablecer', {
        body: { ...confirmacion, contrasena: claveNueva },
      })).status, 200);
      verificarError(await http('/auth/me', { method: 'GET', token: tradicional.body.token }), 401, 'SESION_INVALIDADA');
      assert.equal((await acceso()).status, 401);
      const nueva = await http('/auth/login', { body: { correo: datos.correo, contrasena: claveNueva } });
      assert.equal(nueva.status, 200);
      assert.equal(nueva.body.usuario.rol, 'Cliente');
    } finally {
      process.env.GOOGLE_SIGN_IN_ENABLED = 'true';
    }
  });

  await t.test('valida tokens, emisor, correo verificado y proveedor', async () => {
    const http = clienteHttp();
    const cuenta = usuario();
    for (const [code, respuesta] of [
      ['auth/argument-error', 'GOOGLE_TOKEN_INVALIDO'],
      ['auth/id-token-expired', 'GOOGLE_TOKEN_EXPIRADO'],
      ['auth/id-token-revoked', 'GOOGLE_TOKEN_REVOCADO'],
      ['auth/user-disabled', 'GOOGLE_TOKEN_REVOCADO'],
    ]) {
      const token = tokenGoogle(cuenta);
      tokens.set(token, Object.assign(new Error('Detalle sensible simulado'), { code }));
      const res = await http('/auth/google', { token });
      verificarError(res, 401, respuesta);
      assert.doesNotMatch(res.body.error.message, /Detalle sensible/);
    }
    verificarError(await http('/auth/google', { token: 'no-es-jwt' }), 401, 'GOOGLE_TOKEN_INVALIDO');
    for (const datos of [{ aud: 'otro' }, { iss: 'https://securetoken.google.com/otro' }, { sub: 'otro' }]) {
      verificarError(await http('/auth/google', { token: tokenGoogle(cuenta, datos) }), 401, 'GOOGLE_TOKEN_INVALIDO');
    }
    for (const datos of [
      { email_verified: false },
      { firebase: { sign_in_provider: 'password', identities: { 'google.com': ['1234'] } } },
      { firebase: { sign_in_provider: 'google.com', identities: {} } },
    ]) {
      verificarError(await http('/auth/google', { token: tokenGoogle(cuenta, datos) }), 403, 'ACCESO_GOOGLE_NO_HABILITADO');
    }
  });

  await t.test('Firebase y PostgreSQL fallan de forma cerrada sin exponer detalles', async () => {
    const http = clienteHttp();
    const cuenta = usuario();
    const tradicional = await login(http, cuenta);
    const firebase = vinculoExistente(cuenta);
    const token = tokenGoogle(cuenta);
    tokens.set(token, new Error('Detalle privado de Firebase'));
    verificarError(await http('/auth/google', { token }), 503, 'FIREBASE_NO_DISPONIBLE');
    tokens.set(token, Object.assign(new Error('Error fetching public keys for Google certs: fallo simulado'), {
      code: 'auth/argument-error',
    }));
    verificarError(await http('/auth/google', { token }), 503, 'FIREBASE_NO_DISPONIBLE');
    const intentosPrevios = sdk.mock.callCount();
    process.env.FIREBASE_PROJECT_ID = 'proyecto-incorrecto';
    try {
      verificarError(await http('/auth/google', { token: firebase }), 503, 'FIREBASE_NO_DISPONIBLE');
    } finally {
      process.env.FIREBASE_PROJECT_ID = proyecto;
    }
    process.env.FIREBASE_AUTH_EMULATOR_HOST = '127.0.0.1:9099';
    try {
      verificarError(await http('/auth/google', { token: firebase }), 503, 'FIREBASE_NO_DISPONIBLE');
    } finally {
      delete process.env.FIREBASE_AUTH_EMULATOR_HOST;
    }
    assert.equal(sdk.mock.callCount(), intentosPrevios);

    fallarLectura = true;
    try {
      verificarError(await http('/auth/google', { token: firebase }), 503, 'AUTENTICACION_NO_DISPONIBLE');
      verificarError(await vincular(http, tradicional.token, firebase), 503, 'AUTENTICACION_NO_DISPONIBLE');
    } finally {
      fallarLectura = false;
    }
    fallarTransaccion = true;
    try {
      verificarError(await vincular(http, tradicional.token, firebase), 503, 'AUTENTICACION_NO_DISPONIBLE');
    } finally {
      fallarTransaccion = false;
    }
  });

  await t.test('limita solicitudes por IP e intentos de contraseña por cuenta, aun con otra IP', async () => {
    const http = clienteHttp();
    for (let i = 0; i < 30; i += 1) {
      verificarError(await http('/auth/google', { token: 'incorrecto' }), 401, 'GOOGLE_TOKEN_INVALIDO');
    }
    verificarError(await http('/auth/google'), 429, 'DEMASIADOS_INTENTOS');

    const primeraIp = clienteHttp();
    const segundaIp = clienteHttp();
    const cuenta = usuario();
    const { token } = await login(primeraIp, cuenta);
    const firebase = tokenGoogle(cuenta);
    for (let i = 0; i < 8; i += 1) {
      verificarError(await vincular(primeraIp, token, firebase, 'incorrecta'), 403, 'CONFIRMACION_LOCAL_RECHAZADA');
    }
    verificarError(await vincular(segundaIp, token, firebase), 429, 'DEMASIADOS_INTENTOS');
  });
});
