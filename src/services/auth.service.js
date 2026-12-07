import bcrypt from 'bcryptjs';
import { createHash, randomInt } from 'node:crypto';
import { enviarCodigoCambioCorreo } from './mail.service.js';
import jwt from 'jsonwebtoken';
import AppError from '../errors/AppError.js';
import { query, transaction } from '../config/db.js';
import { contratoVigenteSql } from '../utils/contratacion.js';
import {
  generarTokenVerificacion,
  HORAS_VIGENCIA_VERIFICACION,
} from './verificacion.service.js';

const CREDENCIALES_INVALIDAS = 'Correo o contraseña incorrectos.';
const CUENTA_NO_ACTIVADA = 'Tu cuenta aún no está activada. Revisa tu correo.';
const SIN_BASE_DE_DATOS = 'No se pudo conectar con la base de datos.';
const DOCUMENTO_DUPLICADO = 'Este documento ya está registrado.';
const CORREO_DUPLICADO = 'Este correo ya está registrado.';
const REGISTRO_DUPLICADO = 'Este registro ya existe.';
const ERROR_INTERNO = 'Error interno del servidor.';
const normalizarNombre = (valor) => {
  const lower = new Set(['de', 'del', 'la', 'las', 'los', 'y', 'e']);
  return String(valor ?? '').trim().toLocaleLowerCase('es').split(/\s+/).filter(Boolean)
    .map((p, i) => i && lower.has(p) ? p : p.charAt(0).toLocaleUpperCase('es') + p.slice(1)).join(' ');
};

// La representación de la fila permite distinguir columnas ausentes de valores NULL.
const ESTADO_VINCULO_GOOGLE = `
  CASE
    WHEN NOT (to_jsonb(u) ?& ARRAY['firebase_uid', 'google_subject']) THEN NULL
    WHEN to_jsonb(u)->>'firebase_uid' IS NULL AND to_jsonb(u)->>'google_subject' IS NULL THEN FALSE
    WHEN to_jsonb(u)->>'firebase_uid' IS NOT NULL AND to_jsonb(u)->>'google_subject' IS NOT NULL THEN TRUE
  END AS google_vinculado
`;

const CONSULTA_LOGIN = `
  SELECT u.id_usuario, u.tipo_documento, u.nombre, u.correo, u.telefono,
         u.contrasena, u.estado, u.id_rol, u.token_activacion, u.token_version,
         r.nombre AS rol, r.estado AS rol_estado, ${ESTADO_VINCULO_GOOGLE}
  FROM tb_usuarios u
  JOIN tb_roles r ON r.id_rol = u.id_rol
  WHERE LOWER(BTRIM(u.correo)) = LOWER(BTRIM($1))
  LIMIT 2
`;

const CONSULTA_POR_ID = `
  SELECT u.id_usuario, u.tipo_documento, u.nombre, u.correo, u.telefono,
         u.estado, u.id_rol,
         r.nombre AS rol, r.estado AS rol_estado, ${ESTADO_VINCULO_GOOGLE}
  FROM tb_usuarios u
  JOIN tb_roles r ON r.id_rol = u.id_rol
  WHERE u.id_usuario = $1
`;

const CONSULTA_CUENTA_GOOGLE = `
  SELECT u.id_usuario, u.tipo_documento, u.nombre, u.correo, u.telefono,
         u.contrasena, u.estado, u.id_rol, u.token_activacion, u.token_version,
         u.firebase_uid, u.google_subject,
         r.nombre AS rol, r.estado AS rol_estado, ${ESTADO_VINCULO_GOOGLE}
    FROM tb_usuarios u
    JOIN tb_roles r ON r.id_rol = u.id_rol
`;

const CONSULTA_ESQUEMA_GOOGLE = `
  SELECT (
    (SELECT count(*) FROM pg_catalog.pg_attribute a
      WHERE a.attrelid = t.oid AND a.attnum > 0 AND NOT a.attisdropped
        AND a.attname IN ('firebase_uid', 'google_subject')
        AND a.atttypid = 'pg_catalog.text'::regtype AND NOT a.attnotnull) = 2
    AND
    (SELECT count(*) FROM pg_catalog.pg_constraint c
      WHERE c.conrelid = t.oid AND c.convalidated
        AND ((c.contype = 'u' AND NOT c.condeferrable AND c.conname IN (
          'tb_usuarios_firebase_uid_key', 'tb_usuarios_google_subject_key'
        )) OR (c.contype = 'c' AND c.conname = 'ck_usuarios_identidad_google_completa'))) = 3
  ) AS esquema_google_preparado
  FROM pg_catalog.pg_class t
  WHERE t.oid = to_regclass('public.tb_usuarios') AND t.oid = to_regclass('tb_usuarios')
`;

export function accesoEfectivoSql({ filtroCuentas = '', parametroSuper }) {
  return `empleados_vigentes AS (
      SELECT e.id_usuario, ce.id_contrato
      FROM tb_empleado e
      JOIN tb_contratacion_empleado ce ON ce.id_empleado = e.id_empleado AND ${contratoVigenteSql('ce')}
      WHERE e.estado
    ),
    cuentas AS (
      SELECT u.id_usuario, u.token_version, CASE
        WHEN lower(btrim(r.nombre)) = 'empleado'
          AND u.id_usuario::text <> ${parametroSuper}
          AND EXISTS (SELECT 1 FROM tb_empleado e WHERE e.id_usuario = u.id_usuario)
          AND NOT EXISTS (SELECT 1 FROM empleados_vigentes e WHERE e.id_usuario = u.id_usuario)
        THEN (SELECT id_rol FROM tb_roles WHERE lower(btrim(nombre)) = 'cliente' AND estado LIMIT 1)
        ELSE u.id_rol END AS id_rol_efectivo
      FROM tb_usuarios u JOIN tb_roles r ON r.id_rol = u.id_rol AND r.estado
      WHERE u.estado ${filtroCuentas}
    ), asignaciones AS (
      SELECT id_usuario, id_rol_efectivo AS id_rol FROM cuentas
      UNION
      SELECT c.id_usuario, er.id_rol FROM cuentas c
      JOIN empleados_vigentes e ON e.id_usuario = c.id_usuario
      JOIN tb_empleado_roles er ON er.id_contrato = e.id_contrato
      JOIN tb_roles r ON r.id_rol = er.id_rol AND r.estado
    )`;
}

const PERMISOS_ROL_BASE = `
  SELECT p.modulo, p.nombre AS permiso, pr.nombre AS privilegio
  FROM tb_roles_permiso rp
  JOIN tb_permisos p ON p.id_permiso = rp.id_permiso AND p.estado = TRUE
  JOIN tb_privilegio pr ON pr.id_privilegio = rp.id_privilegio
  WHERE rp.id_rol = $1
`;

const PERMISOS_ROLES_EXTRA = `
  SELECT p.modulo, p.nombre AS permiso, pr.nombre AS privilegio
  FROM tb_empleado e
  JOIN tb_contratacion_empleado ce ON ce.id_empleado = e.id_empleado AND ${contratoVigenteSql('ce')}
  JOIN tb_empleado_roles er ON er.id_contrato = ce.id_contrato
  JOIN tb_roles r ON r.id_rol = er.id_rol AND r.estado = TRUE
  JOIN tb_roles_permiso rp ON rp.id_rol = er.id_rol
  JOIN tb_permisos p ON p.id_permiso = rp.id_permiso AND p.estado = TRUE
  JOIN tb_privilegio pr ON pr.id_privilegio = rp.id_privilegio
  WHERE e.id_usuario = $1 AND e.estado = TRUE
`;

async function consultar(sql, params, client) {
  try {
    return await (client ? client.query(sql, params) : query(sql, params));
  } catch (error) {
    console.error('Error de base de datos:', error.code);
    throw new AppError(SIN_BASE_DE_DATOS, 503);
  }
}

/**
 * Rol base con el que realmente entra la cuenta. Un empleado cuya ficha está
 * inactiva, o que no tiene una contratación vigente, conserva su cuenta pero
 * pierde el panel: entra como Cliente. No se escribe nada en tb_usuarios; al
 * reactivarlo o contratarlo de nuevo recupera todo. El super administrador
 * nunca se evalúa. Una cuenta con rol Empleado SIN ficha en tb_empleado no se toca.
 */
export async function rolBaseEfectivo(idRol, idUsuario, client) {
  const { rows } = await consultar(
    `SELECT r.id_rol, r.nombre,
            (LOWER(TRIM(r.nombre)) = 'empleado') AS es_empleado,
            EXISTS (SELECT 1 FROM tb_empleado e WHERE e.id_usuario = $2) AS tiene_ficha,
            EXISTS (
              SELECT 1 FROM tb_empleado e
              JOIN tb_contratacion_empleado ce ON ce.id_empleado = e.id_empleado AND ${contratoVigenteSql('ce')}
              WHERE e.id_usuario = $2 AND e.estado = TRUE
            ) AS activo
       FROM tb_roles r
      WHERE r.id_rol = $1`,
    [idRol, idUsuario], client
  );
  const actual = rows[0];
  const superAdminId = String(process.env.SUPER_ADMIN_ID || '').trim();
  const esSuperAdmin = Boolean(superAdminId) && String(idUsuario) === superAdminId;
  if (!actual || !actual.es_empleado || !actual.tiene_ficha || actual.activo || esSuperAdmin) {
    return { id_rol: idRol, nombre: actual?.nombre };
  }
  const { rows: cliente } = await consultar(
    "SELECT id_rol, nombre FROM tb_roles WHERE LOWER(TRIM(nombre)) = 'cliente' AND estado = TRUE",
    [], client
  );
  return cliente[0] ?? { id_rol: null, nombre: 'Cliente' };
}

export async function obtenerPermisos(idRolCuenta, idUsuario, rolBase, client) {
  const { id_rol: idRol } = rolBase ?? (await rolBaseEfectivo(idRolCuenta, idUsuario, client));
  const [base, extra] = await Promise.all([
    consultar(PERMISOS_ROL_BASE, [idRol], client),
    consultar(PERMISOS_ROLES_EXTRA, [idUsuario], client),
  ]);

  const permisos = new Map();

  for (const fila of [...base.rows, ...extra.rows]) {
    const clave = `${fila.modulo}|${fila.permiso}`;
    if (!permisos.has(clave)) {
      permisos.set(clave, {
        modulo: fila.modulo,
        nombre: fila.permiso,
        privilegios: [],
      });
    }
    const permiso = permisos.get(clave);
    if (!permiso.privilegios.includes(fila.privilegio)) {
      permiso.privilegios.push(fila.privilegio);
    }
  }

  return [...permisos.values()];
}

export async function obtenerPermisosDeRol(idRol) {
  const { rows } = await consultar(PERMISOS_ROL_BASE, [idRol]);
  const permisos = new Map();
  for (const fila of rows) {
    const clave = `${fila.modulo}|${fila.permiso}`;
    if (!permisos.has(clave)) {
      permisos.set(clave, { modulo: fila.modulo, nombre: fila.permiso, privilegios: [] });
    }
    const permiso = permisos.get(clave);
    if (!permiso.privilegios.includes(fila.privilegio)) permiso.privilegios.push(fila.privilegio);
  }
  return [...permisos.values()];
}

async function obtenerRolesAsignados(idRolCuenta, idUsuario, rolBase) {
  const { id_rol: idRol } = rolBase ?? (await rolBaseEfectivo(idRolCuenta, idUsuario));
  const { rows: extras } = await consultar(`
    SELECT DISTINCT r.id_rol, r.nombre
    FROM tb_empleado e
    JOIN tb_contratacion_empleado ce ON ce.id_empleado = e.id_empleado AND ${contratoVigenteSql('ce')}
    JOIN tb_empleado_roles er ON er.id_contrato = ce.id_contrato
    JOIN tb_roles r ON r.id_rol = er.id_rol AND r.estado = TRUE
    WHERE e.id_usuario = $1 AND e.estado = TRUE
    ORDER BY r.id_rol
  `, [idUsuario]);
  const { rows: principal } = await consultar(
    'SELECT id_rol, nombre FROM tb_roles WHERE id_rol = $1 AND estado = TRUE',
    [idRol],
  );
  const roles = new Map();
  if (principal[0]) roles.set(String(principal[0].id_rol), principal[0]);
  for (const rol of extras) roles.set(String(rol.id_rol), rol);
  return Promise.all([...roles.values()].map(async rol => ({
    id: rol.id_rol,
    nombre: rol.nombre,
    permisos: await obtenerPermisosDeRol(rol.id_rol),
  })));
}

function armarUsuario(datos, permisos, roles) {
  const superAdminId = String(process.env.SUPER_ADMIN_ID || '').trim();
  return {
    id: datos.id_usuario,
    nombre: datos.nombre,
    correo: datos.correo,
    // El número de documento ES el id de usuario (así lo crea el registro).
    numeroDocumento: String(datos.id_usuario),
    tipoDocumento: datos.tipo_documento ?? '',
    telefono: datos.telefono ?? '',
    rol: datos.rol,
    esSuperAdmin: Boolean(superAdminId) && String(datos.id_usuario) === superAdminId,
    ...(typeof datos.google_vinculado === 'boolean' && { googleVinculado: datos.google_vinculado }),
    permisos,
    roles,
  };
}

export async function login(correo, contrasena) {
  const { rows } = await consultar(CONSULTA_LOGIN, [correo]);
  const usuario = rows[0];

  if (rows.length !== 1) {
    throw new AppError(CREDENCIALES_INVALIDAS, 401);
  }

  // Invitación pendiente: la cuenta existe pero su contraseña todavía no está
  // creada; el empleado debe activarla desde el correo.
  if (usuario.token_activacion) {
    throw new AppError(CUENTA_NO_ACTIVADA, 403);
  }

  if (!usuario.estado || !usuario.rol_estado || !usuario.contrasena) {
    throw new AppError(CREDENCIALES_INVALIDAS, 401);
  }

  let coincide = false;
  try {
    coincide = await bcrypt.compare(contrasena, usuario.contrasena);
  } catch (error) {
    coincide = false;
  }

  if (!coincide) {
    throw new AppError(CREDENCIALES_INVALIDAS, 401);
  }

  return crearSesion(usuario, 'contrasena');
}

async function crearSesion(usuario, origen) {
  const rolBase = await rolBaseEfectivo(usuario.id_rol, usuario.id_usuario);
  const [permisos, roles] = await Promise.all([
    obtenerPermisos(usuario.id_rol, usuario.id_usuario, rolBase),
    obtenerRolesAsignados(usuario.id_rol, usuario.id_usuario, rolBase),
  ]);
  const rol = rolBase.nombre ?? usuario.rol;
  const token = jwt.sign(
    { sub: usuario.id_usuario, rol, tv: usuario.token_version ?? 0, origen },
    process.env.JWT_SECRET,
    {
      algorithm: 'HS256',
      expiresIn: process.env.JWT_EXPIRES_IN || '8h',
    }
  );

  return {
    token,
    usuario: armarUsuario({ ...usuario, rol }, permisos, roles),
  };
}

function cuentaHabilitadaParaGoogle(usuario) {
  return Boolean(usuario?.estado && usuario.rol_estado && !usuario.token_activacion && usuario.contrasena);
}

function conflictoIdentidadGoogle() {
  return new AppError('No se pudo vincular la identidad de Google.', 409, 'GOOGLE_VINCULO_EN_CONFLICTO');
}

function identidadGoogleNoDisponible() {
  return new AppError('No se pudo completar la autenticación.', 503, 'AUTENTICACION_NO_DISPONIBLE');
}

async function operarIdentidadGoogle(operacion) {
  try {
    return await operacion();
  } catch (error) {
    if (error instanceof AppError && error.statusCode !== 503) throw error;
    if (error?.code === '23505' && (
      error.constraint === 'tb_usuarios_firebase_uid_key' ||
      error.constraint === 'tb_usuarios_google_subject_key'
    )) {
      throw conflictoIdentidadGoogle();
    }
    throw identidadGoogleNoDisponible();
  }
}

export async function comprobarEsquemaGoogle() {
  const { rows: [esquema] } = await operarIdentidadGoogle(() => query(CONSULTA_ESQUEMA_GOOGLE));
  if (esquema?.esquema_google_preparado !== true) throw identidadGoogleNoDisponible();
}

/** Por qué no entra una identidad de Google YA verificada. El correo es de quien
 *  llama, así que puede saber el estado de su propia cuenta. */
async function rechazoLoginGoogle({ firebaseUid, googleSubject, correo }) {
  const noHabilitado = () => new AppError('El acceso con Google no está habilitado para esta identidad.', 403, 'ACCESO_GOOGLE_NO_HABILITADO');
  const { rows } = await query(
    `${CONSULTA_CUENTA_GOOGLE} WHERE LOWER(BTRIM(u.correo)) = LOWER(BTRIM($1)) LIMIT 2`,
    [correo]
  );
  const [cuenta] = rows;
  if (rows.length > 1 || (cuenta && (!cuenta.estado || !cuenta.rol_estado))) return noHabilitado();

  const vinculoPropio = cuenta?.firebase_uid === firebaseUid && cuenta?.google_subject === googleSubject;
  if (!vinculoPropio) {
    // La cuenta tiene otro vínculo, o esta identidad ya pertenece a otra cuenta:
    // ni registrarse ni vincular funcionaría.
    if (cuenta && (cuenta.firebase_uid !== null || cuenta.google_subject !== null)) return noHabilitado();
    const { rows: enUso } = await query(CONSULTA_IDENTIDAD_GOOGLE_EXISTE, [firebaseUid, googleSubject]);
    if (enUso.length) return noHabilitado();
  }

  if (!cuenta) {
    return new AppError('No hay una cuenta registrada con este correo.', 403, 'GOOGLE_CUENTA_NO_REGISTRADA');
  }
  if (cuenta.token_activacion) {
    return new AppError(CUENTA_NO_ACTIVADA, 403, 'CUENTA_PENDIENTE_ACTIVACION');
  }
  if (vinculoPropio || !cuenta.contrasena) return noHabilitado();
  return new AppError(
    'Tu cuenta aún no está vinculada a Google. Inicia sesión con tu contraseña y vincúlala desde tu perfil.',
    403,
    'GOOGLE_CUENTA_SIN_VINCULAR'
  );
}

export function loginGoogle(identidad) {
  const { firebaseUid, googleSubject, correo } = identidad;
  return operarIdentidadGoogle(async () => {
    const { rows: [usuario] } = await query(
      `${CONSULTA_CUENTA_GOOGLE} WHERE u.firebase_uid = $1 AND u.google_subject = $2`,
      [firebaseUid, googleSubject]
    );
    if (!cuentaHabilitadaParaGoogle(usuario) || usuario.correo?.trim().toLowerCase() !== correo) {
      throw await rechazoLoginGoogle(identidad);
    }
    // El JWT conserva la versión leída junto al vínculo. Una desvinculación
    // concurrente incrementa esa versión e impide usar la sesión resultante.
    return crearSesion(usuario, 'google');
  });
}

function confirmacionLocalRechazada() {
  return new AppError('No se pudo confirmar la identidad de SIVPRO.', 403, 'CONFIRMACION_LOCAL_RECHAZADA');
}

export async function revocarSesionesUsuario(idUsuario, version, contrasena) {
  const { rows: [usuario] } = await consultar(
    `SELECT u.contrasena, u.token_version
       FROM tb_usuarios u JOIN tb_roles r ON r.id_rol = u.id_rol
      WHERE u.id_usuario = $1 AND u.estado AND r.estado AND u.token_activacion IS NULL`,
    [idUsuario]
  );
  if (!usuario || Number(usuario.token_version) !== version) {
    throw new AppError('La sesión ya no es válida. Inicia sesión nuevamente.', 401, 'SESION_INVALIDADA');
  }
  if (!usuario.contrasena || !(await bcrypt.compare(contrasena, usuario.contrasena))) {
    throw confirmacionLocalRechazada();
  }
  const resultado = await consultar(
    `UPDATE tb_usuarios u SET token_version = token_version + 1,
        codigo_recuperacion = NULL, codigo_expira = NULL
      WHERE u.id_usuario = $1 AND u.token_version = $2 AND u.contrasena = $3
        AND u.estado AND u.token_activacion IS NULL
        AND EXISTS (SELECT 1 FROM tb_roles r WHERE r.id_rol = u.id_rol AND r.estado)`,
    [idUsuario, version, usuario.contrasena]
  );
  if (resultado.rowCount !== 1) {
    throw new AppError('La sesión ya no es válida. Inicia sesión nuevamente.', 401, 'SESION_INVALIDADA');
  }
}

async function cambiarVinculoGoogle(idUsuario, version, contrasena, identidad) {
  return operarIdentidadGoogle(async () => {
    const consulta = `${CONSULTA_CUENTA_GOOGLE} WHERE u.id_usuario = $1`;
    const { rows: [anterior] } = await query(consulta, [idUsuario]);
    if (
      !cuentaHabilitadaParaGoogle(anterior) ||
      anterior.token_version !== version ||
      !(await bcrypt.compare(contrasena, anterior.contrasena))
    ) {
      throw confirmacionLocalRechazada();
    }

    await transaction(async (client) => {
      const { rows: [usuario] } = await client.query(
        `${consulta} FOR UPDATE OF u FOR SHARE OF r`,
        [idUsuario]
      );
      if (
        !cuentaHabilitadaParaGoogle(usuario) ||
        usuario.contrasena !== anterior.contrasena ||
        usuario.token_version !== version
      ) {
        throw confirmacionLocalRechazada();
      }

      if (!identidad) {
        await client.query(
          `UPDATE tb_usuarios
              SET firebase_uid = NULL, google_subject = NULL, token_version = token_version + 1
            WHERE id_usuario = $1`,
          [idUsuario]
        );
        return;
      }

      const { correo, firebaseUid, googleSubject } = identidad;
      if (usuario.correo?.trim().toLowerCase() !== correo) {
        throw new AppError('El acceso con Google no está habilitado para esta identidad.', 403, 'ACCESO_GOOGLE_NO_HABILITADO');
      }
      if (usuario.firebase_uid === firebaseUid && usuario.google_subject === googleSubject) return;
      if (usuario.firebase_uid !== null || usuario.google_subject !== null) {
        throw conflictoIdentidadGoogle();
      }

      await client.query(
        'UPDATE tb_usuarios SET firebase_uid = $1, google_subject = $2 WHERE id_usuario = $3',
        [firebaseUid, googleSubject, idUsuario]
      );
    });
  });
}

export function vincularGoogle(idUsuario, version, contrasena, identidad) {
  return cambiarVinculoGoogle(idUsuario, version, contrasena, identidad);
}

export function desvincularGoogle(idUsuario, version, contrasena) {
  return cambiarVinculoGoogle(idUsuario, version, contrasena, null);
}

export async function obtenerUsuarioPorId(idUsuario) {
  const { rows } = await consultar(CONSULTA_POR_ID, [idUsuario]);
  const usuario = rows[0];

  if (!usuario || !usuario.estado || !usuario.rol_estado) {
    throw new AppError('No autorizado.', 401);
  }

  const rolBase = await rolBaseEfectivo(usuario.id_rol, usuario.id_usuario);
  const [permisos, roles] = await Promise.all([
    obtenerPermisos(usuario.id_rol, usuario.id_usuario, rolBase),
    obtenerRolesAsignados(usuario.id_rol, usuario.id_usuario, rolBase),
  ]);
  usuario.rol = rolBase.nombre ?? usuario.rol;
  return armarUsuario(usuario, permisos, roles);
}

const CONSULTA_CORREO_DE_OTRO = `
  SELECT 1 FROM tb_usuarios WHERE LOWER(BTRIM(correo)) = LOWER(BTRIM($1)) AND id_usuario <> $2
`;

const CAMBIO_CORREO_REQUERIDO = 'CAMBIO_CORREO_VERIFICACION_REQUERIDA';
const MINUTOS_CAMBIO_CORREO = 15;
const MAX_INTENTOS_CAMBIO_CORREO = 5;
const solicitudCambioCorreo = hash => createHash('sha256').update(hash).digest('hex');
const CONSULTA_CAMBIO_CORREO = `
  SELECT u.correo, u.contrasena, u.token_version, u.correo_pendiente,
         u.correo_pendiente_hash, u.correo_pendiente_intentos,
         u.correo_pendiente_version, u.correo_pendiente_vence > clock_timestamp() AS vigente,
         (to_jsonb(u)->>'firebase_uid' IS NOT NULL OR to_jsonb(u)->>'google_subject' IS NOT NULL) AS google
    FROM tb_usuarios u JOIN tb_roles r ON r.id_rol = u.id_rol
   WHERE u.id_usuario = $1 AND u.estado AND r.estado AND u.token_activacion IS NULL
   FOR UPDATE OF u
`;
const BORRAR_CAMBIO_CORREO = `
  correo_pendiente = NULL, correo_pendiente_hash = NULL, correo_pendiente_vence = NULL,
  correo_pendiente_version = NULL, correo_pendiente_intentos = 0
`;

export async function actualizarPerfilUsuario(idUsuario, correo, telefono) {
  const { rowCount } = await query(`
    UPDATE tb_usuarios SET telefono = $2
     WHERE id_usuario = $3 AND ($1::text IS NULL OR lower(btrim(correo)) = $1)
  `, [correo, telefono, idUsuario]);
  if (!rowCount) {
    throw new AppError('Para cambiar el correo, verifica la nueva dirección.', 409, CAMBIO_CORREO_REQUERIDO);
  }
  return obtenerUsuarioPorId(idUsuario);
}

async function bloquearCuentaCambioCorreo(client, idUsuario, version) {
  const { rows: [cuenta] } = await client.query(CONSULTA_CAMBIO_CORREO, [idUsuario]);
  if (!cuenta || Number(cuenta.token_version) !== version) {
    throw new AppError('La sesión ya no es válida.', 401, 'SESION_INVALIDADA');
  }
  if (cuenta.google) {
    throw new AppError('Desvincula Google antes de cambiar el correo.', 409, 'CAMBIO_CORREO_GOOGLE_VINCULADO');
  }
  return cuenta;
}

async function comprobarCorreoDisponible(client, correo, idUsuario) {
  const { rows } = await client.query(CONSULTA_CORREO_DE_OTRO, [correo, idUsuario]);
  if (rows.length) throw new AppError(CORREO_DUPLICADO, 409, 'CORREO_DUPLICADO');
}

export async function solicitarCambioCorreo(idUsuario, version, { correo, contrasena }) {
  const codigo = String(randomInt(1_000_000)).padStart(6, '0');
  const hash = await bcrypt.hash(codigo, 10);
  await transaction(async client => {
    const cuenta = await bloquearCuentaCambioCorreo(client, idUsuario, version);
    if (!cuenta.contrasena || !await bcrypt.compare(contrasena, cuenta.contrasena)) {
      throw new AppError('La contraseña actual es incorrecta.', 403, 'CONTRASENA_ACTUAL_INVALIDA');
    }
    if (cuenta.correo?.trim().toLowerCase() === correo) {
      throw new AppError('Ingresa un correo diferente al actual.', 400, 'CORREO_SIN_CAMBIOS');
    }
    await comprobarCorreoDisponible(client, correo, idUsuario);
    await client.query(`
      UPDATE tb_usuarios SET correo_pendiente = $2, correo_pendiente_hash = $3,
        correo_pendiente_vence = clock_timestamp() + $4::int * interval '1 minute',
        correo_pendiente_version = token_version, correo_pendiente_intentos = 0
       WHERE id_usuario = $1
    `, [idUsuario, correo, hash, MINUTOS_CAMBIO_CORREO]);
  });
  if (!await enviarCodigoCambioCorreo(correo, codigo, MINUTOS_CAMBIO_CORREO)) {
    await query(`UPDATE tb_usuarios SET ${BORRAR_CAMBIO_CORREO}
                WHERE id_usuario = $1 AND correo_pendiente_hash = $2`, [idUsuario, hash]);
    throw new AppError('No se pudo enviar el código. Solicítalo de nuevo.', 503, 'CAMBIO_CORREO_ENVIO_FALLIDO');
  }
  return { solicitud: solicitudCambioCorreo(hash), minutos_vigencia: MINUTOS_CAMBIO_CORREO };
}

export async function confirmarCambioCorreo(idUsuario, version, { solicitud, codigo }) {
  let resultado;
  try {
    resultado = await transaction(async client => {
      const cuenta = await bloquearCuentaCambioCorreo(client, idUsuario, version);
      if (!cuenta.vigente || cuenta.correo_pendiente_version !== version ||
          solicitudCambioCorreo(cuenta.correo_pendiente_hash) !== solicitud) return 'invalido';
      if (cuenta.correo_pendiente_intentos >= MAX_INTENTOS_CAMBIO_CORREO) return 'agotado';
      if (!await bcrypt.compare(codigo, cuenta.correo_pendiente_hash)) {
        const { rows: [actualizada] } = await client.query(`
          UPDATE tb_usuarios SET correo_pendiente_intentos = correo_pendiente_intentos + 1
           WHERE id_usuario = $1 RETURNING correo_pendiente_intentos
        `, [idUsuario]);
        return actualizada.correo_pendiente_intentos >= MAX_INTENTOS_CAMBIO_CORREO ? 'agotado' : 'invalido';
      }
      await comprobarCorreoDisponible(client, cuenta.correo_pendiente, idUsuario);
      const { rowCount } = await client.query(`
        UPDATE tb_usuarios SET correo = correo_pendiente, ${BORRAR_CAMBIO_CORREO},
          codigo_recuperacion = NULL, codigo_expira = NULL, token_version = token_version + 1
         WHERE id_usuario = $1 AND correo_pendiente_vence > clock_timestamp()
      `, [idUsuario]);
      return rowCount ? 'confirmado' : 'invalido';
    });
  } catch (error) {
    if (esCorreoDuplicado(error)) throw new AppError(CORREO_DUPLICADO, 409, 'CORREO_DUPLICADO');
    throw error;
  }
  if (resultado === 'invalido') {
    throw new AppError('El código es incorrecto o venció.', 400, 'CAMBIO_CORREO_CODIGO_INVALIDO');
  }
  if (resultado === 'agotado') {
    throw new AppError('Demasiados intentos. Solicita un código nuevo.', 429, 'CAMBIO_CORREO_INTENTOS_AGOTADOS');
  }
}

const CONSULTA_DOCUMENTO_EXISTE = `
  SELECT 1 FROM tb_usuarios WHERE id_usuario = $1
`;

const CONSULTA_CORREO_EXISTE = `
  SELECT 1 FROM tb_usuarios WHERE LOWER(BTRIM(correo)) = LOWER(BTRIM($1))
`;


const CONSULTA_ROL_CLIENTE = `
  SELECT id_rol FROM tb_roles WHERE nombre = 'Cliente'
`;

// La cuenta nace PENDIENTE de verificar el correo: hash del token y su
// vencimiento en las columnas de activación (el login la bloquea mientras
// token_activacion exista).
const INSERT_USUARIO = `
  INSERT INTO tb_usuarios (id_usuario, tipo_documento, nombre, correo, contrasena, telefono, id_rol,
                           token_activacion, token_activacion_expira)
  VALUES ($1, $2, $3, $4, $5, $6, $7, $8, NOW() + ($9::int * INTERVAL '1 hour'))
`;

const INSERT_CLIENTE = `
  INSERT INTO tb_cliente (id_usuario) VALUES ($1)
`;

function esCorreoDuplicado(error) {
  return error.code === '23505' && ['tb_usuarios_correo_key', 'ux_usuarios_correo_normalizado'].includes(error.constraint);
}

function mapearErrorDeBase(error) {
  if (error instanceof AppError) {
    return error;
  }

  if (error.code === '23505') {
    console.error('Error de base de datos:', error.code, error.constraint);

    if (esCorreoDuplicado(error)) {
      return new AppError(CORREO_DUPLICADO, 409);
    }

    if (
      error.constraint === 'tb_usuarios_pkey' ||
      error.constraint === 'tb_cliente_id_usuario_key'
    ) {
      return new AppError(DOCUMENTO_DUPLICADO, 409);
    }

    return new AppError(REGISTRO_DUPLICADO, 409);
  }

  console.error('Error de base de datos:', error.code);
  return new AppError(SIN_BASE_DE_DATOS, 503);
}

export async function registrarCliente(datos) {
  const { tipoDocumento, numeroDocumento, nombre, correo, telefono, contrasena } =
    datos;

  const documento = await consultar(CONSULTA_DOCUMENTO_EXISTE, [numeroDocumento]);
  if (documento.rows.length > 0) {
    throw new AppError(DOCUMENTO_DUPLICADO, 409);
  }

  const duplicado = await consultar(CONSULTA_CORREO_EXISTE, [correo]);
  if (duplicado.rows.length > 0) {
    throw new AppError(CORREO_DUPLICADO, 409);
  }

  const rol = await consultar(CONSULTA_ROL_CLIENTE, []);
  const rolCliente = rol.rows[0];
  if (!rolCliente) {
    console.log('Falta el rol Cliente en tb_roles');
    throw new AppError(ERROR_INTERNO, 500);
  }

  const hash = await bcrypt.hash(contrasena, 10);
  const verificacion = generarTokenVerificacion();

  try {
    await transaction(async (client) => {
      await client.query(INSERT_USUARIO, [
        numeroDocumento,
        tipoDocumento,
        normalizarNombre(nombre),
        correo,
        hash,
        telefono,
        rolCliente.id_rol,
        verificacion.hash,
        HORAS_VIGENCIA_VERIFICACION,
      ]);
      await client.query(INSERT_CLIENTE, [numeroDocumento]);
    });
  } catch (error) {
    throw mapearErrorDeBase(error);
  }

  // `verificacion` (token en claro) es solo para el correo: el controlador
  // nunca lo incluye en la respuesta HTTP.
  return {
    usuario: {
      id: numeroDocumento,
      nombre: normalizarNombre(nombre),
      correo,
      rol: 'Cliente',
    },
    verificacion: { token: verificacion.token, vencimiento: verificacion.vencimiento },
  };
}

// Google ya verificó el correo: la cuenta nace activada (sin token_activacion).
const INSERT_USUARIO_GOOGLE = `
  INSERT INTO tb_usuarios (id_usuario, tipo_documento, nombre, correo, contrasena, telefono, id_rol,
                           firebase_uid, google_subject)
  VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
`;

const CONSULTA_IDENTIDAD_GOOGLE_EXISTE = `
  SELECT 1 FROM tb_usuarios WHERE firebase_uid = $1 OR google_subject = $2
`;

export function registrarClienteGoogle(datos, { firebaseUid, googleSubject, correo }) {
  const { tipoDocumento, numeroDocumento, nombre, telefono, contrasena } = datos;
  const correoDuplicado = () => new AppError(CORREO_DUPLICADO, 409, 'CORREO_DUPLICADO');
  const documentoDuplicado = () => new AppError(DOCUMENTO_DUPLICADO, 409, 'DOCUMENTO_DUPLICADO');

  return operarIdentidadGoogle(async () => {
    const hash = await bcrypt.hash(contrasena, 10);
    let usuario;
    try {
      usuario = await transaction(async (client) => {
        if ((await client.query(CONSULTA_CORREO_EXISTE, [correo])).rows.length) {
          throw correoDuplicado();
        }
        if ((await client.query(CONSULTA_IDENTIDAD_GOOGLE_EXISTE, [firebaseUid, googleSubject])).rows.length) {
          throw conflictoIdentidadGoogle();
        }
        if ((await client.query(CONSULTA_DOCUMENTO_EXISTE, [numeroDocumento])).rows.length) {
          throw documentoDuplicado();
        }
        const { rows: [rolCliente] } = await client.query(CONSULTA_ROL_CLIENTE, []);
        if (!rolCliente) {
          console.log('Falta el rol Cliente en tb_roles');
          throw new AppError(ERROR_INTERNO, 500);
        }

        await client.query(INSERT_USUARIO_GOOGLE, [
          numeroDocumento,
          tipoDocumento,
          normalizarNombre(nombre),
          correo,
          hash,
          telefono,
          rolCliente.id_rol,
          firebaseUid,
          googleSubject,
        ]);
        await client.query(INSERT_CLIENTE, [numeroDocumento]);

        const { rows: [creado] } = await client.query(
          `${CONSULTA_CUENTA_GOOGLE} WHERE u.id_usuario = $1`,
          [numeroDocumento]
        );
        // Con el rol Cliente deshabilitado no se deja una cuenta que no podría entrar.
        if (!cuentaHabilitadaParaGoogle(creado)) {
          throw new AppError('El acceso con Google no está habilitado para esta identidad.', 403, 'ACCESO_GOOGLE_NO_HABILITADO');
        }
        return creado;
      });
    } catch (error) {
      // Registros simultáneos: las restricciones UNIQUE deciden quién gana. Las de
      // firebase_uid y google_subject las traduce operarIdentidadGoogle.
      if (esCorreoDuplicado(error)) throw correoDuplicado();
      if (error.code === '23505' &&
          ['tb_usuarios_pkey', 'tb_cliente_id_usuario_key'].includes(error.constraint)) {
        throw documentoDuplicado();
      }
      throw error;
    }
    return crearSesion(usuario, 'google');
  });
}
