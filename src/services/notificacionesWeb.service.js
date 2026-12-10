import { query } from '../config/db.js';
import { accesoEfectivoSql, obtenerPermisos, rolBaseEfectivo } from './auth.service.js';
import { emitirNotificacion } from './eventos.service.js';

const PERMISOS_MODULO = {
  Ventas: { modulo: 'Ventas', nombre: 'Ventas' },
  Insumos: { modulo: 'Compras', nombre: 'Insumos' },
  'Orden de Producción': { modulo: 'Producción', nombre: 'Orden de Producción' },
};
const estadosStockNotificados = new Map();

function registrarError(error, contexto) {
  console.error(`No se pudo procesar ${contexto} de notificaciones web.`, {
    codigo: error?.code ?? 'NOTIFICACIONES_WEB_ERROR',
  });
}

function modulosPermitidos(permisos) {
  return [...new Set(permisos
    .filter((permiso) => permiso.privilegios.includes('Ver'))
    .flatMap((permiso) => Object.entries(PERMISOS_MODULO)
      .filter(([, requerido]) =>
        requerido.modulo === permiso.modulo && requerido.nombre === permiso.nombre)
      .map(([modulo]) => modulo)))];
}

async function destinatariosDelModulo(modulo) {
  const permiso = PERMISOS_MODULO[modulo];
  if (!permiso) return [];
  const superAdminId = String(process.env.SUPER_ADMIN_ID || '').trim();
  const { rows } = await query(
    `WITH ${accesoEfectivoSql({ parametroSuper: '$1' })}
     SELECT DISTINCT c.id_usuario
       FROM cuentas c
       JOIN tb_roles rol ON rol.id_rol = c.id_rol_efectivo AND rol.estado
       JOIN asignaciones a ON a.id_usuario = c.id_usuario
       JOIN tb_roles_permiso rp ON rp.id_rol = a.id_rol
       JOIN tb_permisos p ON p.id_permiso = rp.id_permiso AND p.estado
       JOIN tb_privilegio pr ON pr.id_privilegio = rp.id_privilegio
      WHERE lower(btrim(rol.nombre)) IN ('administrador', 'empleado')
        AND p.modulo = $2 AND p.nombre = $3
        AND lower(btrim(pr.nombre)) = 'ver'`,
    [superAdminId, permiso.modulo, permiso.nombre],
  );
  return rows.map(({ id_usuario }) => String(id_usuario));
}

export async function notificarPersonalWeb({ modulo, titulo, mensaje, tipo, referencia = null, claveEvento }) {
  try {
    const destinatarios = await destinatariosDelModulo(modulo);
    if (!destinatarios.length) return true;
    const { rows } = await query(
      `INSERT INTO public.tb_notificaciones
         (id_usuario, titulo, mensaje, tipo, modulo, id_referencia, clave_evento)
       SELECT destino.id_usuario, $2, $3, $4, $5, $6, $7
         FROM unnest($1::varchar[]) AS destino(id_usuario)
       ON CONFLICT (id_usuario, clave_evento) DO NOTHING
       RETURNING id_usuario`,
      [
        destinatarios,
        String(titulo).slice(0, 150),
        String(mensaje),
        String(tipo).slice(0, 50),
        modulo,
        referencia == null ? null : String(referencia),
        String(claveEvento),
      ],
    );
    for (const { id_usuario: idUsuario } of rows) emitirNotificacion(idUsuario);
    return true;
  } catch (error) {
    registrarError(error, 'el envío');
    return false;
  }
}

export async function obtenerNotificacionesUsuario(idUsuario, permisos) {
  const modulos = modulosPermitidos(permisos);
  if (!modulos.length) return [];
  const { rows } = await query(
    `SELECT id_notificacion AS id, titulo, mensaje, tipo, modulo,
            id_referencia AS "idReferencia", leida,
            fecha_creacion AS "fechaCreacion"
       FROM public.tb_notificaciones
      WHERE id_usuario = $1 AND modulo = ANY($2::text[])
      ORDER BY fecha_creacion DESC, id_notificacion DESC
      LIMIT 100`,
    [idUsuario, modulos],
  );
  return rows;
}

export async function contarNotificacionesNoLeidas(idUsuario, permisos) {
  const modulos = modulosPermitidos(permisos);
  if (!modulos.length) return 0;
  const { rows } = await query(
    `SELECT count(*)::int AS cantidad
       FROM public.tb_notificaciones
      WHERE id_usuario = $1 AND leida IS FALSE AND modulo = ANY($2::text[])`,
    [idUsuario, modulos],
  );
  return rows[0].cantidad;
}

export async function marcarNotificacionLeida(idUsuario, idNotificacion, permisos) {
  const modulos = modulosPermitidos(permisos);
  const { rows } = await query(
    `UPDATE public.tb_notificaciones
        SET leida = TRUE, fecha_lectura = COALESCE(fecha_lectura, NOW())
      WHERE id_notificacion = $1 AND id_usuario = $2 AND modulo = ANY($3::text[])
      RETURNING id_notificacion AS id, leida`,
    [idNotificacion, idUsuario, modulos],
  );
  if (rows[0]) emitirNotificacion(idUsuario);
  return rows[0] ?? null;
}

export async function marcarTodasNotificacionesLeidas(idUsuario, permisos) {
  const modulos = modulosPermitidos(permisos);
  if (!modulos.length) return 0;
  const { rowCount } = await query(
    `UPDATE public.tb_notificaciones
        SET leida = TRUE, fecha_lectura = COALESCE(fecha_lectura, NOW())
      WHERE id_usuario = $1 AND leida IS FALSE AND modulo = ANY($2::text[])`,
    [idUsuario, modulos],
  );
  if (rowCount) emitirNotificacion(idUsuario);
  return rowCount;
}

export async function validarAccesoNotificaciones(usuario) {
  const rolEfectivo = await rolBaseEfectivo(usuario.idRol, usuario.id);
  const rol = String(rolEfectivo.nombre ?? '').trim().toLowerCase();
  if (!['administrador', 'empleado'].includes(rol)) return null;
  return obtenerPermisos(usuario.idRol, usuario.id, rolEfectivo);
}

export async function notificarInsumosCriticosWeb() {
  try {
    const { rows } = await query(
      `SELECT id_insumo, nombre, stock_actual, stock_minimo, unidad_medida
         FROM tb_insumo
        WHERE estado IS TRUE AND stock_actual <= stock_minimo
        ORDER BY id_insumo`,
    );
    const actuales = new Map(rows.map((insumo) => [
      String(insumo.id_insumo),
      Number(insumo.stock_actual) <= 0
        ? 'agotado'
        : Number(insumo.stock_actual) === Number(insumo.stock_minimo)
          ? 'minimo'
          : 'bajo',
    ]));
    for (const id of estadosStockNotificados.keys()) {
      if (!actuales.has(id)) estadosStockNotificados.delete(id);
    }

    await Promise.all(rows.map(async (insumo) => {
      const id = String(insumo.id_insumo);
      const estado = actuales.get(id);
      if (estadosStockNotificados.get(id) === estado) return;
      estadosStockNotificados.set(id, estado);
      const cantidad = Number(insumo.stock_actual);
      const minimo = Number(insumo.stock_minimo);
      const unidad = insumo.unidad_medida ? ` ${insumo.unidad_medida}` : '';
      const agotado = estado === 'agotado';
      const titulo = agotado
        ? 'Insumo agotado'
        : estado === 'minimo'
          ? 'Insumo alcanzó el stock mínimo'
          : 'Insumo con existencias bajas';
      const mensaje = agotado
        ? `${insumo.nombre} se agotó.`
        : `${insumo.nombre}: ${cantidad}${unidad} (mínimo ${minimo}${unidad}).`;
      const registrado = await notificarPersonalWeb({
        modulo: 'Insumos',
        titulo,
        mensaje,
        tipo: estado === 'minimo' ? 'stock_minimo' : `stock_${estado}`,
        referencia: id,
        claveEvento: `insumo:${id}:${estado}:${cantidad}:${minimo}`,
      });
      if (!registrado && estadosStockNotificados.get(id) === estado) estadosStockNotificados.delete(id);
    }));
  } catch (error) {
    registrarError(error, 'la evaluación de stock');
  }
}
