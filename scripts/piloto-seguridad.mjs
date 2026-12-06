import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Writable } from 'node:stream';
import { setTimeout as esperar } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import bcrypt from 'bcryptjs';
import pg from 'pg';

const entrada = fileURLToPath(import.meta.url);
const raiz = path.join(realpathSync(tmpdir()), 'sivpro-seguridad-3841');
const carpetaPg = path.join(raiz, 'pgdata');
const archivoEstado = path.join(raiz, 'estado.json');
const herramientas = 'C:/Program Files/PostgreSQL/18/bin';
const host = '127.0.0.1';
const puertoPg = 55450;
const puertoApi = 3002;
const origenApi = 'http://' + host + ':' + puertoApi + '/api';
const base = 'sivpro_seguridad_3841';
const respaldo = base + '_base';
const adminPg = 'sivpro_seguridad_admin';
const usuarioPg = 'sivpro_seguridad_api';
const marca = 'seguridad-3841';
const cuentas = {
  admin: ['99008401', 'admin-3841@example.test', 'Administración de prueba', 'Administrador'],
  empleado: ['99008402', 'empleado-3841@example.test', 'Personal de prueba', 'Empleado'],
  'cliente-a': ['99008403', 'cliente-a-3841@example.test', 'Cliente de Prueba A', 'Cliente'],
  'cliente-b': ['99008404', 'cliente-b-3841@example.test', 'Cliente de Prueba B', 'Cliente'],
};
const identificadores = Object.values(cuentas).map(([id]) => id);
const claveAleatoria = () => randomBytes(24).toString('base64url');
const entornoPg = clave => ({
  ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^PG/i.test(k))),
  PGPASSWORD: clave, PGCONNECT_TIMEOUT: '3', PGSSLMODE: 'disable', PGCLIENTENCODING: 'UTF8',
});

function ejecutar(exe, args, opciones = {}) {
  const resultado = spawnSync(exe, args, { windowsHide: true, encoding: 'utf8', timeout: 45_000, ...opciones });
  if (resultado.error || resultado.status !== 0) {
    throw new Error('Falló ' + path.basename(exe) + ' (' + (resultado.error?.code || resultado.status) + ').');
  }
  return resultado.stdout.trim();
}

function checkRaiz() {
  assert.equal(realpathSync(raiz).toLowerCase(), raiz.toLowerCase(), 'La carpeta local fue redirigida.');
}

function leerEstado() {
  checkRaiz();
  const estado = JSON.parse(readFileSync(archivoEstado, 'utf8'));
  assert.equal(estado.marca, marca);
  for (const clave of [estado.admin, estado.api, ...Object.values(estado.claves)]) {
    assert.match(clave, /^[\w-]{32}$/);
  }
  return estado;
}

function guardarEstado(estado) {
  writeFileSync(archivoEstado, JSON.stringify(estado), { mode: 0o600 });
}

function procesoAislado(exe, argumentos, nombre) {
  const comando = [
    "$ErrorActionPreference='Stop'",
    '$proceso=Start-Process -FilePath $env:SIVPRO_EXECUTABLE -ArgumentList $env:SIVPRO_ARGUMENTOS',
    '-WorkingDirectory $env:SIVPRO_RAIZ -WindowStyle Hidden -PassThru',
    '-RedirectStandardOutput $env:SIVPRO_STDOUT -RedirectStandardError $env:SIVPRO_STDERR',
  ];
  const powershell = comando[0] + '\n' + comando.slice(1).join(' ') + '\n$proceso.Id';
  const registro = path.join(raiz, nombre + '.lanzamiento.log');
  const descriptor = openSync(registro, 'w');
  try {
    const lanzamiento = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', powershell], {
      windowsHide: true, timeout: 15_000,
      stdio: ['ignore', descriptor, descriptor],
      env: {
        ...entornoPg(''), SIVPRO_EXECUTABLE: exe,
        SIVPRO_ARGUMENTOS: argumentos.map(valor => '"' + valor + '"').join(' '),
        SIVPRO_RAIZ: raiz, SIVPRO_STDOUT: path.join(raiz, nombre + '.log'),
        SIVPRO_STDERR: path.join(raiz, nombre + '.error.log'),
      },
    });
    if (lanzamiento.error || lanzamiento.status !== 0) throw new Error('No se pudo lanzar ' + nombre + '.');
    const pid = Number(readFileSync(registro, 'utf8').trim());
    assert.ok(Number.isSafeInteger(pid) && pid > 0, 'PID de lanzamiento inválido.');
    return pid;
  } finally {
    closeSync(descriptor);
  }
}

async function hasta(comprobar, error) {
  const limite = Date.now() + 15_000;
  do {
    if (await comprobar()) return;
    await esperar(250);
  } while (Date.now() < limite);
  throw new Error(error);
}

async function puertoLibre(puerto) {
  const prueba = createServer();
  prueba.listen(puerto, host);
  await once(prueba, 'listening');
  await new Promise((resolver, rechazar) => prueba.close(error => error ? rechazar(error) : resolver()));
}

function ejecutarPg(estado, nombre, argumentos) {
  return ejecutar(path.join(herramientas, nombre + '.exe'), argumentos, {
    env: entornoPg(estado.admin),
  });
}

const conexion = (database, user, password) => ({
  host, port: puertoPg, database, user, password, ssl: false,
  connectionTimeoutMillis: 2500, statement_timeout: 8000,
});

async function conBase(estado, accion, database = base) {
  checkRaiz();
  const cliente = new pg.Client(conexion(database, adminPg, estado.admin));
  await cliente.connect();
  try {
    const { rows: [info] } = await cliente.query(
      "SELECT current_database() AS base, host(inet_server_addr()) AS host, inet_server_port() AS puerto, current_setting('data_directory') AS carpeta"
    );
    assert.equal(info.base, database);
    assert.equal(info.host, host);
    assert.equal(info.puerto, puertoPg);
    assert.equal(realpathSync(info.carpeta).toLowerCase(), carpetaPg.toLowerCase());
    return await accion(cliente);
  } finally {
    await cliente.end();
  }
}

function exportarEsquema() {
  // La credencial del clúster fuente se usa exclusivamente para exportar DDL en modo de lectura.
  const comando = [
    "$ErrorActionPreference='Stop'",
    "$p=Join-Path $env:LOCALAPPDATA 'SIVPRO/google-android-fase371'",
    "$escucha=Get-NetTCPConnection -State Listen -LocalAddress 127.0.0.1 -LocalPort 55439",
    "if ($escucha.OwningProcess -ne [int](Get-Content -LiteralPath (Join-Path $p 'pgdata/postmaster.pid') -TotalCount 1)) { throw 'Clúster fuente inesperado' }",
    "$seguro=Import-Clixml -LiteralPath (Join-Path $p 'postgres.dpapi.xml')",
    '$ptr=[Runtime.InteropServices.Marshal]::SecureStringToBSTR($seguro)',
    'try {',
    '$env:PGPASSWORD=[Runtime.InteropServices.Marshal]::PtrToStringBSTR($ptr)',
    "$env:PGOPTIONS='-c default_transaction_read_only=on -c statement_timeout=15000'",
    "& (Join-Path $env:SIVPRO_PG_BIN 'pg_dump.exe') -h 127.0.0.1 -p 55439 -U sivpro_android_local -d sivpro_google_android_378 -w --schema-only --schema=public --no-owner --no-privileges --no-comments --no-security-labels --lock-wait-timeout=5000 --file=$env:SIVPRO_DDL",
    'exit $LASTEXITCODE',
    '} finally { Remove-Item Env:PGPASSWORD -ErrorAction SilentlyContinue; [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($ptr) }',
  ].join('\n');
  const salida = path.join(raiz, 'esquema.sql');
  ejecutar('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', comando], {
    env: { ...entornoPg(''), SIVPRO_PG_BIN: herramientas, SIVPRO_DDL: salida },
  });
  return salida;
}

async function sembrar(cliente, estado) {
  await cliente.query("CREATE ROLE " + usuarioPg + " LOGIN PASSWORD '" + estado.api + "'");
  await cliente.query(
    'GRANT USAGE ON SCHEMA public TO ' + usuarioPg +
    '; GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO ' + usuarioPg +
    '; GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO ' + usuarioPg
  );
  await cliente.query(
    "INSERT INTO tb_roles(nombre) VALUES ('Administrador'),('Empleado'),('Cliente'),('Operario Prueba');" +
    "INSERT INTO tb_privilegio(nombre) VALUES ('Ver'),('Crear'),('Editar'),('Eliminar');" +
    "INSERT INTO tb_permisos(modulo,nombre) VALUES ('Dashboard','Dashboard'),('Ventas','Ventas')," +
    "('Ventas','Clientes'),('Producción','Empleados'),('Producción','Productos'),('Configuración','Roles'),('Configuración','Usuarios');" +
    "INSERT INTO tb_roles_permiso(id_rol,id_permiso,id_privilegio)" +
    " SELECT r.id_rol,p.id_permiso,v.id_privilegio FROM tb_roles r CROSS JOIN tb_permisos p CROSS JOIN tb_privilegio v" +
    " WHERE r.nombre='Administrador' OR (r.nombre='Operario Prueba' AND v.nombre='Ver' AND p.modulo IN ('Ventas','Dashboard'));"
  );
  for (const [alias, [id, correo, nombre, rol]] of Object.entries(cuentas)) {
    await cliente.query(
      "INSERT INTO tb_usuarios(id_usuario,tipo_documento,nombre,correo,contrasena,telefono,id_rol)" +
      " SELECT $1,'CC',$2,$3,$4,'3000000000',id_rol FROM tb_roles WHERE nombre=$5",
      [id, nombre, correo, await bcrypt.hash(estado.claves[alias], 10), rol]
    );
  }
  await cliente.query(
    'INSERT INTO tb_empleado(id_usuario) VALUES ($1)', [cuentas.empleado[0]]
  );
  await cliente.query(
    "INSERT INTO tb_contratacion_empleado(id_empleado,fecha_inicio) SELECT id_empleado,'2000-01-01' FROM tb_empleado;" +
    "INSERT INTO tb_empleado_roles(id_contrato,id_rol) SELECT ce.id_contrato,r.id_rol FROM tb_contratacion_empleado ce" +
    " CROSS JOIN tb_roles r WHERE r.nombre IN ('Operario Prueba','Cliente');" +
    "INSERT INTO tb_cliente(id_usuario) SELECT u.id_usuario FROM tb_usuarios u JOIN tb_roles r USING (id_rol)" +
    " WHERE r.nombre IN ('Cliente','Empleado');" +
    "INSERT INTO tb_categoria_productos(nombre,descripcion) VALUES ('Bebidas','Producto de ensayo');" +
    "INSERT INTO tb_productos(id_categoria,nombre,tipo,precio_venta,stock,unidad_venta)" +
    " SELECT id_categoria,'Agua de ensayo','Reventa',9000,100,'und' FROM tb_categoria_productos;" +
    "INSERT INTO tb_venta(id_cliente,fecha,hora_recogida,monto,estado,fecha_estado)" +
    " SELECT c.id_cliente, now() AT TIME ZONE 'America/Bogota', '20:00',9000,'En espera',now() AT TIME ZONE 'America/Bogota'" +
    " FROM tb_cliente c JOIN tb_usuarios u USING (id_usuario) JOIN tb_roles r USING(id_rol) WHERE r.nombre='Cliente';" +
    "INSERT INTO tb_detalle_venta(id_venta,id_producto,cantidad,precio_unitario,sub_total)" +
    ' SELECT v.id_venta,p.id_producto,1,9000,9000 FROM tb_venta v CROSS JOIN tb_productos p;' +
    "INSERT INTO tb_pagos(id_venta,tipo,comprobante,cantidad_pagar,depositado,faltante,estado,monto_confirmado)" +
    " SELECT id_venta,'Nequi','https://sivpro-seguridad.invalid/inicial.png',9000,3000,6000,'Verificado',3000 FROM tb_venta;"
  );
}

async function arrancarApi(estado) {
  await puertoLibre(puertoApi);
  estado.pidApi = procesoAislado(process.execPath, [entrada, 'servir'], 'api');
  guardarEstado(estado);
  await hasta(async () => {
    const respuesta = await fetch(origenApi + '/health', { signal: AbortSignal.timeout(800) }).catch(() => null);
    return respuesta?.ok && respuesta.headers.get('x-sivpro-piloto') === marca;
  }, 'La API aislada no alcanzó salud. Revisar el registro api.log.');
}

async function preparar() {
  await puertoLibre(puertoApi);
  await puertoLibre(puertoPg);
  mkdirSync(raiz);
  const estado = {
    marca, admin: claveAleatoria(), api: claveAleatoria(), pidApi: null,
    claves: Object.fromEntries(Object.keys(cuentas).map(alias => [alias, claveAleatoria()])),
  };
  guardarEstado(estado);
  const ddl = exportarEsquema();
  const claveInicial = path.join(raiz, 'pg-inicial.txt');
  writeFileSync(claveInicial, estado.admin + '\n', { mode: 0o600 });
  try {
    ejecutarPg(estado, 'initdb', ['-D', carpetaPg, '-U', adminPg, '--pwfile=' + claveInicial,
      '--auth-host=scram-sha-256', '--auth-local=scram-sha-256', '--encoding=UTF8', '--no-locale']);
  } finally {
    rmSync(claveInicial, { force: true });
  }
  procesoAislado(path.join(herramientas, 'pg_ctl.exe'),
    ['-D', carpetaPg, '-l', path.join(raiz, 'postgres.log'), '-o', '-p ' + puertoPg + ' -h ' + host, '-w', 'start'],
    'inicio-postgres');
  await hasta(() => conBase(estado, () => true, 'postgres').catch(() => false), 'No inició PostgreSQL aislado.');
  const destino = ['-h', host, '-p', String(puertoPg), '-U', adminPg, '-w'];
  ejecutarPg(estado, 'createdb', [...destino, base]);
  await conBase(estado, cliente => cliente.query('DROP SCHEMA public'));
  ejecutarPg(estado, 'psql', [...destino, '-X', '-d', base, '-v', 'ON_ERROR_STOP=1', '-f', ddl]);
  rmSync(ddl);
  await conBase(estado, cliente => sembrar(cliente, estado));
  ejecutarPg(estado, 'createdb', [...destino, '--template=' + base, respaldo]);
  await arrancarApi(estado);
  console.log('API 127.0.0.1:3002, PostgreSQL 127.0.0.1:55450. Fixtures y restauración listos.');
}

async function servir(estado) {
  await conBase(estado, () => {});
  const url = new URL('postgresql://' + host + ':' + puertoPg + '/' + base);
  url.username = usuarioPg;
  url.password = estado.api;
  Object.assign(process.env, {
    DATABASE_URL: url.href, NODE_ENV: 'development', JWT_SECRET: claveAleatoria(),
    JWT_EXPIRES_IN: '8h', FRONTEND_URL: '', SUPER_ADMIN_ID: '',
    GOOGLE_SIGN_IN_ENABLED: 'false', DOTENV_CONFIG_QUIET: 'true',
    CLOUDINARY_CLOUD_NAME: marca, CLOUDINARY_API_KEY: 'fixture', CLOUDINARY_API_SECRET: 'fixture',
    MAIL_PROVIDER: 'resend', RESEND_API_KEY: 'fixture', RESEND_FROM: 'equipo@example.test',
    MAIL_REPLY_TO: '', MAIL_USER: '', GEMINI_API_KEY: '',
    LOCAL_DIRECCION: 'Local de ensayo', LOCAL_HORARIO: 'Horario de ensayo', LOCAL_TELEFONO: '',
  });
  const { default: cloudinary } = await import('../src/config/cloudinary.js');
  cloudinary.uploader.upload_stream = (opciones, responder) => new Writable({
    write(_contenido, _codificacion, hecho) { hecho(); },
    final(hecho) {
      const id = opciones.public_id || randomUUID();
      responder(null, {
        public_id: opciones.folder + '/' + id,
        secure_url: 'https://sivpro-seguridad.invalid/' + opciones.folder + '/' + id,
      });
      hecho();
    },
  });
  globalThis.fetch = async (recurso, opciones) => {
    if (String(recurso) !== 'https://api.resend.com/emails') throw new Error('Salida HTTP deshabilitada en el ensayo.');
    const { to } = JSON.parse(opciones.body);
    assert.ok(to.every(correo => correo.endsWith('@example.test')), 'Destinatario fuera del fixture.');
    return Response.json({ id: randomUUID() });
  };
  const { pool } = await import('../src/config/db.js');
  const { rows: [info] } = await pool.query('SELECT current_database() AS base, current_user AS rol, inet_server_port() AS puerto');
  assert.deepEqual(info, { base, rol: usuarioPg, puerto: puertoPg });
  const { default: app } = await import('../src/app.js');
  Object.defineProperty(app.locals, 'lecturasOperativasSinAvance', { value: true });
  const servidor = createServer((req, res) => {
    res.setHeader('X-SIVPRO-Piloto', marca);
    app(req, res);
  });
  servidor.listen(puertoApi, host);
  await once(servidor, 'listening');
}

const rolesVentas = "FROM tb_roles r CROSS JOIN tb_permisos p CROSS JOIN tb_privilegio v" +
  " WHERE r.nombre='Operario Prueba' AND p.modulo='Ventas' AND p.nombre='Ventas' AND v.nombre='Ver'";
const operaciones = {
  'quitar-permiso': 'DELETE FROM tb_roles_permiso rp USING tb_roles r,tb_permisos p,tb_privilegio v' +
    " WHERE r.nombre='Operario Prueba' AND p.modulo='Ventas' AND p.nombre='Ventas' AND v.nombre='Ver'" +
    ' AND (rp.id_rol,rp.id_permiso,rp.id_privilegio)=(r.id_rol,p.id_permiso,v.id_privilegio)',
  'restaurar-permiso': 'INSERT INTO tb_roles_permiso(id_rol,id_permiso,id_privilegio)' +
    ' SELECT r.id_rol,p.id_permiso,v.id_privilegio ' + rolesVentas + ' AND NOT EXISTS (' +
    'SELECT 1 FROM tb_roles_permiso x WHERE (x.id_rol,x.id_permiso,x.id_privilegio)=(r.id_rol,p.id_permiso,v.id_privilegio))',
  'vencer-contrato': "UPDATE tb_contratacion_empleado SET fecha_final=(now() AT TIME ZONE 'America/Bogota')::date - 1",
  'restaurar-contrato': 'UPDATE tb_contratacion_empleado SET fecha_final=NULL',
};
async function cambiarFixture(estado, operacion) {
  await conBase(estado, async cliente => {
    const { rows } = await cliente.query('SELECT id_usuario FROM tb_usuarios ORDER BY 1');
    assert.deepEqual(rows.map(r => r.id_usuario), identificadores, 'La base contiene cuentas ajenas al fixture.');
    await cliente.query(operaciones[operacion]);
  });
}

async function pararApi(estado) {
  if (!estado.pidApi) return;
  const pid = Number.parseInt(estado.pidApi, 10);
  assert.equal(pid, estado.pidApi);
  const titulo = ejecutar('powershell.exe', ['-NoProfile', '-Command',
    "(Get-CimInstance Win32_Process -Filter 'ProcessId=" + pid + "').CommandLine"]);
  if (titulo) {
    assert.ok(titulo.toLowerCase().includes(entrada.toLowerCase()) && /\s"?servir"?$/.test(titulo), 'El PID no pertenece al ensayo.');
    process.kill(pid);
    await hasta(() => {
      try { process.kill(pid, 0); return false; } catch (error) {
        if (error.code !== 'ESRCH') throw error;
        return true;
      }
    }, 'El proceso de la API aún está activo.');
  }
  estado.pidApi = null;
  guardarEstado(estado);
}

async function restaurar(estado) {
  await conBase(estado, () => {}, respaldo);
  await pararApi(estado);
  await conBase(estado, async cliente => {
    await cliente.query('DROP DATABASE ' + base);
    await cliente.query('CREATE DATABASE ' + base + ' TEMPLATE ' + respaldo);
  }, 'postgres');
  await arrancarApi(estado);
  console.log('Base sintética restaurada y sesiones del ensayo reiniciadas.');
}

async function detener(estado) {
  await pararApi(estado);
  if (existsSync(path.join(carpetaPg, 'postmaster.pid'))) {
    await conBase(estado, () => {}, 'postgres');
    ejecutarPg(estado, 'pg_ctl', ['-D', carpetaPg, '-m', 'fast', '-t', '15', '-w', 'stop']);
  }
  checkRaiz();
  rmSync(raiz, { recursive: true });
  console.log('Entorno aislado eliminado.');
}

function copiarClave(estado, alias) {
  assert.ok(Object.hasOwn(cuentas, alias), 'Cuenta no reconocida.');
  ejecutar('powershell.exe', ['-NoProfile', '-Command', 'Set-Clipboard -Value $env:SIVPRO_CLAVE_COPIAR'], {
    env: { ...process.env, SIVPRO_CLAVE_COPIAR: estado.claves[alias] },
  });
  console.log('Clave sintética copiada para ' + cuentas[alias][1] + '.');
}

async function peticion(ruta, { jwt, body, method, status = 200, code } = {}) {
  const headers = jwt ? { Authorization: 'Bearer ' + jwt } : {};
  const multipart = body instanceof FormData;
  if (body && !multipart) headers['Content-Type'] = 'application/json';
  const respuesta = await fetch(origenApi + ruta, {
    method: method ?? (body ? 'POST' : 'GET'),
    headers, body: body && (multipart ? body : JSON.stringify(body)),
    signal: AbortSignal.timeout(5000),
  });
  assert.equal(respuesta.headers.get('x-sivpro-piloto'), marca);
  const texto = await respuesta.text();
  const datos = texto ? JSON.parse(texto) : null;
  if (respuesta.status !== status) {
    throw new Error(ruta + ': HTTP esperado ' + status + ', recibido ' + respuesta.status +
      (datos?.error?.message ? ' (' + datos.error.message + ')' : ''));
  }
  if (code) assert.equal(datos.error.code, code);
  return datos;
}

async function abrirEventos(jwt) {
  const control = new AbortController();
  const respuesta = await fetch(origenApi + '/eventos', {
    headers: { Authorization: 'Bearer ' + jwt }, signal: AbortSignal.any([control.signal, AbortSignal.timeout(30_000)]),
  });
  assert.equal(respuesta.headers.get('x-sivpro-piloto'), marca);
  assert.equal(respuesta.status, 200);
  const lector = respuesta.body.pipeThrough(new TextDecoderStream()).getReader();
  let pendiente = '';
  return {
    async siguiente(nombre) {
      while (true) {
        const i = pendiente.indexOf('\n\n');
        if (i !== -1) {
          const mensaje = pendiente.slice(0, i);
          pendiente = pendiente.slice(i + 2);
          if (mensaje.startsWith(nombre + '\n')) return mensaje;
          continue;
        }
        const { value, done } = await lector.read();
        assert.ok(!done, 'SSE cerrado antes de ' + nombre);
        pendiente += value;
      }
    },
    cerrar() { control.abort(); },
  };
}

function iniciarSesion(estado, alias) {
  assert.ok(Object.hasOwn(cuentas, alias), 'Cuenta no reconocida.');
  return peticion('/auth/login', {
    body: { correo: cuentas[alias][1], contrasena: estado.claves[alias] },
  });
}

async function revocar(estado, alias, jwt) {
  return peticion('/auth/sesiones/revocar', {
    jwt, body: { contrasena: estado.claves[alias] }, status: 204,
  });
}

async function esperarCatalogoSinVentas(eventos) {
  for (;;) {
    const aviso = await eventos.siguiente('event: cambio');
    assert.doesNotMatch(aviso, /"recurso":"ventas"/);
    if (aviso.includes('"recurso":"productos"')) return;
  }
}

async function verificar(estado) {
  await conBase(estado, () => {});
  const login = alias => iniciarSesion(estado, alias);
  await peticion('/eventos', { status: 401 });
  await peticion('/auth/google', { method: 'POST', status: 503, code: 'GOOGLE_SIGN_IN_DESHABILITADO' });
  const horaColombia = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'America/Bogota', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).format(new Date());
  assert.notEqual(horaColombia, '23:59', 'El checkout requiere una hora posterior del mismo día.');
  const [a, b, personal, admin] = await Promise.all(['cliente-a','cliente-b','empleado','admin'].map(login));
  assert.equal((await peticion('/auth/me', { jwt: personal.token })).rol, 'Empleado');
  await peticion('/ventas', { jwt: personal.token });
  const [propia] = await peticion('/ventas/mias', { jwt: a.token });
  const [ajena] = await peticion('/ventas/mias', { jwt: b.token });
  assert.notEqual(propia.id_venta, ajena.id_venta);
  const propiaRuta = '/ventas/mias/' + propia.id_venta;
  const ajenaRuta = '/ventas/mias/' + ajena.id_venta;
  await peticion(ajenaRuta, { jwt: a.token, status: 403 });
  await peticion(ajenaRuta + '/pagos', { jwt: a.token, status: 404 });
  await peticion('/ventas/' + propia.id_venta + '/pagos', { jwt: admin.token });
  const adjunto = new FormData();
  const pdf = Buffer.from('%PDF-1.7\n1 0 obj\n<< /Type /Catalog >>\nendobj\nstartxref\n9\n%%EOF\n');
  adjunto.set('carpeta', 'comprobantes');
  adjunto.set('archivo', new Blob([pdf], { type: 'application/pdf' }), 'fixture.pdf');
  const carga = await peticion('/uploads', { jwt: a.token, body: adjunto, status: 201 });
  assert.match(carga.url, /^https:\/\/sivpro-seguridad\.invalid\//);
  const pago = { tipo: 'Nequi', comprobante: carga.url, monto_declarado: 6000 };
  await peticion('/ventas/' + ajena.id_venta + '/comprobantes', { jwt: a.token, body: pago, status: 404 });
  const conexiones = [];
  try {
    for (const jwt of [a.token, personal.token, b.token]) {
      const flujo = await abrirEventos(jwt);
      conexiones.push(flujo);
      await flujo.siguiente('event: conectado');
    }
    const [eventos, flujoPersonal, flujoAjeno] = conexiones;
    await peticion('/ventas/' + propia.id_venta + '/comprobantes', { jwt: a.token, body: pago, status: 201 });
    assert.match(await eventos.siguiente('event: cambio'), /"recurso":"ventas","id":null/);
    assert.match(await flujoPersonal.siguiente('event: cambio'), /"recurso":"ventas","id":"\d+"/);
    await peticion('/ventas/' + propia.id_venta + '/comprobantes', { jwt: a.token, body: pago, status: 409 });
    await cambiarFixture(estado, 'quitar-permiso');
    await peticion('/ventas', { jwt: personal.token, status: 403 });
    const [producto] = await peticion('/productos');
    await peticion('/ventas', { jwt: a.token, status: 201, body: {
      hora_recogida: '23:59', productos: [{ id_producto: producto.id_producto, cantidad: 1 }],
      pago: { ...pago, monto_declarado: 9000 },
    } });
    await peticion('/productos/' + producto.id_producto + '/estado', {
      jwt: admin.token, method: 'PATCH', body: { estado: 'Descontinuado' },
    });
    await Promise.all([esperarCatalogoSinVentas(flujoPersonal), esperarCatalogoSinVentas(flujoAjeno)]);
    await cambiarFixture(estado, 'restaurar-permiso');
    await peticion('/ventas', { jwt: personal.token });
    await cambiarFixture(estado, 'vencer-contrato');
    assert.equal((await peticion('/auth/me', { jwt: personal.token })).rol, 'Cliente');
    await peticion('/ventas', { jwt: personal.token, status: 403 });
    await cambiarFixture(estado, 'restaurar-contrato');
    await peticion('/ventas', { jwt: personal.token });
    await esperar(1100);
    const segunda = await login('cliente-a');
    assert.ok(segunda.token !== a.token, 'Se esperaban dos JWT emitidos en momentos distintos.');
    assert.equal(await revocar(estado, 'cliente-a', segunda.token), null);
    await peticion('/auth/me', { jwt: a.token, status: 401, code: 'SESION_INVALIDADA' });
    await peticion('/auth/me', { jwt: segunda.token, status: 401, code: 'SESION_INVALIDADA' });
    await eventos.siguiente('event: sesion-cerrada');
    const revocacion = { jwt: (await login('cliente-b')).token, body: {} };
    for (let i = 0; i < 8; i++) await peticion('/auth/sesiones/revocar', { ...revocacion, status: 400 });
    await peticion('/auth/sesiones/revocar', { ...revocacion, status: 429, code: 'DEMASIADOS_INTENTOS' });
    console.log('Verificación 3.8.4.1 aprobada: perfiles, titularidad, pagos, SSE, permisos, contrato y revocación HTTP.');
  } finally {
    for (const flujo of conexiones) flujo.cerrar();
  }
}

try {
  const [accion, alias] = process.argv.slice(2);
  if (accion === 'preparar') await preparar();
  else {
    const estado = leerEstado();
    if (Object.hasOwn(operaciones, accion)) {
      await cambiarFixture(estado, accion);
      console.log('Operación aplicada en la base sintética: ' + accion);
    } else if (accion === 'servir') await servir(estado);
    else if (accion === 'verificar') await verificar(estado);
    else if (accion === 'restaurar') await restaurar(estado);
    else if (accion === 'detener') await detener(estado);
    else if (accion === 'cuentas') console.table(Object.entries(cuentas).map(([alias, [, correo, , rol]]) => ({ alias, correo, rol })));
    else if (accion === 'clave') copiarClave(estado, alias);
    else if (accion === 'revocar') {
      await conBase(estado, () => {});
      const { token } = await iniciarSesion(estado, alias);
      await revocar(estado, alias, token);
      console.log('Revocación HTTP 204 en la cuenta sintética ' + alias + '.');
    }
    else throw new Error('Usa preparar, verificar, cuentas, clave, revocar, quitar-permiso, restaurar-permiso, vencer-contrato, restaurar-contrato, restaurar o detener.');
  }
} catch (error) {
  // Evita imprimir valores esperados/reales de comparaciones que pueden incluir credenciales.
  console.error(error.code === 'ERR_ASSERTION' ? 'Falló una validación del ensayo: ' + error.stack.split('\n').find(linea => linea.includes('piloto-seguridad.mjs')) : (error.code || error.message));
  process.exitCode = 1;
}

