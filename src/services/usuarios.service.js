import AppError from '../errors/AppError.js';
import bcrypt from 'bcryptjs';
import { randomBytes } from 'node:crypto';
import { query, transaction } from '../config/db.js';
import { contratoVigenteSql } from '../utils/contratacion.js';
import {
  autorizarGestionAccesos, bloquearGobiernoAccesos, comprobarDelegacionCuenta,
  medirContinuidadAdministrativa, protegerContinuidadAdministrativa,
} from './roles.service.js';
import { enviarCorreoBienvenida } from './mail.service.js';

const superAdminId = () => String(process.env.SUPER_ADMIN_ID || '').trim();
const esSuperAdminId = (id) => Boolean(superAdminId()) && String(id) === superAdminId();
const normalizarNombre = (valor) => {
  const minusculas = new Set(['de', 'del', 'la', 'las', 'los', 'y', 'e']);
  return String(valor ?? '').trim().toLocaleLowerCase('es').split(/\s+/).filter(Boolean)
    .map((palabra, indice) => indice > 0 && minusculas.has(palabra)
      ? palabra
      : palabra.charAt(0).toLocaleUpperCase('es') + palabra.slice(1)).join(' ');
};

const CONSULTA_USUARIO = `
  SELECT u.id_usuario, u.nombre, u.correo, u.estado, u.id_rol, r.nombre AS rol
  FROM tb_usuarios u
  LEFT JOIN tb_roles r ON r.id_rol = u.id_rol
  WHERE u.id_usuario = $1
`;

const CONSULTA_ASOCIADOS = `
  SELECT
    (SELECT COUNT(*)
       FROM tb_venta v
       JOIN tb_cliente c ON c.id_cliente = v.id_cliente
      WHERE c.id_usuario = $1) AS ventas,
    (SELECT COUNT(*)
       FROM tb_contratacion_empleado ce
       JOIN tb_empleado e ON e.id_empleado = ce.id_empleado
      WHERE e.id_usuario = $1) AS contrataciones
`;

// Elimina la cuenta del panel (y sus fichas de cliente/empleado) o la
// desactiva si tiene ventas o contrataciones asociadas, sin romper la
// integridad referencial. Nunca borra al super administrador, la propia
// cuenta del solicitante, ni deja el sistema sin un administrador activo.
export async function eliminarUsuario(idObjetivo, actor) {
  idObjetivo = String(idObjetivo);
  if (idObjetivo === String(actor.id)) throw new AppError('No puedes eliminar tu propia cuenta.', 403);
  if (esSuperAdminId(idObjetivo)) throw new AppError('La cuenta de super administrador no se puede eliminar.', 403);

  return transaction(async (client) => {
    await bloquearGobiernoAccesos(client);
    const autoridad = await autorizarGestionAccesos(client, actor, 'Configuración', 'Usuarios', 'Eliminar');
    const { rows: [objetivo] } = await client.query(`${CONSULTA_USUARIO} FOR UPDATE OF u`, [idObjetivo]);
    if (!objetivo) throw new AppError('Usuario no encontrado.', 404);
    if (!objetivo.estado) throw new AppError('Activa el usuario antes de eliminarlo.', 409);
    await comprobarDelegacionCuenta(client, autoridad, idObjetivo);
    const antes = await medirContinuidadAdministrativa(client);
    const { rows: [asociados] } = await client.query(CONSULTA_ASOCIADOS, [idObjetivo]);

    if (Number(asociados.ventas) > 0 || Number(asociados.contrataciones) > 0) {
      await client.query(
        'UPDATE tb_usuarios SET estado = FALSE, token_version = token_version + 1 WHERE id_usuario = $1',
        [idObjetivo]
      );
      await client.query('UPDATE tb_cliente SET estado = FALSE WHERE id_usuario = $1', [idObjetivo]);
      await client.query('UPDATE tb_empleado SET estado = FALSE WHERE id_usuario = $1', [idObjetivo]);
      await protegerContinuidadAdministrativa(client, antes);
      return {
        accion: 'desactivado',
        mensaje: 'La cuenta tiene ventas o contrataciones asociadas, as? que no se elimin?: se desactiv? en su lugar.',
      };
    }

    await client.query(
      'DELETE FROM tb_contratacion_empleado WHERE id_empleado IN (SELECT id_empleado FROM tb_empleado WHERE id_usuario = $1)',
      [idObjetivo]
    );
    await client.query('DELETE FROM tb_empleado WHERE id_usuario = $1', [idObjetivo]);
    await client.query('DELETE FROM tb_cliente WHERE id_usuario = $1', [idObjetivo]);
    await client.query('DELETE FROM tb_usuarios WHERE id_usuario = $1', [idObjetivo]);
    await protegerContinuidadAdministrativa(client, antes);
    return { accion: 'eliminado', mensaje: 'Usuario eliminado correctamente' };
  });
}

// Las consultas de listado proyectan únicamente datos de presentación.
// No seleccionar contrasena ni campos de recuperación, aunque existan en tabla.
export async function listarUsuarios() {
  const { rows } = await query(`
    SELECT u.id_usuario, u.tipo_documento, u.nombre, u.correo,
           u.telefono, u.estado, u.id_rol, COALESCE(r.nombre, 'Sin rol') AS rol,
           r.estado AS rol_estado,
           EXISTS (SELECT 1 FROM tb_cliente c WHERE c.id_usuario = u.id_usuario) AS "esCliente",
           EXISTS (SELECT 1 FROM tb_empleado e WHERE e.id_usuario = u.id_usuario) AS "esEmpleado",
           COALESCE((
             SELECT array_agg(DISTINCT rx.nombre ORDER BY rx.nombre)
             FROM tb_empleado e
             JOIN tb_contratacion_empleado ce ON ce.id_empleado = e.id_empleado AND ${contratoVigenteSql('ce')}
             JOIN tb_empleado_roles er ON er.id_contrato = ce.id_contrato
             JOIN tb_roles rx ON rx.id_rol = er.id_rol
             WHERE e.id_usuario = u.id_usuario
           ), ARRAY[]::text[]) AS "rolesExtra",
           (NULLIF(BTRIM($1), '') IS NOT NULL
             AND u.id_usuario::text = BTRIM($1)) AS "esSuperAdmin"
    FROM tb_usuarios u
    LEFT JOIN tb_roles r ON r.id_rol = u.id_rol
    ORDER BY u.nombre, u.id_usuario
  `, [superAdminId()]);
  return rows;
}

export async function listarClientes() {
  const { rows } = await query(`
    SELECT c.id_cliente, c.id_usuario, c.estado AS cliente_estado,
           u.tipo_documento, u.nombre, u.correo, u.telefono,
           u.estado AS usuario_estado, u.id_rol, r.nombre AS rol,
           r.estado AS rol_estado,
           (u.id_usuario::text = NULLIF($1, '') OR LOWER(TRIM(r.nombre)) <> 'cliente'
            OR EXISTS (SELECT 1 FROM tb_empleado e WHERE e.id_usuario = u.id_usuario)) AS cuenta_protegida,
           (SELECT COUNT(*)::int
              FROM tb_venta v
             WHERE v.id_cliente = c.id_cliente
               AND v.estado <> 'Anulado') AS pedidos
    FROM tb_cliente c
    JOIN tb_usuarios u ON u.id_usuario = c.id_usuario
    JOIN tb_roles r ON r.id_rol = u.id_rol
    ORDER BY u.nombre, c.id_cliente
  `, [superAdminId()]);
  return rows;
}

export async function buscarClientePorDocumento(numero, tipoDocumento) {
  const { rows } = await query(`
    SELECT id_usuario AS documento,
           tipo_documento AS "tipoDocumento",
           nombre,
           telefono,
           estado
    FROM tb_usuarios
    WHERE id_usuario = $1
    LIMIT 1
  `, [String(numero)]);
  return rows[0] ?? null;
}

export async function buscarClientesPorNombre(termino) {
  const nombre = String(termino ?? '').trim();
  if ([...nombre].length < 3) return [];
  const { rows } = await query(`
    SELECT u.id_usuario AS documento,
           u.tipo_documento AS "tipoDocumento",
           u.nombre,
           (COALESCE(c.estado, FALSE) AND COALESCE(u.estado, FALSE)) AS estado
      FROM tb_cliente c
      JOIN tb_usuarios u ON u.id_usuario = c.id_usuario
     WHERE strpos(
       translate(lower(u.nombre), 'áéíóúüñ', 'aeiouun'),
       translate(lower($1), 'áéíóúüñ', 'aeiouun')
     ) > 0
     ORDER BY u.nombre ASC
     LIMIT 8
  `, [nombre]);
  return rows;
}

function mapearErrorCliente(error) {
  if (error.code === '23505') {
    if (['tb_usuarios_correo_key', 'ux_usuarios_correo_normalizado'].includes(error.constraint)) {
      return new AppError('Este correo ya está registrado.', 409);
    }
    if (error.constraint === 'tb_usuarios_pkey' || error.constraint === 'tb_cliente_id_usuario_key') return new AppError('Este documento ya está registrado.', 409);
    return new AppError('El cliente ya está registrado.', 409);
  }
  return error;
}

export async function crearCliente(datos) {
  const { rows: documentoExistente } = await query('SELECT 1 FROM tb_usuarios WHERE id_usuario = $1', [datos.numeroDocumento]);
  if (documentoExistente.length) throw new AppError('Este documento ya está registrado.', 409);
  const { rows: correoExistente } = await query('SELECT 1 FROM tb_usuarios WHERE LOWER(BTRIM(correo)) = LOWER(BTRIM($1))', [datos.correo]);
  if (correoExistente.length) throw new AppError('Este correo ya está registrado.', 409);
  const contrasenaTemporal = randomBytes(48).toString('base64url');
  const hash = await bcrypt.hash(contrasenaTemporal, 10);
  try {
    await transaction(async (client) => {
      const { rows: roles } = await client.query("SELECT id_rol FROM tb_roles WHERE nombre = 'Cliente'");
      if (!roles[0]) throw new AppError('No existe el rol Cliente.', 500);
      await client.query(
        `INSERT INTO tb_usuarios (id_usuario, tipo_documento, nombre, correo, contrasena, telefono, id_rol, estado)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [datos.numeroDocumento, datos.tipoDocumento, normalizarNombre(datos.nombre), datos.correo, hash, datos.telefono, roles[0].id_rol, datos.estado !== false]
      );
      await client.query('INSERT INTO tb_cliente (id_usuario, estado) VALUES ($1, $2)', [datos.numeroDocumento, datos.estado !== false]);
    });
  } catch (error) {
    throw mapearErrorCliente(error);
  }
  void enviarCorreoBienvenida({ ...datos, creadoPorAdmin: true });
  return { mensaje: 'Cliente creado correctamente.' };
}

async function bloquearClienteGestionable(client, id) {
  const { rows: [usuario] } = await client.query(
    `SELECT u.estado, u.correo, u.telefono, (u.contrasena IS NOT NULL) AS tiene_contrasena, r.nombre AS rol,
            (to_jsonb(u)->>'firebase_uid' IS NOT NULL OR to_jsonb(u)->>'google_subject' IS NOT NULL) AS tiene_google,
            EXISTS (SELECT 1 FROM tb_empleado e WHERE e.id_usuario = u.id_usuario) AS es_empleado
       FROM tb_usuarios u JOIN tb_roles r ON r.id_rol = u.id_rol
      WHERE u.id_usuario = $1 FOR UPDATE OF u`,
    [id]
  );
  if (!usuario) throw new AppError('Cliente no encontrado.', 404);
  const { rows: [cliente] } = await client.query(
    'SELECT id_cliente, estado FROM tb_cliente WHERE id_usuario = $1 FOR UPDATE',
    [id]
  );
  if (!cliente) throw new AppError('Cliente no encontrado.', 404);
  if (!usuario.estado || !cliente.estado) throw new AppError('Activa el cliente primero.', 409);
  if (esSuperAdminId(id) || usuario.es_empleado || usuario.rol.trim().toLowerCase() !== 'cliente') {
    throw new AppError('Esta cuenta está protegida y solo puede editarse desde su perfil.', 403);
  }
  return { ...cliente, usuario };
}

export async function editarCliente(id, datos) {
  try {
    await transaction(async (client) => {
      const { usuario } = await bloquearClienteGestionable(client, String(id));
      if (datos.correo == null && usuario.correo) throw new AppError('El correo es obligatorio para esta cuenta.', 400);
      const correoActual = usuario.correo?.trim().toLowerCase() ?? null;
      if ((usuario.tiene_contrasena || usuario.tiene_google) && datos.correo !== correoActual) {
        throw new AppError('El titular debe verificar el cambio de correo.', 409, 'CAMBIO_CORREO_VERIFICACION_REQUERIDA');
      }
      if (datos.telefono == null && usuario.telefono) throw new AppError('El teléfono es obligatorio para esta cuenta.', 400);
      const { rows: correoExistente } = await client.query(
        'SELECT 1 FROM tb_usuarios WHERE LOWER(BTRIM(correo)) = LOWER(BTRIM($1)) AND id_usuario <> $2',
        [datos.correo, String(id)]
      );
      if (correoExistente.length) throw new AppError('Este correo ya está registrado en otra cuenta.', 409);
      const hashTemporal = datos.correo && !usuario.tiene_contrasena
        ? await bcrypt.hash(randomBytes(48).toString('base64url'), 10)
        : null;
      await client.query(
        `UPDATE tb_usuarios
            SET nombre = $1, correo = $2::text, telefono = $3, contrasena = COALESCE($5, contrasena),
                codigo_recuperacion = CASE WHEN correo IS DISTINCT FROM $2::text THEN NULL ELSE codigo_recuperacion END,
                codigo_expira = CASE WHEN correo IS DISTINCT FROM $2::text THEN NULL ELSE codigo_expira END,
                token_activacion_expira = CASE WHEN correo IS DISTINCT FROM $2::text AND token_activacion IS NOT NULL
                                               THEN clock_timestamp() ELSE token_activacion_expira END,
                token_version = token_version + CASE WHEN correo IS DISTINCT FROM $2::text THEN 1 ELSE 0 END
          WHERE id_usuario = $4`,
        [normalizarNombre(datos.nombre), datos.correo, datos.telefono, String(id), hashTemporal]
      );
    });
  } catch (error) {
    if (error.code === '23505' && ['tb_usuarios_correo_key', 'ux_usuarios_correo_normalizado'].includes(error.constraint)) {
      throw new AppError('Este correo ya está registrado en otra cuenta.', 409);
    }
    throw mapearErrorCliente(error);
  }
  return { mensaje: 'Cliente actualizado correctamente.' };
}

export async function eliminarCliente(id, actor) {
  id = String(id);
  if (id === String(actor.id)) throw new AppError('No puedes eliminar tu propia cuenta.', 403);
  try {
    await transaction(async (client) => {
      await bloquearGobiernoAccesos(client);
      const autoridad = await autorizarGestionAccesos(client, actor, 'Ventas', 'Clientes', 'Eliminar');
      const cliente = await bloquearClienteGestionable(client, id);
      await comprobarDelegacionCuenta(client, autoridad, id);
      const antes = await medirContinuidadAdministrativa(client);
      const { rows: [historial] } = await client.query(
        'SELECT EXISTS (SELECT 1 FROM tb_venta WHERE id_cliente = $1) AS tiene_ventas',
        [cliente.id_cliente]
      );
      if (historial.tiene_ventas) throw new AppError('Este cliente tiene historial de pedidos. Puedes desactivarlo para conservar sus ventas.', 409);
      await client.query('DELETE FROM tb_cliente WHERE id_cliente = $1', [cliente.id_cliente]);
      await client.query('DELETE FROM tb_usuarios WHERE id_usuario = $1', [id]);
      await protegerContinuidadAdministrativa(client, antes);
    });
  } catch (error) {
    if (error.code === '23503') throw new AppError('Este cliente tiene registros asociados y no se puede eliminar.', 409);
    throw error;
  }
  return { mensaje: 'Cliente eliminado correctamente.' };
}

export async function cambiarEstadoUsuario(id, estado, actor) {
  const idObjetivo = String(id);
  if (estado === false && idObjetivo === String(actor.id)) {
    throw new AppError('No puedes desactivar tu propia cuenta.', 403);
  }
  if (esSuperAdminId(idObjetivo)) {
    throw new AppError('La cuenta de super administrador está protegida.', 403);
  }

  await transaction(async client => {
    await bloquearGobiernoAccesos(client);
    const autoridad = await autorizarGestionAccesos(client, actor, 'Configuración', 'Usuarios', 'Editar');
    const { rows: [objetivo] } = await client.query(`${CONSULTA_USUARIO} FOR UPDATE OF u`, [idObjetivo]);
    if (!objetivo) throw new AppError('Usuario no encontrado.', 404);
    await comprobarDelegacionCuenta(client, autoridad, idObjetivo);
    const antes = await medirContinuidadAdministrativa(client);
    await client.query(
      `UPDATE tb_usuarios
          SET estado = $1, token_version = token_version + CASE WHEN NOT $1 THEN 1 ELSE 0 END
        WHERE id_usuario = $2 AND estado IS DISTINCT FROM $1`,
      [estado, idObjetivo]
    );
    await protegerContinuidadAdministrativa(client, antes);
  });
  return { mensaje: 'Estado del usuario actualizado correctamente.' };
}

export async function cambiarEstadoCliente(id, estado, actor) {
  const idObjetivo = String(id);
  if (estado === false && idObjetivo === String(actor.id)) {
    throw new AppError('No puedes desactivar tu propia cuenta.', 403);
  }
  if (esSuperAdminId(idObjetivo)) throw new AppError('Esta cuenta de cliente está protegida.', 403);

  await transaction(async (client) => {
    await bloquearGobiernoAccesos(client);
    const autoridad = await autorizarGestionAccesos(client, actor, 'Ventas', 'Clientes', 'Editar');
    const { rows: [objetivo] } = await client.query(
      `SELECT r.nombre AS rol, EXISTS (SELECT 1 FROM tb_empleado e WHERE e.id_usuario = u.id_usuario) AS es_empleado
       FROM tb_usuarios u JOIN tb_roles r ON r.id_rol = u.id_rol
       JOIN tb_cliente c ON c.id_usuario = u.id_usuario WHERE u.id_usuario = $1
       FOR UPDATE OF u, c`,
      [idObjetivo]
    );
    if (!objetivo) throw new AppError('Cliente no encontrado.', 404);
    if (!objetivo.es_empleado && objetivo.rol.trim().toLowerCase() !== 'cliente') {
      throw new AppError('Esta cuenta está protegida. Gestiona su estado desde Usuarios.', 403);
    }
    await comprobarDelegacionCuenta(client, autoridad, idObjetivo);
    const antes = await medirContinuidadAdministrativa(client);
    const cambio = await client.query('UPDATE tb_cliente SET estado = $1 WHERE id_usuario = $2 AND estado IS DISTINCT FROM $1', [estado, idObjetivo]);
    if (!objetivo.es_empleado) {
      await client.query(
        `UPDATE tb_usuarios
            SET estado = $1, token_version = token_version + CASE WHEN NOT $1 THEN 1 ELSE 0 END
          WHERE id_usuario = $2 AND estado IS DISTINCT FROM $1`,
        [estado, idObjetivo]
      );
    } else if (estado === false && cambio.rowCount) {
      await client.query('UPDATE tb_usuarios SET token_version = token_version + 1 WHERE id_usuario = $1', [idObjetivo]);
    }
    await protegerContinuidadAdministrativa(client, antes);
  });
  return { mensaje: 'Estado del cliente actualizado correctamente.' };
}
