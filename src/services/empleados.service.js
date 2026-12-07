import bcrypt from 'bcryptjs';
import crypto from 'node:crypto';
import AppError from '../errors/AppError.js';
import { query, transaction } from '../config/db.js';
import { CUENTA_ACTIVA, ES_EMPLEADO } from './activacion.service.js';
import { contratoAbiertoSql, contratoVigenteSql } from '../utils/contratacion.js';
import { fechaHoraBogota } from '../utils/produccion.js';
import { enviarAvisoIngresoEquipo, enviarInvitacionEmpleado } from './mail.service.js';
import {
  autorizarGestionAccesos, bloquearGobiernoAccesos, comprobarDelegacionCuenta,
  comprobarDelegacionRoles, medirContinuidadAdministrativa, protegerContinuidadAdministrativa,
} from './roles.service.js';

// Alta de empleado con invitación por correo. El formulario NO pide contraseña:
// la cuenta se crea con el hash de un valor aleatorio que nadie conoce (así se
// cumple el CHECK de "correo y contraseña juntos") y el empleado la define al
// activarse con el enlace ?activar=<token>.
//
// Reglas del negocio:
//  - La identidad la define el DOCUMENTO. Si el correo pertenece a otra cuenta
//    se responde 409 (nunca se fusionan dos personas por un correo compartido).
//  - Todo empleado tiene SIEMPRE los roles Empleado y Cliente, más sus cargos,
//    y por eso también recibe su fila en tb_cliente.
//  - El rol Administrador nunca se asigna a un empleado.
const HORAS_VIGENCIA_TOKEN = 72;

const MENSAJE_CORREO_DE_OTRO = 'Este correo ya está registrado en otra cuenta.';
const MENSAJE_EMPLEADO_EXISTENTE = 'Este documento ya está registrado como empleado.';
const MENSAJE_ROL_ADMINISTRADOR = 'El rol Administrador no se asigna a un empleado.';
const MENSAJE_SIN_ROLES_BASE = 'No existen los roles base Empleado y Cliente en el sistema.';

const normalizar = (valor) => String(valor ?? '').trim().toLocaleLowerCase('es');

const normalizarNombre = (valor) => {
  const minusculas = new Set(['de', 'del', 'la', 'las', 'los', 'y', 'e']);
  return String(valor ?? '').trim().toLocaleLowerCase('es').split(/\s+/).filter(Boolean)
    .map((palabra, indice) => indice > 0 && minusculas.has(palabra)
      ? palabra
      : palabra.charAt(0).toLocaleUpperCase('es') + palabra.slice(1)).join(' ');
};

/** Token de activación de un solo uso: al correo va en claro y en la base solo
 *  se guarda su hash SHA-256. */
function generarTokenActivacion() {
  const token = crypto.randomBytes(32).toString('hex');
  const hash = crypto.createHash('sha256').update(token).digest('hex');
  return { token, hash };
}

const vencimientoDeToken = () =>
  new Date(Date.now() + HORAS_VIGENCIA_TOKEN * 60 * 60 * 1000);

/** Roles base que TODO empleado lleva (Empleado es su rol de cuenta, Cliente
 *  viaja en tb_empleado_roles junto con los cargos). */
async function resolverRolesBase(client) {
  const { rows } = await client.query(
    `SELECT id_rol, LOWER(TRIM(nombre)) AS nombre
       FROM tb_roles
      WHERE LOWER(TRIM(nombre)) IN ('empleado', 'cliente') AND estado = TRUE`,
    []
  );
  const porNombre = new Map(rows.map((fila) => [fila.nombre, fila.id_rol]));
  const rolEmpleado = porNombre.get('empleado');
  const rolCliente = porNombre.get('cliente');
  if (rolEmpleado === undefined || rolCliente === undefined) {
    throw new AppError(MENSAJE_SIN_ROLES_BASE, 500);
  }
  return { rolEmpleado, rolCliente };
}

/** Cargos del formulario → ids de tb_roles (se resuelven por NOMBRE, porque los
 *  ids locales del panel no son los ids de la base). Empleado y Cliente no se
 *  repiten; Administrador está prohibido. */
async function resolverCargos(client, cargos) {
  const nombres = [...new Set((cargos ?? []).map((cargo) => String(cargo).trim()).filter(Boolean))];
  for (const nombre of nombres) {
    if (normalizar(nombre) === 'administrador') {
      throw new AppError(MENSAJE_ROL_ADMINISTRADOR, 400);
    }
  }
  const pendientes = nombres.filter((nombre) => !['empleado', 'cliente'].includes(normalizar(nombre)));
  if (pendientes.length === 0) return [];

  const { rows } = await client.query(
    `SELECT id_rol, LOWER(TRIM(nombre)) AS nombre
       FROM tb_roles
      WHERE LOWER(TRIM(nombre)) = ANY($1) AND estado = TRUE`,
    [pendientes.map(normalizar)]
  );
  const porNombre = new Map(rows.map((fila) => [fila.nombre, fila.id_rol]));
  return pendientes.map((nombre) => {
    const idRol = porNombre.get(normalizar(nombre));
    if (idRol === undefined) {
      throw new AppError(`El rol "${nombre}" no existe en el sistema.`, 400);
    }
    return idRol;
  });
}

/** Roles visibles para el correo: Empleado y Cliente siempre, más los cargos
 *  extra en el orden en que los eligió el administrador. */
function rolesVisibles(cargos) {
  const extras = (cargos ?? []).filter((cargo) => !['empleado', 'cliente'].includes(normalizar(cargo)));
  return [...new Set(['Empleado', 'Cliente', ...extras])];
}

/** Contratación vigente del empleado (para el correo de reenvío). */
async function datosDeContratacion(documento) {
  const { rows } = await query(
    `SELECT to_char(ce.fecha_inicio, 'YYYY-MM-DD') AS fecha_inicio,
            COALESCE(array_agg(DISTINCT r.nombre) FILTER (WHERE r.nombre IS NOT NULL), ARRAY[]::text[]) AS roles
       FROM tb_empleado e
       JOIN tb_contratacion_empleado ce ON ce.id_empleado = e.id_empleado AND ${contratoAbiertoSql('ce')}
       LEFT JOIN tb_empleado_roles er ON er.id_contrato = ce.id_contrato
       LEFT JOIN tb_roles r ON r.id_rol = er.id_rol
      WHERE e.id_usuario = $1
      GROUP BY ce.id_contrato, ce.fecha_inicio
      ORDER BY ce.fecha_inicio DESC, ce.id_contrato DESC
      LIMIT 1`,
    [documento]
  );
  const fila = rows[0];
  const extras = (fila?.roles ?? [])
    .filter((nombre) => !['empleado', 'cliente', 'administrador'].includes(normalizar(nombre)));
  return {
    roles: [...new Set(['Empleado', 'Cliente', ...extras])],
    fechaInicio: fila?.fecha_inicio ?? '',
  };
}

/**
 * POST /empleados: crea la cuenta (o la completa) y la ficha de empleado con su
 * contratación, y envía el correo que corresponde:
 *  - Persona nueva o cuenta sin contraseña → INVITACIÓN (crea su contraseña).
 *  - Cuenta con contraseña (cliente registrado) → aviso "ya eres parte del
 *    equipo" (conserva su contraseña).
 * El correo se manda esperando el resultado para poder avisar al panel si falla:
 * el empleado se crea igual, con o sin correo.
 */
export async function crearEmpleado(datos, actor) {
  const documento = String(datos.numeroDocumento).trim();
  const { token, hash: hashToken } = generarTokenActivacion();
  const hashContrasena = await bcrypt.hash(crypto.randomBytes(48).toString('base64url'), 10);
  const nombreNormalizado = normalizarNombre(datos.nombre);

  const { correo, cuentaConContrasena } = await transaction(async (client) => {
    await bloquearGobiernoAccesos(client);
    const autoridad = await autorizarGestionAccesos(client, actor, 'Producción', 'Empleados', 'Crear');
    const { rolEmpleado, rolCliente } = await resolverRolesBase(client);
    const idsCargos = await resolverCargos(client, datos.cargos);
    await comprobarDelegacionRoles(client, autoridad, [rolEmpleado, rolCliente, ...idsCargos]);

    if (esSuperAdminId(documento) || documento === String(actor.id)) {
      throw new AppError('Esta cuenta está protegida para la contratación.', 403);
    }
    const { rows: [existente] } = await client.query(
      `SELECT u.id_usuario, u.id_rol, u.estado, u.contrasena, u.correo, u.token_activacion,
              EXISTS (SELECT 1 FROM tb_empleado e WHERE e.id_usuario = u.id_usuario) AS es_empleado
         FROM tb_usuarios u WHERE u.id_usuario = $1 FOR UPDATE`, [documento]
    );
    if (existente?.es_empleado) throw new AppError(MENSAJE_EMPLEADO_EXISTENTE, 409);
    if (existente && (existente.id_rol !== rolCliente || !existente.estado || existente.token_activacion)) {
      throw new AppError('La cuenta existente no es elegible para la contratación.', 403);
    }
    if (existente) await comprobarDelegacionCuenta(client, autoridad, documento);
    const cuentaConContrasena = Boolean(existente?.contrasena);
    const correo = existente?.correo ?? datos.correo;
    if (cuentaConContrasena && !existente.correo) {
      throw new AppError('La cuenta existente carece de un correo autorizado.', 409);
    }
    const { rows: duenosCorreo } = await client.query(
      'SELECT id_usuario FROM tb_usuarios WHERE LOWER(BTRIM(correo)) = LOWER(BTRIM($1)) AND id_usuario <> $2',
      [correo, documento]
    );
    if (duenosCorreo.length) throw new AppError(MENSAJE_CORREO_DE_OTRO, 409);
    const antes = await medirContinuidadAdministrativa(client);

    if (!existente) {
      await client.query(
        `INSERT INTO tb_usuarios
           (id_usuario, tipo_documento, nombre, correo, contrasena, telefono, id_rol, estado,
            token_activacion, token_activacion_expira)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, NOW() + ($10::int * INTERVAL '1 hour'))`,
        [documento, datos.tipoDocumento, nombreNormalizado, correo, hashContrasena,
          datos.telefono || null, rolEmpleado, datos.estado, hashToken, HORAS_VIGENCIA_TOKEN]
      );
    } else if (!cuentaConContrasena) {
      // Cuenta sin contraseña (creada desde el panel, sin correo): se le arma la
      // cuenta real con el correo del formulario y la invitación normal.
      await client.query(
        `UPDATE tb_usuarios
            SET correo = $1, contrasena = $2, id_rol = $3, estado = $4, token_version = token_version + 1,
                codigo_recuperacion = NULL, codigo_expira = NULL,
                token_activacion = $5,
                token_activacion_expira = NOW() + ($6::int * INTERVAL '1 hour')
          WHERE id_usuario = $7`,
        [correo, hashContrasena, rolEmpleado, datos.estado, hashToken, HORAS_VIGENCIA_TOKEN, documento]
      );
    } else {
      // Caso especial: cuenta con contraseña. Solo se asigna el rol Empleado;
      // el estado de su cuenta no se toca (sigue siendo la suya).
      await client.query(
        `UPDATE tb_usuarios SET id_rol = $1, token_version = token_version + 1,
            codigo_recuperacion = NULL, codigo_expira = NULL WHERE id_usuario = $2`,
        [rolEmpleado, documento]
      );
    }

    const { rows: filasEmpleado } = await client.query(
      'INSERT INTO tb_empleado (id_usuario, estado) VALUES ($1, $2) RETURNING id_empleado',
      [documento, datos.estado]
    );
    const idEmpleado = filasEmpleado[0].id_empleado;

    const { rows: filasContrato } = await client.query(
      `INSERT INTO tb_contratacion_empleado (id_empleado, fecha_inicio, fecha_final)
       VALUES ($1, $2::date, NULLIF($3, '')::date)
       RETURNING id_contrato`,
      [idEmpleado, datos.fechaInicio, datos.fechaFinal || '']
    );
    const idContrato = filasContrato[0].id_contrato;

    // Todo empleado tiene SIEMPRE Empleado (su rol de cuenta) y Cliente, más
    // los cargos elegidos.
    for (const idRol of new Set([rolCliente, ...idsCargos])) {
      await client.query(
        'INSERT INTO tb_empleado_roles (id_contrato, id_rol) VALUES ($1, $2)',
        [idContrato, idRol]
      );
    }

    // Todo empleado también es cliente (fila en tb_cliente); si ya existía se
    // conserva tal cual.
    await client.query(
      'INSERT INTO tb_cliente (id_usuario, estado) VALUES ($1, $2) ON CONFLICT DO NOTHING',
      [documento, datos.estado]
    );
    await protegerContinuidadAdministrativa(client, antes);
    return { correo, cuentaConContrasena };
  }).catch((error) => {
    if (error.code === '23505' && ['tb_usuarios_correo_key', 'ux_usuarios_correo_normalizado'].includes(error.constraint)) {
      throw new AppError(MENSAJE_CORREO_DE_OTRO, 409);
    }
    if (error.code === '23505' && error.constraint === 'tb_usuarios_pkey') {
      throw new AppError('La cuenta cambió durante la contratación. Vuelve a consultarla.', 409);
    }
    throw error;
  });

  const datosCorreo = {
    nombre: nombreNormalizado,
    correo,
    tipoDocumento: datos.tipoDocumento,
    numeroDocumento: documento,
    roles: rolesVisibles(datos.cargos),
    fechaInicio: datos.fechaInicio,
  };
  const correoEnviado = cuentaConContrasena
    ? await enviarAvisoIngresoEquipo(datosCorreo)
    : await enviarInvitacionEmpleado({ ...datosCorreo, token, vencimiento: vencimientoDeToken() });

  return {
    mensaje: cuentaConContrasena
      ? 'Empleado creado. Se le avisó que ya es parte del equipo.'
      : 'Empleado creado.',
    cuentaExistente: cuentaConContrasena,
    correo,
    correoEnviado,
  };
}

/**
 * POST /empleados/:id/reenviar-invitacion: genera un token NUEVO (el anterior
 * deja de servir) y vuelve a enviar el correo de invitación. Solo aplica a
 * empleados con invitación pendiente.
 */
export async function reenviarInvitacion(idUsuario) {
  const documento = String(idUsuario).trim();

  const { rows } = await query(
    `SELECT u.token_activacion, u.correo
       FROM tb_usuarios u
      WHERE u.id_usuario = $1 AND ${ES_EMPLEADO}`,
    [documento]
  );
  const usuario = rows[0];
  if (!usuario) throw new AppError('Empleado no encontrado.', 404);
  if (!usuario.token_activacion) throw new AppError('Esta cuenta ya fue activada.', 409);

  const { token, hash } = generarTokenActivacion();
  const { rows: [destino] } = await query(
    `UPDATE tb_usuarios u
        SET token_activacion = $1,
            token_activacion_expira = clock_timestamp() + ($2::int * INTERVAL '1 hour')
      WHERE u.id_usuario = $3 AND u.token_activacion = $4 AND u.correo = $5
        AND ${CUENTA_ACTIVA} AND ${ES_EMPLEADO}
      RETURNING u.nombre, u.correo, u.tipo_documento, u.token_activacion_expira AS vencimiento`,
    [hash, HORAS_VIGENCIA_TOKEN, documento, usuario.token_activacion, usuario.correo]
  );
  if (!destino) throw new AppError('La invitación ya cambió o la cuenta está inactiva.', 409);

  const { roles, fechaInicio } = await datosDeContratacion(documento);
  const correoEnviado = await enviarInvitacionEmpleado({
    nombre: destino.nombre,
    correo: destino.correo,
    tipoDocumento: destino.tipo_documento,
    numeroDocumento: documento,
    roles,
    fechaInicio,
    token,
    vencimiento: destino.vencimiento,
  });

  return {
    mensaje: 'Invitación reenviada.',
    correo: destino.correo,
    correoEnviado,
  };
}

/** GET /empleados/invitaciones: documentos con invitación pendiente (quien no
 *  aparece aquí ya activó su cuenta o nunca la tuvo por crear). */
export async function listarInvitacionesPendientes() {
  const { rows } = await query(
    'SELECT id_usuario FROM tb_usuarios WHERE token_activacion IS NOT NULL',
    []
  );
  return { pendientes: rows.map((fila) => String(fila.id_usuario)) };
}

// ---------------------------------------------------------------------------
// Consulta, edición y contrataciones. Desde aquí `:id` es el id_empleado (entero
// de tb_empleado), NUNCA el documento: el reenvío de invitación de arriba es el
// único que sigue recibiendo el documento.
// ---------------------------------------------------------------------------


const superAdminId = () => String(process.env.SUPER_ADMIN_ID || '').trim();
const esSuperAdminId = (id) => Boolean(superAdminId()) && String(id) === superAdminId();

/** Contrataciones con sus cargos (id_rol y nombre), de la más reciente a la más
 *  antigua. `filtro` es una condición SQL sobre `ce`/`e`; `params` sus valores. */
async function consultarContrataciones(filtro, params) {
  const { rows } = await query(
    `SELECT ce.id_contrato, ce.id_empleado,
            to_char(ce.fecha_inicio, 'YYYY-MM-DD') AS fecha_inicio,
            to_char(ce.fecha_final, 'YYYY-MM-DD') AS fecha_final,
            ${contratoVigenteSql('ce')} AS vigente,
            ${contratoAbiertoSql('ce')} AS abierta,
            COALESCE(
              json_agg(json_build_object('idRol', r.id_rol, 'nombre', r.nombre) ORDER BY r.nombre)
                FILTER (WHERE r.id_rol IS NOT NULL),
              '[]'::json
            ) AS roles
       FROM tb_contratacion_empleado ce
       JOIN tb_empleado e ON e.id_empleado = ce.id_empleado
       LEFT JOIN tb_empleado_roles er ON er.id_contrato = ce.id_contrato
       LEFT JOIN tb_roles r ON r.id_rol = er.id_rol
      ${filtro}
      GROUP BY ce.id_contrato
      ORDER BY ce.fecha_inicio DESC, ce.id_contrato DESC`,
    params
  );
  return rows.map((fila) => ({
    idContrato: fila.id_contrato,
    idEmpleado: fila.id_empleado,
    fechaInicio: fila.fecha_inicio,
    fechaFinal: fila.fecha_final ?? '',
    vigente: fila.vigente,
    abierta: fila.abierta,
    roles: fila.roles,
  }));
}

/** GET /empleados: todos los empleados con su contratación vigente y el
 *  historial completo. */
export async function listarEmpleados() {
  const [{ rows }, contrataciones] = await Promise.all([
    query(
      `SELECT e.id_empleado, e.id_usuario, e.estado, u.tipo_documento, u.nombre, u.correo,
              u.telefono, (u.token_activacion IS NOT NULL) AS invitacion_pendiente
         FROM tb_empleado e
         JOIN tb_usuarios u ON u.id_usuario = e.id_usuario
        ORDER BY e.id_empleado`,
      []
    ),
    consultarContrataciones('', []),
  ]);

  const porEmpleado = new Map();
  for (const contrato of contrataciones) {
    if (!porEmpleado.has(contrato.idEmpleado)) porEmpleado.set(contrato.idEmpleado, []);
    porEmpleado.get(contrato.idEmpleado).push(contrato);
  }

  return {
    empleados: rows.map((fila) => {
      const historial = porEmpleado.get(fila.id_empleado) ?? [];
      return {
        idEmpleado: fila.id_empleado,
        tipoDocumento: fila.tipo_documento ?? '',
        numeroDocumento: String(fila.id_usuario),
        nombre: fila.nombre,
        correo: fila.correo ?? '',
        telefono: fila.telefono ?? '',
        estado: fila.estado,
        cuentaActivada: !fila.invitacion_pendiente,
        invitacionPendiente: fila.invitacion_pendiente,
        esSuperAdmin: esSuperAdminId(fila.id_usuario),
        contratacionVigente: historial.find((contrato) => contrato.vigente) ?? null,
        contrataciones: historial,
      };
    }),
  };
}

/** GET /empleados/cargos: roles activos que se pueden asignar como cargo (sin
 *  Administrador, Cliente ni Empleado). */
export async function listarCargos() {
  const { rows } = await query(
    `SELECT id_rol, nombre
       FROM tb_roles
      WHERE estado = TRUE
        AND LOWER(TRIM(nombre)) NOT IN ('administrador', 'cliente', 'empleado')
      ORDER BY nombre`,
    []
  );
  return { cargos: rows.map((fila) => ({ idRol: fila.id_rol, nombre: fila.nombre })) };
}

/** GET /empleados/mi-contratacion: historial de quien tiene la sesión (vacío si
 *  no es empleado). Es lo que lee "Mi perfil". */
export async function miContratacion(idUsuario) {
  const contrataciones = await consultarContrataciones('WHERE e.id_usuario = $1', [String(idUsuario)]);
  return { contrataciones };
}

/** Lee y bloquea la ficha del empleado dentro de la transacción. */
async function bloquearEmpleado(client, idEmpleado) {
  const { rows } = await client.query(
    `SELECT e.id_empleado, e.id_usuario, e.estado, u.nombre, u.correo, u.tipo_documento, r.nombre AS rol,
            (u.token_activacion IS NOT NULL) AS pendiente
       FROM tb_empleado e
       JOIN tb_usuarios u ON u.id_usuario = e.id_usuario
       JOIN tb_roles r ON r.id_rol = u.id_rol
      WHERE e.id_empleado = $1
      FOR UPDATE OF e, u`,
    [idEmpleado]
  );
  if (!rows[0]) throw new AppError('Empleado no encontrado.', 404);
  return rows[0];
}

async function prepararCambioEmpleado(client, actor, idEmpleado) {
  await bloquearGobiernoAccesos(client);
  const autoridad = await autorizarGestionAccesos(client, actor, 'Producción', 'Empleados', 'Editar');
  const empleado = await bloquearEmpleado(client, idEmpleado);
  const documento = String(empleado.id_usuario);
  if (documento === String(actor.id)) throw new AppError('No puedes cambiar tu propia contratación.', 403);
  if (esSuperAdminId(documento) || normalizar(empleado.rol) !== 'empleado') {
    throw new AppError('La cuenta del empleado está protegida.', 403);
  }
  await comprobarDelegacionCuenta(client, autoridad, documento);
  return { empleado, autoridad, antes: await medirContinuidadAdministrativa(client) };
}

async function cerrarCambioEmpleado(client, empleado, antes) {
  await client.query('UPDATE tb_usuarios SET token_version = token_version + 1 WHERE id_usuario = $1', [empleado.id_usuario]);
  await protegerContinuidadAdministrativa(client, antes);
}

async function reemplazarRoles(client, idContrato, idsRoles) {
  await client.query('DELETE FROM tb_empleado_roles WHERE id_contrato = $1', [idContrato]);
  for (const idRol of new Set(idsRoles)) {
    await client.query(
      'INSERT INTO tb_empleado_roles (id_contrato, id_rol) VALUES ($1, $2)',
      [idContrato, idRol]
    );
  }
}

/** Cargos extra (sin Empleado, Cliente ni Administrador) de una contratación. */
async function contarCargosDelContrato(client, idContrato) {
  const { rows } = await client.query(
    `SELECT COUNT(*)::int AS total
       FROM tb_empleado_roles er
       JOIN tb_roles r ON r.id_rol = er.id_rol
      WHERE er.id_contrato = $1
        AND r.estado = TRUE
        AND LOWER(TRIM(r.nombre)) NOT IN ('empleado', 'cliente', 'administrador')`,
    [idContrato]
  );
  return rows[0].total;
}

/**
 * Registra una contratación nueva DENTRO de la transacción que ya está abierta:
 * cierra las que sigan abiertas (fecha final = inicio nuevo − 1 día) y crea la
 * nueva con sus cargos. Es el mismo cuerpo que usaba POST /empleados/:id/
 * contrataciones, para que la reactivación desde la edición haga lo mismo.
 */
async function nuevaContratacionEn(client, idEmpleado, { fechaInicio, fechaFinal, idsCargos, rolCliente }) {
  const { rows: abiertasActuales } = await client.query(
    `SELECT ce.id_contrato,
            to_char(ce.fecha_inicio, 'YYYY-MM-DD') AS fecha_inicio,
            (($1::date - 1) < ce.fecha_inicio) AS inicio_invalido
       FROM tb_contratacion_empleado ce
      WHERE ce.id_empleado = $2 AND ${contratoAbiertoSql('ce')}
      FOR UPDATE`,
    [fechaInicio, idEmpleado]
  );
  const invalida = abiertasActuales.find((fila) => fila.inicio_invalido);
  if (invalida) {
    throw new AppError(
      `La fecha de inicio debe ser posterior al inicio de la contratación vigente (${invalida.fecha_inicio}); `
      + 'así la contratación anterior se puede cerrar el día anterior.',
      400
    );
  }
  if (abiertasActuales.length) {
    await client.query(
      `UPDATE tb_contratacion_empleado
          SET fecha_final = LEAST(COALESCE(fecha_final, $1::date - 1), $1::date - 1)
        WHERE id_contrato = ANY($2::int[])`,
      [fechaInicio, abiertasActuales.map((fila) => fila.id_contrato)]
    );
  }

  const { rows: filas } = await client.query(
    `INSERT INTO tb_contratacion_empleado (id_empleado, fecha_inicio, fecha_final)
     VALUES ($1, $2::date, NULLIF($3, '')::date)
     RETURNING id_contrato`,
    [idEmpleado, fechaInicio, fechaFinal || '']
  );
  await reemplazarRoles(client, filas[0].id_contrato, [rolCliente, ...idsCargos]);
  return filas[0].id_contrato;
}

/** Edita el contrato abierto de un empleado activo. Los datos personales se gestionan en Perfil. */
export async function editarEmpleado(idEmpleado, datos, actor) {
  const tocaContrato = datos.cargos !== undefined || datos.fechaFinal !== undefined;

  await transaction(async (client) => {
    const { empleado, autoridad, antes } = await prepararCambioEmpleado(client, actor, idEmpleado);
    if (!empleado.estado) throw new AppError('Activa al empleado antes de editar su contrato.', 409);
    if (datos.estado === false) throw new AppError('Desactiva al empleado desde su acción de estado.', 409);
    if (!tocaContrato) return;
    const { rolCliente } = await resolverRolesBase(client);
    const idsCargos = datos.cargos !== undefined ? await resolverCargos(client, datos.cargos) : null;
    if (idsCargos) await comprobarDelegacionRoles(client, autoridad, [rolCliente, ...idsCargos]);

    const { rows: [contrato] } = await client.query(
      `SELECT ce.id_contrato,
              to_char(ce.fecha_inicio, 'YYYY-MM-DD') AS fecha_inicio,
              to_char(ce.fecha_final, 'YYYY-MM-DD') AS fecha_final
         FROM tb_contratacion_empleado ce
        WHERE ce.id_empleado = $1 AND ${contratoAbiertoSql('ce')}
        ORDER BY ce.fecha_inicio DESC, ce.id_contrato DESC
        LIMIT 1 FOR UPDATE`,
      [idEmpleado]
    );
    if (!contrato) throw new AppError('El empleado no tiene una contratación abierta.', 409);
    const fechaFinal = datos.fechaFinal === undefined ? contrato.fecha_final : datos.fechaFinal;
    if (fechaFinal && (fechaFinal < contrato.fecha_inicio || fechaFinal < fechaHoraBogota().fecha)) {
      throw new AppError('La fecha final debe ser igual o posterior al inicio del contrato y a hoy.', 400);
    }
    if (idsCargos && !idsCargos.length) throw new AppError('El empleado activo debe tener al menos un cargo.', 400);
    await client.query(
      "UPDATE tb_contratacion_empleado SET fecha_final = NULLIF($1, '')::date WHERE id_contrato = $2",
      [fechaFinal, contrato.id_contrato]
    );
    if (idsCargos) await reemplazarRoles(client, contrato.id_contrato, [rolCliente, ...idsCargos]);
    await cerrarCambioEmpleado(client, empleado, antes);
  });

  return { mensaje: 'Empleado actualizado.', correoEnviado: null };
}

/** Cambia la ficha del empleado y conserva su cuenta de cliente. */
export async function cambiarEstadoEmpleado(idEmpleado, estado, actor) {
  return transaction(async (client) => {
    const { empleado, antes } = await prepararCambioEmpleado(client, actor, idEmpleado);
    if (estado && !empleado.estado) {
      const { rows: [contrato] } = await client.query(
        `SELECT ce.id_contrato FROM tb_contratacion_empleado ce
          WHERE ce.id_empleado = $1 AND ${contratoVigenteSql('ce')}
          ORDER BY ce.fecha_inicio DESC, ce.id_contrato DESC LIMIT 1 FOR UPDATE`,
        [idEmpleado]
      );
      if (!contrato || !(await contarCargosDelContrato(client, contrato.id_contrato))) {
        throw new AppError('Registra una contratación vigente con al menos un cargo activo.', 409);
      }
    }
    if (estado !== empleado.estado) {
      await client.query('UPDATE tb_empleado SET estado = $1 WHERE id_empleado = $2', [estado, idEmpleado]);
      await cerrarCambioEmpleado(client, empleado, antes);
    }
    return { mensaje: estado ? 'Empleado activado.' : 'Empleado desactivado.' };
  });
}

/**
 * POST /empleados/:id/contrataciones: nueva contratación. Las que sigan abiertas
 * (vigentes o por empezar) se cierran solas con fecha_final = nuevo inicio − 1 día;
 * si eso dejaría la fecha final antes de su inicio, 400. Las ya cerradas no se tocan.
 */
export async function crearContratacion(idEmpleado, datos, actor) {
  await transaction(async (client) => {
    const { empleado, autoridad, antes } = await prepararCambioEmpleado(client, actor, idEmpleado);
    const { rolCliente } = await resolverRolesBase(client);
    const idsCargos = await resolverCargos(client, datos.cargos);
    await comprobarDelegacionRoles(client, autoridad, [rolCliente, ...idsCargos]);
    await nuevaContratacionEn(client, idEmpleado, {
      fechaInicio: datos.fechaInicio,
      fechaFinal: datos.fechaFinal,
      idsCargos,
      rolCliente,
    });
    await client.query('UPDATE tb_empleado SET estado = $1 WHERE id_empleado = $2', [datos.estado, idEmpleado]);
    await cerrarCambioEmpleado(client, empleado, antes);
  });

  return { mensaje: 'Nueva contratación registrada.' };
}
