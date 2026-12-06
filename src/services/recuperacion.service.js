import bcrypt from 'bcryptjs';
import crypto from 'node:crypto';
import AppError from '../errors/AppError.js';
import { query, transaction } from '../config/db.js';
import { CUENTA_ACTIVA } from './activacion.service.js';
import { enviarAvisoCambioContrasena, enviarCodigoRecuperacion } from './mail.service.js';
import { reservarIntentoVerificacion } from '../utils/recoveryLimiter.js';

const CODIGO_INVALIDO = 'El código es incorrecto o venció.';
const CONTRASENA_ACTUALIZADA = 'Contraseña actualizada. Ya puedes iniciar sesión.';
const SIN_BASE_DE_DATOS = 'No se pudo conectar con la base de datos.';
const HASH_FALSO = bcrypt.hashSync(crypto.randomBytes(32).toString('hex'), 10);

const CUENTA_RECUPERABLE = `
  ${CUENTA_ACTIVA} AND u.contrasena IS NOT NULL AND u.token_activacion IS NULL
  AND NOT EXISTS (
    SELECT 1 FROM tb_usuarios otra
     WHERE otra.id_usuario <> u.id_usuario AND LOWER(BTRIM(otra.correo)) = LOWER(BTRIM(u.correo))
  )
`;

const CONSULTA_CUENTA = `
  SELECT u.id_usuario, u.correo, u.codigo_recuperacion, u.token_version
    FROM tb_usuarios u
   WHERE LOWER(BTRIM(u.correo)) = LOWER(BTRIM($1)) AND ${CUENTA_RECUPERABLE}
`;

const ACTUALIZAR_CODIGO = `
  UPDATE tb_usuarios u
     SET codigo_recuperacion = $1, codigo_expira = clock_timestamp() + INTERVAL '15 minutes'
   WHERE u.id_usuario = $2 AND u.correo = $3 AND u.token_version = $4
     AND u.codigo_recuperacion IS NOT DISTINCT FROM $5 AND ${CUENTA_RECUPERABLE}
   RETURNING u.correo, u.nombre
`;

const CODIGO_VIGENTE = `
  u.id_usuario = $2 AND u.codigo_recuperacion = $3 AND u.correo = $4 AND u.token_version = $5
  AND u.codigo_expira > clock_timestamp() AND ${CUENTA_RECUPERABLE}
`;

const ANULAR_CODIGO = `
  UPDATE tb_usuarios u SET codigo_recuperacion = $1, codigo_expira = NULL
   WHERE ${CODIGO_VIGENTE}
`;

const RESTABLECER_CONTRASENA = `
  UPDATE tb_usuarios u
     SET contrasena = $1, token_version = token_version + 1,
         codigo_recuperacion = NULL, codigo_expira = NULL
   WHERE ${CODIGO_VIGENTE}
   RETURNING u.correo, u.nombre
`;

async function buscarCuenta(correo, exigeCodigo = false) {
  const sql = exigeCodigo
    ? `${CONSULTA_CUENTA} AND u.codigo_recuperacion IS NOT NULL AND u.codigo_expira > clock_timestamp()`
    : CONSULTA_CUENTA;
  const { rows } = await query(sql, [correo]);
  return rows[0];
}

export async function procesarSolicitudRecuperacion(correo) {
  const cuenta = await buscarCuenta(correo);
  if (!cuenta) return;

  const codigo = String(crypto.randomInt(0, 1000000)).padStart(6, '0');
  const hash = await bcrypt.hash(codigo, 10);
  const { rows: [destino] } = await query(ACTUALIZAR_CODIGO, [
    hash, cuenta.id_usuario, cuenta.correo, cuenta.token_version, cuenta.codigo_recuperacion,
  ]);
  if (destino) await enviarCodigoRecuperacion(destino.correo, destino.nombre, codigo);
}

async function validarCodigoActivo(correo, codigo) {
  const cuenta = await buscarCuenta(correo, true);
  const claveIntento = cuenta ? cuenta.codigo_recuperacion : correo.trim().toLowerCase();
  const finalizar = reservarIntentoVerificacion(claveIntento);
  let valido = false;
  let agotado;
  try {
    const coincide = await bcrypt.compare(codigo, cuenta?.codigo_recuperacion ?? HASH_FALSO);
    valido = Boolean(cuenta && coincide);
  } finally {
    agotado = finalizar(valido);
  }
  if (valido) return cuenta;
  if (agotado && cuenta) {
    await query(ANULAR_CODIGO, [null, cuenta.id_usuario, cuenta.codigo_recuperacion, cuenta.correo, cuenta.token_version]);
  }
  if (agotado) throw new AppError('Demasiados intentos. Solicita un código nuevo.', 429);
  throw new AppError(CODIGO_INVALIDO, 400);
}

function errorRecuperacion(error) {
  if (error instanceof AppError) return error;
  return new AppError(SIN_BASE_DE_DATOS, 503, 'RECUPERACION_NO_DISPONIBLE');
}

export async function verificarCodigoRecuperacion(correo, codigo) {
  try {
    await validarCodigoActivo(correo, codigo);
    return { valido: true };
  } catch (error) {
    throw errorRecuperacion(error);
  }
}

export async function restablecerContrasena(correo, codigo, contrasena, requestId) {
  try {
    const cuenta = await validarCodigoActivo(correo, codigo);
    const hashContrasena = await bcrypt.hash(contrasena, 10);
    const actualizada = await transaction(async (client) => {
      // La expiración se comprueba después de adquirir el bloqueo de la cuenta.
      await client.query('SELECT id_usuario FROM tb_usuarios WHERE id_usuario = $1 FOR UPDATE', [cuenta.id_usuario]);
      const { rows: [usuario] } = await client.query(RESTABLECER_CONTRASENA, [
        hashContrasena, cuenta.id_usuario, cuenta.codigo_recuperacion, cuenta.correo, cuenta.token_version,
      ]);
      if (!usuario) throw new AppError(CODIGO_INVALIDO, 400);
      return usuario;
    });

    void enviarAvisoCambioContrasena(actualizada).catch(() => {
      console.error('Aviso de cambio de contraseña fallido', { requestId, codigo: 'RECUPERACION_AVISO_FALLIDO' });
    });
    return { mensaje: CONTRASENA_ACTUALIZADA };
  } catch (error) {
    throw errorRecuperacion(error);
  }
}
