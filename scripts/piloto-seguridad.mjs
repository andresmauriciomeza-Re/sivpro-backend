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
const fetchLocal = globalThis.fetch.bind(globalThis);
const fetchHttp = (url, opciones) => fetchLocal(url, {
  ...opciones, headers: { ...opciones?.headers, 'X-SIVPRO-Piloto': marca },
});
let origenApi = 'http://' + host + ':' + puertoApi + '/api';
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

function lecturaFuncional(programa, argumentos, variables) {
  // La credencial del clúster fuente se usa exclusivamente para exportar DDL en modo de lectura.
  const comando = [
    "$ErrorActionPreference='Stop'",
    "$p=Join-Path $env:LOCALAPPDATA 'SIVPRO/google-android-fase371'",
    "$escucha=Get-NetTCPConnection -State Listen -LocalAddress 127.0.0.1 -LocalPort 55439",
    "if ($escucha.OwningProcess -ne [int](Get-Content -LiteralPath (Join-Path $p 'pgdata/postmaster.pid') -TotalCount 1)) { throw 'Clúster fuente inesperado' }",
    "$seguro=Import-Clixml -LiteralPath (Join-Path $p 'postgres.dpapi.xml')",
    '$ptr=[Runtime.InteropServices.Marshal]::SecureStringToBSTR($seguro)',
    '[Console]::OutputEncoding=[System.Text.UTF8Encoding]::new($false)',
    'try {',
    '$env:PGPASSWORD=[Runtime.InteropServices.Marshal]::PtrToStringBSTR($ptr)',
    "$env:PGOPTIONS='-c default_transaction_read_only=on -c statement_timeout=15000'",
    "& (Join-Path $env:SIVPRO_PG_BIN '" + programa + ".exe') -h 127.0.0.1 -p 55439 -U sivpro_android_local -d sivpro_google_android_378 -w " + argumentos,
    'exit $LASTEXITCODE',
    '} finally { Remove-Item Env:PGPASSWORD -ErrorAction SilentlyContinue; [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($ptr) }',
  ].join('\n');
  return ejecutar('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', comando], {
    env: { ...entornoPg(''), SIVPRO_PG_BIN: herramientas, ...variables },
  });
}

function exportarEsquema() {
  const salida = path.join(raiz, 'esquema.sql');
  lecturaFuncional('pg_dump', '--schema-only --schema=public --no-owner --no-privileges --no-comments --no-security-labels --lock-wait-timeout=5000 --file=$env:SIVPRO_DDL',
    { SIVPRO_DDL: salida });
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
    " WHERE r.nombre='Operario Prueba' AND v.nombre='Ver' AND p.modulo IN ('Ventas','Dashboard');"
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


const catalogoAprobado = [
  'Pizza Piloto', 'Pizza Pollo', 'Pizza Hawaiana', 'Lasaña de Carne', 'Agua Piloto',
  'Gaseosa Coca-Cola', 'Gaseosa Pepsi', 'Gaseosa Cuatro', 'Gaseosa Premium', 'Gaseosa Sprite Piloto',
];
const lecturasAdmin = [
  ['Dashboard', 'Dashboard'], ['Compras', 'Compra'], ['Compras', 'Insumos'], ['Compras', 'Proveedores'],
  ['Producción', 'Orden de Producción'], ['Producción', 'Productos'], ['Ventas', 'Ventas'], ['Ventas', 'Clientes'],
  ['Producción', 'Producto No Conforme'], ['Ventas', 'Devoluciones'],
].map(permiso => [...permiso, 'Ver']);
const permisosAdmin = [
  ...lecturasAdmin, ['Ventas', 'Ventas', 'Editar'], ['Producción', 'Productos', 'Editar'],
];
const ventasDeIndicadores = [384401, 384402, 384403, 384404];

function leerDatosAprobados() {
  const nombres = catalogoAprobado.map(nombre => "'" + nombre + "'").join(',');
  const sql = `
    WITH productos AS (
      SELECT p.*, c.nombre AS categoria FROM tb_productos p JOIN tb_categoria_productos c USING(id_categoria)
      WHERE p.nombre IN (${nombres}) AND p.estado = 'Disponible' AND c.estado
    ), harina AS (
      SELECT i.*, c.nombre AS categoria FROM tb_insumo i JOIN tb_categoria_insumos c USING(id_categoria_insumo)
       WHERE i.nombre = 'Harina Piloto'
    ), ficha AS (
      SELECT f.* FROM tb_ficha_tecnica f JOIN productos p USING(id_producto)
       WHERE p.nombre = 'Pizza Piloto' AND f.fecha_final IS NULL
    )
    SELECT jsonb_build_object(
      'productos', (SELECT jsonb_agg(to_jsonb(p) - ARRAY['id_producto','id_categoria','imagen']) FROM productos p),
      'categorias', (SELECT jsonb_agg(to_jsonb(c) - 'id_categoria') FROM tb_categoria_productos c
        WHERE c.id_categoria IN (SELECT id_categoria FROM productos)),
      'insumo', (SELECT to_jsonb(h) - ARRAY['id_insumo','id_categoria_insumo'] FROM harina h),
      'presentaciones', (SELECT coalesce(jsonb_agg(to_jsonb(p) - ARRAY['id_presentacion','id_insumo']),'[]')
        FROM tb_insumo_presentacion p JOIN harina USING(id_insumo)),
      'ficha', (SELECT to_jsonb(f) - ARRAY['id_ft','id_producto','id_insumo'] FROM ficha f),
      'receta', (SELECT coalesce(jsonb_agg(to_jsonb(r) - ARRAY['id_ins_ft','id_ft','id_insumo']),'[]')
        FROM tb_insumo_ficha_tecnica r JOIN ficha f ON f.id_ft=r.id_ft JOIN harina h ON h.id_insumo=r.id_insumo),
      'noConformes', (SELECT jsonb_agg(to_jsonb(n) - ARRAY['id_producto_no_conforme','id_producto','id_insumo',
        'id_orden_produccion','id_venta','foto_evidencia']) FROM tb_productos_no_conformes n
        JOIN productos p ON p.id_producto=n.id_producto WHERE p.nombre='Lasaña de Carne' AND n.lote='PILOTO-3713')
    )
  `;
  checkRaiz();
  const temporal = path.join(raiz, 'catalogo-' + randomUUID());
  const consulta = temporal + '.sql';
  const resultado = temporal + '.json';
  let datos;
  try {
    writeFileSync(consulta, sql, { mode: 0o600 });
    lecturaFuncional('psql', '-X -At -v ON_ERROR_STOP=1 -f $env:SIVPRO_CONSULTA -o $env:SIVPRO_RESULTADO', {
      SIVPRO_CONSULTA: consulta, SIVPRO_RESULTADO: resultado,
    });
    datos = JSON.parse(readFileSync(resultado, 'utf8'));
  } finally {
    for (const archivo of [consulta, resultado]) rmSync(archivo, { force: true });
  }
  assert.deepEqual(datos.productos.map(p => p.nombre).sort(), [...catalogoAprobado].sort(), 'Catálogo fuente inesperado.');
  assert.ok(datos.insumo && datos.ficha && datos.receta.length && datos.noConformes?.length, 'Faltan muestras aprobadas.');
  return datos;
}

// El nombre de la tabla y las columnas provienen del DDL local y de los fixtures fijos.
// Los contenidos se envían como datos y los identificadores se asignan en la base aislada.
async function importarFila(cliente, tabla, clave, id, valores) {
  const columnas = Object.keys(valores);
  const condiciones = Object.keys(clave);
  assert.ok([tabla, id, ...columnas, ...condiciones].every(c => /^[a-z][a-z_]*$/.test(c)));
  const { rows } = await cliente.query(
    `SELECT ${id} FROM ${tabla} WHERE ${condiciones.map((c, i) => c + ' IS NOT DISTINCT FROM $' + (i + 1)).join(' AND ')}`,
    Object.values(clave),
  );
  assert.ok(rows.length <= 1, 'Identificador sintético ambiguo.');
  if (rows.length) return rows[0][id];
  // Las ventas de indicadores tienen IDs reservados y nunca pisan los pedidos de prueba.
  const identidad = tabla === 'tb_venta' ? 'OVERRIDING SYSTEM VALUE ' : '';
  const { rows: [fila] } = await cliente.query(
    `INSERT INTO ${tabla} (${columnas.join(',')}) ${identidad}VALUES (${columnas.map((_, i) => '$' + (i + 1)).join(',')}) RETURNING ${id}`,
    Object.values(valores),
  );
  return fila[id];
}

async function configurarAdministrador(cliente) {
  const { rows: [rol] } = await cliente.query(`
    SELECT r.id_rol FROM tb_usuarios u JOIN tb_roles r USING (id_rol)
    WHERE u.id_usuario=$1 AND r.nombre='Administrador'
      AND NOT EXISTS (SELECT 1 FROM tb_usuarios otro WHERE otro.id_rol=r.id_rol AND otro.id_usuario<>u.id_usuario)
      AND NOT EXISTS (SELECT 1 FROM tb_empleado_roles er WHERE er.id_rol=r.id_rol)
  `, [cuentas.admin[0]]);
  assert.ok(rol, 'El rol del administrador sintético se comparte con otra cuenta o cargo.');
  for (const [modulo, nombre] of lecturasAdmin) {
    await importarFila(cliente, 'tb_permisos', { modulo, nombre }, 'id_permiso', { modulo, nombre });
  }
  const { rows: relaciones } = await cliente.query(`
    SELECT p.id_permiso, v.id_privilegio FROM jsonb_array_elements($1::jsonb) AS permiso
    JOIN tb_permisos p ON p.modulo=permiso->>0 AND p.nombre=permiso->>1 AND p.estado
    JOIN tb_privilegio v ON v.nombre=permiso->>2
  `, [JSON.stringify(permisosAdmin)]);
  assert.equal(relaciones.length, permisosAdmin.length);
  await cliente.query(`
    DELETE FROM tb_roles_permiso rp WHERE rp.id_rol=$1 AND NOT EXISTS (
      SELECT 1 FROM jsonb_to_recordset($2::jsonb) AS permitido(id_permiso int,id_privilegio int)
      WHERE (permitido.id_permiso,permitido.id_privilegio)=(rp.id_permiso,rp.id_privilegio)
    )
  `, [rol.id_rol, JSON.stringify(relaciones)]);
  for (const acceso of relaciones) {
    const asignacion = { id_rol: rol.id_rol, ...acceso };
    await importarFila(cliente, 'tb_roles_permiso', asignacion, 'id_rolpermiso', asignacion);
  }
}

async function importarCatalogo(cliente, datos) {
  const categorias = new Map();
  for (const categoria of datos.categorias) {
    const id = await importarFila(cliente, 'tb_categoria_productos', { nombre: categoria.nombre }, 'id_categoria', categoria);
    categorias.set(categoria.nombre, id);
  }
  const productos = new Map();
  for (const { categoria, ...producto } of datos.productos) {
    const id_categoria = categorias.get(categoria);
    assert.ok(id_categoria, 'Categoría aprobada ausente.');
    const id = await importarFila(cliente, 'tb_productos', { nombre: producto.nombre, id_categoria }, 'id_producto', {
      ...producto, id_categoria,
    });
    productos.set(producto.nombre, id);
  }
  return productos;
}

async function sembrarComprasYFicha(cliente, datos, productos, ahora) {
  const { categoria, ...insumo } = datos.insumo;
  const id_categoria_insumo = await importarFila(cliente, 'tb_categoria_insumos', { nombre: categoria },
    'id_categoria_insumo', { nombre: categoria });
  const id_insumo = await importarFila(cliente, 'tb_insumo', { nombre: insumo.nombre }, 'id_insumo', {
    ...insumo, id_categoria_insumo,
  });
  for (const presentacion of datos.presentaciones) {
    await importarFila(cliente, 'tb_insumo_presentacion', { id_insumo, presentacion: presentacion.presentacion },
      'id_presentacion', { ...presentacion, id_insumo });
  }
  const id_producto = productos.get('Pizza Piloto');
  const id_ft = await importarFila(cliente, 'tb_ficha_tecnica', { id_producto, version: datos.ficha.version },
    'id_ft', { ...datos.ficha, id_producto });
  for (const material of datos.receta) {
    await importarFila(cliente, 'tb_insumo_ficha_tecnica', { id_ft, id_insumo }, 'id_ins_ft', { ...material, id_ft, id_insumo });
  }

  const proveedor = {
    nombre: 'Proveedor Piloto', tipo_persona: 'Natural', nit: '99008441', tipo_documento: 'CC',
    numero_documento: '99008441', asesor_comercial: 'Contacto sintético', telefono: '3000000000',
    email: 'proveedor-3844@example.test', direccion: 'Dirección de ensayo',
  };
  const id_proveedor = await importarFila(cliente, 'tb_proveedores', { nit: proveedor.nit }, 'id_proveedor', proveedor);
  const n_factura = 'PILOTO-3844-001';
  const id_compra = await importarFila(cliente, 'tb_compras', { n_factura }, 'id_compra', {
    id_proveedor, n_factura, fecha: ahora, iva_incluido: false, subtotal_sin_iva: 7000, total_iva: 0,
    total: 7000, estado: 'Recibido',
  });
  await importarFila(cliente, 'tb_detallecompra', { id_compra, id_insumo }, 'id_dcompra', {
    id_compra, id_insumo, cantidad: 2, medida: 'kg', precio_unitario: 3500, iva: 0, base_sin_iva: 7000,
    monto_iva: 0, subtotal: 7000, nombre: insumo.nombre, modo_iva: 'exento', unidades_base: 2, unidad_base: 'kg',
  });
  return { id_insumo, id_ft };
}

async function sembrarVentasYProduccion(cliente, datos, productos, { id_insumo, id_ft }, ahora) {
  const { rows: [clientePersonal] } = await cliente.query(
    'SELECT id_cliente FROM tb_cliente WHERE id_usuario=$1', [cuentas.empleado[0]]
  );
  assert.ok(clientePersonal, 'Falta la ficha comercial del empleado sintético.');
  const { id_cliente } = clientePersonal;
  const ejemplos = [
    ['Pizza Piloto', 3, 3000, 'Mediana', 'Completado'],
    ['Lasaña de Carne', 1, 14000, null, 'Completado'],
    ['Agua Piloto', 1, 3000, null, 'Por verificar'],
    ['Lasaña de Carne', 1, 14000, null, 'Devolucion'],
  ];
  for (const [i, [nombre, cantidad, precio, tamano, estado]] of ejemplos.entries()) {
    const id_venta = ventasDeIndicadores[i];
    const { rows: [ocupado] } = await cliente.query('SELECT id_cliente FROM tb_venta WHERE id_venta=$1', [id_venta]);
    assert.ok(!ocupado || ocupado.id_cliente === id_cliente, 'ID reservado de indicador ocupado por otra cuenta.');
    const monto = cantidad * precio;
    await importarFila(cliente, 'tb_venta', { id_venta }, 'id_venta', {
      id_venta, id_cliente, fecha: ahora, hora_recogida: '20:00', monto, estado, fecha_estado: ahora,
    });
    const id_producto = productos.get(nombre);
    const id_detalle_venta = await importarFila(cliente, 'tb_detalle_venta', { id_venta, id_producto }, 'id_detalle_venta', {
      id_venta, id_producto, cantidad, precio_unitario: precio, sub_total: monto, tamano,
    });
    const pagado = estado !== 'Por verificar';
    await importarFila(cliente, 'tb_pagos', { id_venta }, 'id_pago', {
      id_venta, tipo: 'Nequi', fecha: ahora, cantidad_pagar: monto, depositado: pagado ? monto : 0,
      faltante: pagado ? 0 : monto, estado: pagado ? 'Verificado' : 'Pendiente', monto_confirmado: pagado ? monto : null,
    });
    if (estado === 'Devolucion') {
      const id_devolucion = await importarFila(cliente, 'tb_devolucion', { id_venta }, 'id_devolucion', {
        id_venta, fecha: ahora, tipo: 'Dinero', estado: 'Resuelta', monto, nota: 'Devolución sintética del indicador',
        metodo_reembolso: 'Nequi',
      });
      await importarFila(cliente, 'tb_detalle_devolucion', { id_devolucion, id_detalle_venta }, 'id_detalle_dev', {
        id_devolucion, id_detalle_venta, cantidad, precio, sub_total: monto, motivo: 'Producto incorrecto',
      });
    }
  }

  const fecha = ahora.slice(0, 10);
  const id_venta = ventasDeIndicadores[0];
  const pedido = await importarFila(cliente, 'tb_orden_produccion', { id_venta }, 'id_orden_produccion', {
    id_venta, tipo: 'Pedido', estado: 'Completada', fecha_solicitada: fecha, hora_solicitada: '20:00',
    fecha_creacion: ahora, fecha_en_proceso: ahora, fecha_completada: ahora, tiempo_preparacion_min: 15,
    observacion: 'Pedido sintético homologado',
  });
  const id_producto = productos.get('Pizza Piloto');
  await importarFila(cliente, 'tb_detalle_orden_produccion', { id_orden_produccion: pedido, id_producto }, 'id_detalle_op', {
    id_orden_produccion: pedido, id_producto, id_ft, cantidad_estimada: 3, cantidad_real: 3,
    unidad: 'porción', nombre: 'Pizza Piloto', tamano: 'Mediana',
  });
  const observacion = 'Preparación sintética homologada';
  const preparacion = await importarFila(cliente, 'tb_orden_produccion', { observacion }, 'id_orden_produccion', {
    tipo: 'Preparacion', estado: 'En proceso', fecha_solicitada: fecha, fecha_creacion: ahora, fecha_en_proceso: ahora,
    descripcion_preparacion: 'Harina Piloto', tiempo_preparacion_min: 15, observacion,
  });
  await importarFila(cliente, 'tb_detalle_orden_produccion', { id_orden_produccion: preparacion, id_insumo }, 'id_detalle_op', {
    id_orden_produccion: preparacion, id_insumo, cantidad_estimada: 1, unidad: 'kg', nombre: 'Harina Piloto',
  });
  for (const muestra of datos.noConformes) {
    const clave = { lote: muestra.lote, fecha_registro: muestra.fecha_registro };
    await importarFila(cliente, 'tb_productos_no_conformes', clave, 'id_producto_no_conforme', {
      ...muestra, id_producto: productos.get('Lasaña de Carne'),
    });
  }
}

async function homologarBase(cliente, datos) {
  await cliente.query('BEGIN');
  try {
    await cliente.query('SELECT pg_advisory_xact_lock(3841,3844)');
    await configurarAdministrador(cliente);
    const productos = await importarCatalogo(cliente, datos);
    const { rows: [{ ahora }] } = await cliente.query(
      "SELECT to_char(now() AT TIME ZONE 'America/Bogota', 'YYYY-MM-DD HH24:MI:SS') AS ahora"
    );
    const inventario = await sembrarComprasYFicha(cliente, datos, productos, ahora);
    await sembrarVentasYProduccion(cliente, datos, productos, inventario, ahora);
    await cliente.query('COMMIT');
  } catch (error) {
    await cliente.query('ROLLBACK');
    throw error;
  }
}

async function homologar(estado) {
  const datos = leerDatosAprobados();
  await conBase(estado, cliente => homologarBase(cliente, datos), respaldo);
  await conBase(estado, cliente => homologarBase(cliente, datos));
  console.log('Permisos, catálogo e indicadores homologados en el piloto aislado y su base de restauración.');
}

async function arrancarApi(estado) {
  await puertoLibre(puertoApi);
  estado.pidApi = procesoAislado(process.execPath, [entrada, 'servir'], 'api');
  guardarEstado(estado);
  await hasta(async () => {
    const respuesta = await fetchHttp(origenApi + '/health', { signal: AbortSignal.timeout(800) }).catch(() => null);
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
  const datos = leerDatosAprobados();
  await conBase(estado, async cliente => {
    await sembrar(cliente, estado);
    await homologarBase(cliente, datos);
  });
  ejecutarPg(estado, 'createdb', [...destino, '--template=' + base, respaldo]);
  await arrancarApi(estado);
  console.log('API 127.0.0.1:3002, PostgreSQL 127.0.0.1:55450. Fixtures y restauración listos.');
}

async function servir(estado, { database = base, puerto = puertoApi, correos = null, mensajes = null } = {}) {
  await conBase(estado, () => {}, database);
  const url = new URL('postgresql://' + host + ':' + puertoPg + '/' + database);
  url.username = usuarioPg;
  url.password = estado.api;
  Object.assign(process.env, {
    DATABASE_URL: url.href, NODE_ENV: 'development', JWT_SECRET: claveAleatoria(),
    PUBLIC_API_ORIGIN: 'https://sivpro-seguridad.invalid',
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
    const { to, subject, text } = JSON.parse(opciones.body);
    mensajes?.push({ to, subject, text });
    assert.ok(to.every(correo => correo.endsWith('@example.test')), 'Destinatario fuera del fixture.');
    correos?.add(subject);
    return Response.json({ id: randomUUID() });
  };
  const { pool } = await import('../src/config/db.js');
  const { rows: [info] } = await pool.query('SELECT current_database() AS base, current_user AS rol, inet_server_port() AS puerto');
  assert.deepEqual(info, { base: database, rol: usuarioPg, puerto: puertoPg });
  const { default: app } = await import('../src/app.js');
  Object.defineProperty(app.locals, 'lecturasOperativasSinAvance', { value: true });
  const servidor = createServer((req, res) => {
    res.setHeader('X-SIVPRO-Piloto', marca);
    app(req, res);
  });
  servidor.listen(puerto, host);
  await once(servidor, 'listening');
  return async () => {
    const cerrado = new Promise(resolve => servidor.close(resolve));
    servidor.closeAllConnections();
    await cerrado;
    await pool.end();
  };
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
async function cambiarFixture(estado, operacion, database = base) {
  await conBase(estado, async cliente => {
    const { rows } = await cliente.query('SELECT id_usuario FROM tb_usuarios ORDER BY 1');
    assert.deepEqual(rows.map(r => r.id_usuario), identificadores, 'La base contiene cuentas ajenas al fixture.');
    await cliente.query(operaciones[operacion]);
  }, database);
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

async function peticion(ruta, { jwt, body, method, status = 200, code, cabecera, conCabeceras } = {}) {
  const headers = { ...cabecera };
  if (jwt) headers.Authorization = 'Bearer ' + jwt;
  const multipart = body instanceof FormData;
  if (body && !multipart) headers['Content-Type'] = 'application/json';
  const respuesta = await fetchHttp(origenApi + ruta, {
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
  return conCabeceras ? { datos, headers: respuesta.headers } : datos;
}

async function abrirEventos(jwt) {
  const control = new AbortController();
  const respuesta = await fetchHttp(origenApi + '/eventos', {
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

const pdfPiloto = Buffer.from('%PDF-1.7\n1 0 obj\n<< /Type /Catalog >>\nendobj\nstartxref\n9\n%%EOF\n');

function cargarArchivoPiloto(jwt, { contenido = pdfPiloto, status = 201 } = {}) {
  const archivo = new FormData();
  archivo.set('carpeta', 'comprobantes');
  archivo.set('archivo', new Blob([contenido], { type: 'application/pdf' }), 'fixture.pdf');
  return peticion('/uploads', { jwt, body: archivo, status });
}

async function verificar(estado, database, correos) {
  await conBase(estado, () => {}, database);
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
  const historico = await peticion(propiaRuta + '/pagos', { jwt: a.token });
  assert.ok(historico.pagos.length && historico.pagos.every(pago => pago.comprobante === null));
  const ajenaRuta = '/ventas/mias/' + ajena.id_venta;
  await peticion(ajenaRuta, { jwt: a.token, status: 403 });
  await peticion(ajenaRuta + '/pagos', { jwt: a.token, status: 404 });
  await peticion('/ventas/' + propia.id_venta + '/pagos', { jwt: admin.token });
  const carga = await cargarArchivoPiloto(a.token);
  assert.match(carga.url, /^https:\/\/sivpro-seguridad\.invalid\/api\/comprobantes\/[a-f0-9-]+$/);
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
    await cambiarFixture(estado, 'quitar-permiso', database);
    await peticion('/ventas', { jwt: personal.token, status: 403 });
    const producto = (await peticion('/productos')).find(p => p.nombre === 'Agua de ensayo');
    assert.ok(producto, 'Falta el producto reservado para las pruebas de seguridad.');
    await peticion('/ventas', { jwt: a.token, status: 201, body: {
      hora_recogida: '23:59', productos: [{ id_producto: producto.id_producto, cantidad: 1 }],
      pago: { ...pago, comprobante: (await cargarArchivoPiloto(a.token)).url, monto_declarado: 9000 },
    } });
    await peticion('/productos/' + producto.id_producto + '/estado', {
      jwt: admin.token, method: 'PATCH', body: { estado: 'Descontinuado' },
    });
    await Promise.all([esperarCatalogoSinVentas(flujoPersonal), esperarCatalogoSinVentas(flujoAjeno)]);
    await cambiarFixture(estado, 'restaurar-permiso', database);
    await peticion('/ventas', { jwt: personal.token });
    await cambiarFixture(estado, 'vencer-contrato', database);
    assert.equal((await peticion('/auth/me', { jwt: personal.token })).rol, 'Cliente');
    await peticion('/ventas', { jwt: personal.token, status: 403 });
    await cambiarFixture(estado, 'restaurar-contrato', database);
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
    const rutaEstado = '/ventas/' + ventasDeIndicadores[2] + '/verificacion';
    const rechazo = { accion: 'rechazar', motivo_rechazo: 'Comprobante borroso' };
    await peticion(rutaEstado, { jwt: personal.token, method: 'PATCH', body: rechazo, status: 403 });
    const estadoVenta = await peticion(rutaEstado, { jwt: admin.token, method: 'PATCH', body: rechazo });
    assert.equal(estadoVenta.estado, 'Anulado');
    await hasta(() => [...correos].some(asunto => asunto.includes(String(estadoVenta.id_venta))),
      'No se completó el aviso simulado del cambio de estado.');
    console.log('Seguridad verificada: titularidad, pagos, SSE, permisos, contrato, revocación y cambio de estado autorizado.');
  } finally {
    for (const flujo of conexiones) flujo.cerrar();
  }
}


async function verificarLecturas(estado) {
  const perfiles = Object.fromEntries(await Promise.all(Object.keys(cuentas).map(async alias => {
    const { token } = await iniciarSesion(estado, alias);
    return [alias, { token, usuario: await peticion('/auth/me', { jwt: token }) }];
  })));
  const permisos = ({ permisos }) => permisos.flatMap(p => p.privilegios.map(v => [p.modulo, p.nombre, v].join('|'))).sort();
  assert.deepEqual(permisos(perfiles.admin.usuario), permisosAdmin.map(p => p.join('|')).sort());
  assert.equal(perfiles.admin.usuario.esSuperAdmin, false);
  assert.deepEqual(permisos(perfiles.empleado.usuario), ['Dashboard|Dashboard|Ver', 'Ventas|Clientes|Ver', 'Ventas|Ventas|Ver']);
  for (const alias of ['cliente-a', 'cliente-b']) assert.deepEqual(permisos(perfiles[alias].usuario), []);
  const admin = { jwt: perfiles.admin.token };
  const empleado = { jwt: perfiles.empleado.token };
  const catalogos = {};
  const ventasPropias = {};

  for (const alias of Object.keys(perfiles)) {
    const sesion = { jwt: perfiles[alias].token };
    catalogos[alias] = await peticion('/productos', sesion);
    ventasPropias[alias] = await peticion('/ventas/mias', sesion);
    const categorias = await peticion('/categorias-productos', sesion);
    assert.ok(['Pizza','Lasaña','Bebidas'].every(n => categorias.some(c => c.nombre === n)));
    for (const nombre of catalogoAprobado) {
      const producto = catalogos[alias].find(p => p.nombre === nombre);
      assert.ok(producto, 'Producto aprobado ausente: ' + nombre);
      assert.equal(producto.estado, 'Disponible');
      assert.ok(Number(producto.precio_venta) > 0);
      if (producto.categoria_nombre === 'Pizza') {
        assert.equal(producto.disponibles_mediana, 4);
        assert.equal(producto.disponibles_grande, 3);
        assert.ok(Number(producto.precio_grande) > Number(producto.precio_venta));
      }
    }
  }

  const agua = catalogos.admin.find(p => p.nombre === 'Agua Piloto');
  assert.equal(agua.tiene_imagen, true);
  const imagen = await fetchHttp(origenApi + '/productos/' + agua.id_producto + '/imagen', { signal: AbortSignal.timeout(5000) });
  assert.equal(imagen.headers.get('x-sivpro-piloto'), marca);
  assert.equal(imagen.status, 200);
  assert.equal(imagen.headers.get('content-type'), 'image/png');
  assert.ok((await imagen.arrayBuffer()).byteLength > 0);

  const rutasAdmin = [
    ['/compras','id_compra'], ['/insumos','id_insumo'], ['/proveedores','id_proveedor'],
    ['/ordenes-produccion','id_orden_produccion'], ['/productos/gestion','id_producto'],
    ['/productos-no-conformes','id_producto_no_conforme'],
  ];
  const cantidades = {};
  for (const [ruta, id] of rutasAdmin) {
    const listado = await peticion(ruta, admin);
    assert.ok(Array.isArray(listado) && listado.length, 'Listado sintético vacío: ' + ruta);
    cantidades[ruta] = listado.length;
    if (ruta !== '/productos/gestion') await peticion(ruta + '/' + listado[0][id], admin);
    await peticion(ruta, { ...empleado, status: 403 });
    for (const alias of ['cliente-a', 'cliente-b']) await peticion(ruta, { jwt: perfiles[alias].token, status: 403 });
  }
  await peticion('/roles', { ...admin, status: 403 });
  await peticion('/usuarios', { ...admin, status: 403 });
  await peticion('/empleados/mi-contratacion', empleado);
  await peticion('/clientes', admin);
  await peticion('/clientes', empleado);
  const ficha = await peticion('/fichas?id_producto=' + catalogos.admin.find(p => p.nombre === 'Pizza Piloto').id_producto, admin);
  assert.ok(ficha.length > 0);
  const insumos = await peticion('/insumos?estado=true', admin);
  assert.ok(insumos.some(i => i.nombre === 'Harina Piloto' && Number(i.stock_actual) < Number(i.stock_minimo)));

  const ventas = await peticion('/ventas', admin);
  const ventasEmpleado = await peticion('/ventas', empleado);
  for (const estadoVenta of ['Completado', 'Por verificar', 'Devolucion']) {
    assert.ok(ventas.some(v => v.estado === estadoVenta), 'Muestra de ventas ausente: ' + estadoVenta);
  }
  assert.ok(ventas.some(v => v.devolucion_estado === 'Resuelta' && v.devolucion_tipo === 'Dinero'));
  assert.equal(ventasEmpleado.length, ventas.length);
  for (const [alias, ajeno] of [['cliente-a','cliente-b'],['cliente-b','cliente-a']]) {
    const jwt = perfiles[alias].token;
    assert.ok(ventasPropias[alias].length);
    const propia = ventasPropias[alias][0].id_venta;
    const otra = ventasPropias[ajeno][0].id_venta;
    assert.ok(!ventasPropias[alias].some(v => v.id_venta === otra));
    await peticion('/ventas/mias/' + propia + '/pagos', { jwt });
    await peticion('/ventas/mias/' + otra, { jwt, status: 403 });
    await peticion('/ventas/mias/' + otra + '/pagos', { jwt, status: 404 });
    await peticion('/ventas', { jwt, status: 403 });
    await peticion('/clientes', { jwt, status: 403 });
  }
  console.log(JSON.stringify({
    verificacion: 'GET de homologación para los cuatro perfiles',
    catalogo: catalogos.admin.length, listados: cantidades,
    ventas: ventas.length, pedidosClienteA: ventasPropias['cliente-a'].length, pedidosClienteB: ventasPropias['cliente-b'].length,
  }));
}

async function verificarContratosPrivados(estado, database, mensajes) {
  const [a, b, personal, admin] = await Promise.all(['cliente-a', 'cliente-b', 'empleado', 'admin'].map(alias => iniciarSesion(estado, alias)));
  const producto = (await peticion('/productos')).find(p => p.nombre === 'Pizza Piloto');
  const contarPedidos = async jwt => (await peticion('/ventas/mias', { jwt })).length;
  const [pedidosPreviosA, pedidosPreviosB] = await Promise.all([contarPedidos(a.token), contarPedidos(b.token)]);
  const bebida = (await peticion('/productos')).find(p => p.nombre === 'Agua Piloto');
  const carga = await cargarArchivoPiloto(a.token);
  const cargaB = await cargarArchivoPiloto(b.token);
  const referenciaArchivo = new URL(carga.url).pathname;
  const rutaArchivo = referenciaArchivo.slice('/api'.length);
  const body = referencia => ({
    hora_recogida: '23:59',
    productos: [
      { id_producto: producto.id_producto, cantidad: 1, tamano: 'Grande' },
      { id_producto: bebida.id_producto, cantidad: 2 },
    ],
    pago: { tipo: 'Nequi', comprobante: referencia, monto_declarado: 10000 },
  });
  const pedido = (jwt, referencia, cabecera, status = 201, cuerpo = body(referencia)) =>
    peticion('/ventas', { jwt, body: cuerpo, status, cabecera, conCabeceras: true });
  const clave = randomUUID();
  const cabecera = { 'Idempotency-Key': clave };
  const [uno, dos] = await Promise.all([pedido(a.token, carga.url, cabecera), pedido(a.token, carga.url, cabecera)]);
  assert.deepEqual(uno.datos, dos.datos);
  assert.equal([uno, dos].filter(r => r.headers.get('idempotency-replayed') === 'true').length, 1);
  assert.equal(Number(uno.datos.monto), Number(producto.precio_grande) + 2 * Number(bebida.precio_venta));
  const ventaA = uno.datos.id_venta;
  await pedido(a.token, carga.url, cabecera, 409, { ...body(carga.url), pago: { ...body(carga.url).pago, monto_declarado: 12000 } });
  const ajena = await pedido(b.token, carga.url, cabecera, 404);
  assert.equal(ajena.datos.error.code, 'COMPROBANTE_NO_DISPONIBLE');
  const deB = await pedido(b.token, cargaB.url, cabecera);
  assert.notEqual(deB.datos.id_venta, ventaA);
  const otraCarga = await cargarArchivoPiloto(a.token);
  const otroPedido = await pedido(a.token, otraCarga.url);
  assert.notEqual(otroPedido.datos.id_venta, ventaA);

  // Descarta el cuerpo confirmado y repite la misma solicitud sin cabecera.
  const reintento = await fetchHttp(origenApi + '/ventas', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + a.token, 'Content-Type': 'application/json' },
    body: JSON.stringify(body(otraCarga.url)), signal: AbortSignal.timeout(5000),
  });
  assert.equal(reintento.status, 201);
  await reintento.body.cancel();
  const recuperado = await pedido(a.token, otraCarga.url);
  assert.equal(recuperado.headers.get('idempotency-replayed'), 'true');
  assert.deepEqual(recuperado.datos, otroPedido.datos);
  const pedidosA = await peticion('/ventas/mias', { jwt: a.token });
  assert.equal(pedidosA.length, pedidosPreviosA + 2);
  assert.equal(await contarPedidos(b.token), pedidosPreviosB + 1);
  assert.equal(pedidosA.filter(p => p.id_venta === ventaA || p.id_venta === otroPedido.datos.id_venta).length, 2);
  assert.equal(pedidosA.some(p => p.id_venta === deB.datos.id_venta), false);
  const reporte = await peticion('/ventas/mias/' + ventaA + '/pagos', { jwt: a.token });
  assert.equal(reporte.pagos[0].comprobante, referenciaArchivo);
  assert.equal(reporte.recibido, 0);
  await peticion('/ventas/mias/' + ventaA + '/pagos', { jwt: b.token, status: 404 });

  const archivo = (jwt, destino) => fetchHttp(origenApi + destino.slice('/api'.length), {
    headers: jwt ? { Authorization: 'Bearer ' + jwt } : {},
    signal: AbortSignal.timeout(5000),
  });
  await peticion(rutaArchivo, { status: 401 });
  await peticion(rutaArchivo, { jwt: b.token, status: 404 });
  const accesoA = await peticion(rutaArchivo, { jwt: a.token });
  const accesoPersonal = await peticion(rutaArchivo, { jwt: personal.token });
  await peticion(rutaArchivo, { jwt: admin.token });
  assert.equal(accesoA.vigencia_segundos, 120);
  assert.equal((await archivo(null, accesoA.url)).status, 401);
  const permisoDescarga = new URL(accesoA.url, 'http://127.0.0.1').searchParams.get('permiso');
  await peticion('/auth/me', { jwt: permisoDescarga, status: 401, code: 'TOKEN_INVALIDO' });
  assert.equal((await archivo(b.token, accesoA.url)).status, 404);
  assert.equal((await archivo(personal.token, accesoA.url)).status, 403);
  const descarga = await archivo(a.token, accesoA.url);
  assert.equal(descarga.status, 200);
  assert.equal(descarga.headers.get('cache-control'), 'private, no-store');
  assert.equal(descarga.headers.get('content-type'), 'application/pdf');
  assert.ok(Buffer.from(await descarga.arrayBuffer()).equals(pdfPiloto));
  await cambiarFixture(estado, 'quitar-permiso', database);
  try { assert.equal((await archivo(personal.token, accesoPersonal.url)).status, 404); }
  finally { await cambiarFixture(estado, 'restaurar-permiso', database); }

  const reloj = Date.now;
  Date.now = () => reloj() + (accesoA.vigencia_segundos + 1) * 1000;
  try {
    const vencida = await archivo(a.token, accesoA.url);
    assert.equal(vencida.status, 410);
    assert.equal((await vencida.json()).error.code, 'COMPROBANTE_ACCESO_VENCIDO');
    const renovada = await peticion(rutaArchivo, { jwt: a.token });
    assert.equal((await archivo(a.token, renovada.url)).status, 200);
  } finally { Date.now = reloj; }
  await cargarArchivoPiloto(a.token, { contenido: pdfPiloto.subarray(0, 12), status: 415 });
  await cargarArchivoPiloto(a.token, { contenido: Buffer.alloc(5 * 1024 * 1024 + 1), status: 413 });
  await pedido(a.token, 'https://example.test' + referenciaArchivo, undefined, 400);
  await pedido(a.token, carga.url, { 'Idempotency-Key': 'dos claves' }, 400);
  console.log('HTTP comprobantes e idempotencia: 200, 201, 400, 401, 403, 404, 409, 410, 413 y 415.');

  const correo = 'cliente-b-nuevo-3841@example.test';
  await peticion('/auth/perfil', { jwt: b.token, method: 'PUT', body: { telefono: '3110000000' } });
  await peticion('/auth/perfil', {
    jwt: b.token, method: 'PUT', body: { correo, telefono: '3110000000' },
    status: 409, code: 'CAMBIO_CORREO_VERIFICACION_REQUERIDA',
  });
  const solicitar = { jwt: b.token, body: { correo, contrasena: estado.claves['cliente-b'] } };
  const primero = await peticion('/auth/perfil/correo/solicitar', { ...solicitar, status: 202 });
  const segundo = await peticion('/auth/perfil/correo/solicitar', { ...solicitar, status: 202 });
  const mensaje = mensajes.findLast(m => m.to.includes(correo) && m.subject === 'Confirma tu nuevo correo en S.I.V.PRO');
  const codigo = mensaje?.text.match(/\b\d{6}\b/)?.[0];
  assert.ok(codigo, 'El proveedor simulado no recibió el desafío de cambio de correo.');
  const confirmar = (solicitud, codigo, status) => peticion('/auth/perfil/correo/confirmar', {
    jwt: b.token, body: { solicitud, codigo }, status,
  });
  await confirmar(primero.solicitud, codigo, 400);
  await confirmar(segundo.solicitud, codigo === '000000' ? '111111' : '000000', 400);
  await confirmar(segundo.solicitud, codigo, 204);
  await peticion('/auth/me', { jwt: b.token, status: 401, code: 'SESION_INVALIDADA' });
  await peticion(new URL(cargaB.url).pathname.slice('/api'.length), { jwt: b.token, status: 401, code: 'SESION_INVALIDADA' });
  const nuevoLogin = await peticion('/auth/login', { body: { correo, contrasena: estado.claves['cliente-b'] } });
  assert.equal(nuevoLogin.usuario.correo, correo);
  console.log('HTTP cambio de correo: 200 teléfono y nuevo ingreso; 202 solicitud; 204 confirmación; 400, 401 y 409 controles.');

  const leerPreparacion = () => conBase(estado, async client => {
    const { rows: [fila] } = await client.query(`
      SELECT o.id_orden_produccion, o.estado, i.tipo, i.stock_actual
        FROM tb_orden_produccion o JOIN tb_detalle_orden_produccion d USING (id_orden_produccion)
        JOIN tb_insumo i USING (id_insumo)
       WHERE o.tipo = 'Preparacion' AND i.nombre = 'Harina Piloto'
    `);
    return fila;
  }, database);
  const antes = await leerPreparacion();
  assert.equal(antes.tipo, 'Insumo');
  const { completarPreparacionAutomatica } = await import('../src/services/ordenesProduccion.service.js');
  await assert.rejects(completarPreparacionAutomatica(antes.id_orden_produccion), { statusCode: 409 });
  assert.deepEqual(await leerPreparacion(), antes);
  console.log('Harina Piloto: salida incompatible en el fixture. El 409 revierte el stock y deja la preparación en su estado anterior.');
}

async function verificarIntegraciones(estado) {
  const database = base + '_auth_prueba';
  await conBase(estado, () => {}, respaldo);
  await conBase(estado, client => client.query('CREATE DATABASE ' + database + ' TEMPLATE template0'), 'postgres');
  try {
    const url = new URL('postgresql://' + host + ':' + puertoPg + '/' + database);
    url.username = adminPg;
    url.password = estado.admin;
    const resultado = spawnSync(process.execPath, ['--test', 'tests/auth-session-invalidation.test.mjs'], {
      timeout: 100_000, windowsHide: true, stdio: 'inherit',
      env: {
        ...entornoPg(''), DATABASE_URL: url.href, SIVPRO_AUTH_TEST_CLUSTER: 'aislado-3841',
        DOTENV_CONFIG_QUIET: 'true', CLOUDINARY_CLOUD_NAME: marca, CLOUDINARY_API_KEY: 'fixture',
        CLOUDINARY_API_SECRET: 'fixture', MAIL_PROVIDER: 'smtp', MAIL_USER: '', MAIL_PASS: '',
        MAIL_APP_PASSWORD: '', RESEND_API_KEY: '', GEMINI_API_KEY: '', GOOGLE_SIGN_IN_ENABLED: 'false',
      },
    });
    if (resultado.error || resultado.status !== 0) throw new Error('Fallaron las integraciones PostgreSQL del piloto.');
  } finally {
    await conBase(estado, client => client.query('DROP DATABASE ' + database), 'postgres');
  }
}

async function verificarCopia(estado) {
  const database = base + '_verificacion';
  const puerto = 3003;
  await puertoLibre(puerto);
  await conBase(estado, () => {}, respaldo);
  await conBase(estado, cliente => cliente.query('CREATE DATABASE ' + database + ' TEMPLATE ' + respaldo), 'postgres');
  let cerrarApi;
  const correos = new Set();
  const mensajes = [];
  try {
    await conBase(estado, async client => {
      for (const nombre of ['023_cambio_correo_verificado.up.sql', '024_comprobantes_privados_checkout.up.sql']) {
        await client.query(readFileSync(new URL('../migrations/' + nombre, import.meta.url), 'utf8'));
      }
      await client.query('GRANT SELECT, INSERT, UPDATE, DELETE ON tb_comprobante_archivo TO ' + usuarioPg);
    }, database);
    cerrarApi = await servir(estado, { database, puerto, correos, mensajes });
    origenApi = 'http://' + host + ':' + puerto + '/api';
    await verificarLecturas(estado);
    await verificar(estado, database, correos);
    await verificarContratosPrivados(estado, database, mensajes);
  } finally {
    origenApi = 'http://' + host + ':' + puertoApi + '/api';
    if (cerrarApi) await cerrarApi();
    await conBase(estado, cliente => cliente.query('DROP DATABASE ' + database), 'postgres');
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
    else if (accion === 'homologar') await homologar(estado);
    else if (accion === 'verificar') await verificarCopia(estado);
    else if (accion === 'verificar-integraciones') await verificarIntegraciones(estado);
    else if (accion === 'verificar-lecturas') await verificarLecturas(estado);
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
    else throw new Error('Usa preparar, homologar, verificar, verificar-integraciones, verificar-lecturas, cuentas, clave, revocar, quitar-permiso, restaurar-permiso, vencer-contrato, restaurar-contrato, restaurar o detener.');
  }
} catch (error) {
  // Evita imprimir valores esperados/reales de comparaciones que pueden incluir credenciales.
  console.error(error.code === 'ERR_ASSERTION' ? 'Falló una validación del ensayo: ' + error.stack.split('\n').find(linea => linea.includes('piloto-seguridad.mjs')) : (error.code || error.message));
  process.exitCode = 1;
}

