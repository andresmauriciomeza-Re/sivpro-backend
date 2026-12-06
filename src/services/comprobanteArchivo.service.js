import { createHmac, randomUUID } from 'node:crypto';
import jwt from 'jsonwebtoken';
import AppError from '../errors/AppError.js';
import { query, transaction } from '../config/db.js';
import { obtenerPermisos } from './auth.service.js';
import { idReferenciaComprobante, origenPublicoComprobantes } from '../validators/file.validator.js';

const VIGENCIA_ACCESO_SEGUNDOS = 120;
const AUDIENCIA = 'sivpro:comprobantes:v1';
const ruta = id => '/api/comprobantes/' + id;
const archivoNoDisponible = () => new AppError('Comprobante no disponible.', 404, 'COMPROBANTE_NO_DISPONIBLE');

export async function guardarComprobantePrivado(idUsuario, { buffer, mimetype }) {
  const id = randomUUID();
  const url = origenPublicoComprobantes() + ruta(id);
  await transaction(async client => {
    // Serializa la cuota de borradores por usuario incluso si hay varias instancias de la API.
    await client.query('SELECT id_usuario FROM tb_usuarios WHERE id_usuario = $1 FOR UPDATE', [idUsuario]);
    await client.query(`
      DELETE FROM tb_comprobante_archivo WHERE id_cargador = $1 AND id_venta IS NULL
         AND registro_expira <= clock_timestamp()
    `, [idUsuario]);
    const { rows: [pendientes] } = await client.query(`
      SELECT count(*)::int AS total FROM tb_comprobante_archivo
       WHERE id_cargador = $1 AND id_venta IS NULL
    `, [idUsuario]);
    if (pendientes.total >= 5) {
      throw new AppError('Hay demasiados comprobantes pendientes de registrar.', 429, 'COMPROBANTES_PENDIENTES_LIMITE');
    }
    await client.query(`
      INSERT INTO tb_comprobante_archivo (id_archivo, id_cargador, mime, contenido)
      VALUES ($1, $2, $3, $4)
    `, [id, idUsuario, mimetype, buffer]);
  });
  return { url, publicId: id };
}

export async function asociarComprobante(client, referencia, idUsuario, idVenta) {
  const id = idReferenciaComprobante(referencia);
  if (!id) throw archivoNoDisponible();
  const { rowCount } = await client.query(`
    UPDATE tb_comprobante_archivo SET id_venta = $3
     WHERE id_archivo = $1 AND id_cargador = $2 AND id_venta IS NULL
       AND registro_expira > clock_timestamp()
  `, [id, idUsuario, idVenta]);
  if (!rowCount) throw archivoNoDisponible();
}

async function autorizarComprobante(id, usuario) {
  if (!idReferenciaComprobante(ruta(id))) throw archivoNoDisponible();
  const { rows: [archivo] } = await query(`
    SELECT a.id_venta, a.id_cargador, c.id_usuario AS titular, c.estado AS cliente_activo
      FROM tb_comprobante_archivo a
      LEFT JOIN tb_venta v ON v.id_venta = a.id_venta
      LEFT JOIN tb_cliente c ON c.id_cliente = v.id_cliente
     WHERE a.id_archivo = $1 AND (a.id_venta IS NOT NULL OR a.registro_expira > clock_timestamp())
  `, [id]);
  if (!archivo) throw archivoNoDisponible();
  if (archivo.id_venta === null) {
    if (archivo.id_cargador === String(usuario.id)) return;
    throw archivoNoDisponible();
  }
  if (archivo.cliente_activo && String(archivo.titular) === String(usuario.id)) return;
  const permisos = await obtenerPermisos(usuario.idRol, usuario.id);
  if (!permisos.some(p => p.modulo === 'Ventas' && p.nombre === 'Ventas' && p.privilegios.includes('Ver'))) {
    throw archivoNoDisponible();
  }
}

function claveAcceso() {
  // La separación de claves impide usar el permiso de descarga como JWT de sesión.
  return createHmac('sha256', process.env.JWT_SECRET).update(AUDIENCIA).digest();
}

export async function emitirAccesoComprobante(id, usuario, version) {
  await autorizarComprobante(id, usuario);
  const permiso = jwt.sign({ archivo: id, version }, claveAcceso(), {
    algorithm: 'HS256', audience: AUDIENCIA, subject: String(usuario.id), expiresIn: VIGENCIA_ACCESO_SEGUNDOS,
  });
  return { url: ruta(id) + '/archivo?permiso=' + permiso, vigencia_segundos: VIGENCIA_ACCESO_SEGUNDOS };
}

export async function descargarComprobantePrivado(id, permiso, usuario, version) {
  await autorizarComprobante(id, usuario);
  let datos;
  try {
    datos = jwt.verify(permiso, claveAcceso(), {
      algorithms: ['HS256'], audience: AUDIENCIA, subject: String(usuario.id),
    });
  } catch (error) {
    if (error.name === 'TokenExpiredError') {
      throw new AppError('Solicita un nuevo acceso al comprobante.', 410, 'COMPROBANTE_ACCESO_VENCIDO');
    }
    throw new AppError('Acceso al comprobante inválido.', 403, 'COMPROBANTE_ACCESO_INVALIDO');
  }
  if (datos.archivo !== id || datos.version !== version) {
    throw new AppError('Acceso al comprobante inválido.', 403, 'COMPROBANTE_ACCESO_INVALIDO');
  }
  const { rows: [archivo] } = await query(
    'SELECT mime, contenido FROM tb_comprobante_archivo WHERE id_archivo = $1', [id]
  );
  if (!archivo) throw archivoNoDisponible();
  return archivo;
}
