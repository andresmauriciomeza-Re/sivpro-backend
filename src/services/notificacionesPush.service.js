import AppError from '../errors/AppError.js';
import { query } from '../config/db.js';
import { obtenerMessagingFirebase } from '../config/firebase.js';
import { accesoEfectivoSql } from './auth.service.js';

const TAMANO_LOTE = 500;
const TIPOS_NOTIFICACION = new Set([
  'stock_minimo',
  'stock_agotado',
  'pedido_nuevo',
  'pedido_cancelado_cliente',
  'pedido_confirmado',
  'pago_verificado',
  'pago_rechazado',
  'pedido_estado',
  'pedido_preparacion',
  'pedido_listo',
  'pedido_entregado',
  'pedido_cancelado_admin',
  'pedido_cancelado',
]);

const TOKEN_INVALIDO = new Set([
  'messaging/invalid-registration-token',
  'messaging/registration-token-not-registered',
]);
const estadosStockNotificados = new Map();

function tokensUnicos(tokens) {
  if (!Array.isArray(tokens)) throw new TypeError('Se requiere una lista de tokens FCM.');
  return [...new Set(tokens.filter((token) => typeof token === 'string' && token.trim()))];
}

function validarNotificacion(notificacion) {
  const { eventId, type, title, body } = notificacion;
  if (typeof eventId !== 'string' || !/^[A-Za-z0-9._:-]{1,64}$/.test(eventId)) {
    throw new TypeError('El identificador del evento push no es válido.');
  }
  if (!TIPOS_NOTIFICACION.has(type)) {
    throw new TypeError('El tipo de notificación push no está permitido.');
  }
  if (typeof title !== 'string' || !title.trim() || typeof body !== 'string' || !body.trim()) {
    throw new TypeError('La notificación push requiere título y mensaje.');
  }
  if (notificacion.tag != null &&
      (typeof notificacion.tag !== 'string' || !/^[A-Za-z0-9._:-]{1,64}$/.test(notificacion.tag))) {
    throw new TypeError('La etiqueta de la notificación push no es válida.');
  }
}

export async function enviarNotificacionPush(tokens, notificacion) {
  validarNotificacion(notificacion);
  const destinatarios = tokensUnicos(tokens);
  const resultado = {
    ok: true,
    successCount: 0,
    failureCount: 0,
    invalidTokens: [],
    errorCode: null,
  };
  if (!destinatarios.length) return resultado;

  try {
    const messaging = obtenerMessagingFirebase();
    for (let inicio = 0; inicio < destinatarios.length; inicio += TAMANO_LOTE) {
      const lote = destinatarios.slice(inicio, inicio + TAMANO_LOTE);
      const respuesta = await messaging.sendEachForMulticast({
        tokens: lote,
        notification: {
          title: notificacion.title.trim(),
          body: notificacion.body.trim(),
        },
        data: {
          eventId: notificacion.eventId,
          type: notificacion.type,
          ...Object.fromEntries(
            ['orderId', 'state', 'insumoId', 'stockState']
              .filter((clave) => notificacion[clave] != null)
              .map((clave) => [clave, String(notificacion[clave])]),
          ),
        },
        android: {
          priority: 'high',
          ttl: 60 * 60 * 1000,
          notification: { tag: notificacion.tag ?? notificacion.eventId },
        },
      });

      resultado.successCount += respuesta.successCount;
      resultado.failureCount += respuesta.failureCount;
      respuesta.responses.forEach((entrega, indice) => {
        if (!entrega.success && TOKEN_INVALIDO.has(entrega.error?.code)) {
          resultado.invalidTokens.push(lote[indice]);
        }
      });
    }
  } catch (error) {
    resultado.ok = false;
    resultado.failureCount = destinatarios.length - resultado.successCount;
    resultado.errorCode = error?.code ?? 'FCM_SEND_FAILED';
    console.error('No se pudo enviar la notificación FCM.', {
      codigo: resultado.errorCode,
    });
  }

  if (resultado.failureCount) resultado.ok = false;
  if (!resultado.ok) {
    console.error('Algunas notificaciones FCM no se entregaron.', {
      fallidas: resultado.failureCount,
      tokensInvalidos: resultado.invalidTokens.length,
      codigo: resultado.errorCode,
    });
  }
  return resultado;
}

export async function registrarDispositivoFcm(idUsuario, token, plataforma) {
  const { rows } = await query(
    `INSERT INTO public.tb_dispositivos_usuario AS dispositivo
       (id_usuario, token_fcm, plataforma, estado, fecha_registro, ultima_actualizacion)
     VALUES ($1, $2, $3, TRUE, NOW(), NOW())
     ON CONFLICT (token_fcm) DO UPDATE
       SET id_usuario = EXCLUDED.id_usuario,
           plataforma = EXCLUDED.plataforma,
           estado = TRUE,
           ultima_actualizacion = NOW()
       WHERE dispositivo.id_usuario = EXCLUDED.id_usuario
          OR dispositivo.estado IS FALSE
     RETURNING id_dispositivo`,
    [idUsuario, token, plataforma],
  );
  if (!rows.length) {
    throw new AppError(
      'Este dispositivo ya está vinculado a otra cuenta. Cierra su sesión antes de registrarlo.',
      409,
      'DISPOSITIVO_FCM_VINCULADO',
    );
  }
}

export async function desvincularDispositivoFcm(idUsuario, token) {
  await query(
    `UPDATE public.tb_dispositivos_usuario
        SET estado = FALSE, ultima_actualizacion = NOW()
      WHERE id_usuario = $1 AND token_fcm = $2 AND estado IS TRUE`,
    [idUsuario, token],
  );
}

async function tokensDePersonal(modulo, permiso) {
  const superAdminId = String(process.env.SUPER_ADMIN_ID || '').trim();
  const { rows } = await query(
    `WITH ${accesoEfectivoSql({ parametroSuper: '$1' })},
     personal AS (
       SELECT DISTINCT c.id_usuario
         FROM cuentas c
         JOIN tb_roles rol ON rol.id_rol = c.id_rol_efectivo AND rol.estado
        WHERE lower(btrim(rol.nombre)) IN ('administrador', 'empleado')
          AND EXISTS (
            SELECT 1
              FROM asignaciones a
              JOIN tb_roles_permiso rp ON rp.id_rol = a.id_rol
              JOIN tb_permisos p ON p.id_permiso = rp.id_permiso AND p.estado
              JOIN tb_privilegio pr ON pr.id_privilegio = rp.id_privilegio
             WHERE a.id_usuario = c.id_usuario
               AND p.modulo = $2 AND p.nombre = $3
               AND lower(btrim(pr.nombre)) = 'ver'
          )
     )
     SELECT DISTINCT d.token_fcm
       FROM public.tb_dispositivos_usuario d
       JOIN personal p ON p.id_usuario = d.id_usuario
      WHERE d.estado IS TRUE`,
    [superAdminId, modulo, permiso],
  );
  return rows.map(({ token_fcm }) => token_fcm);
}

async function tokensDelClienteDeVenta(idVenta) {
  const { rows } = await query(
    `SELECT DISTINCT d.token_fcm
       FROM tb_venta v
       JOIN tb_cliente c ON c.id_cliente = v.id_cliente AND c.estado IS TRUE
       JOIN tb_usuarios u ON u.id_usuario = c.id_usuario AND u.estado IS TRUE
       JOIN tb_roles r ON r.id_rol = u.id_rol AND r.estado IS TRUE
       JOIN public.tb_dispositivos_usuario d
         ON d.id_usuario = u.id_usuario AND d.estado IS TRUE
      WHERE v.id_venta = $1 AND lower(btrim(r.nombre)) = 'cliente'`,
    [idVenta],
  );
  return rows.map(({ token_fcm }) => token_fcm);
}

async function enviarA(tokens, notificacion) {
  if (!tokens.length) return false;
  const resultado = await enviarNotificacionPush(tokens, notificacion);
  if (!resultado.invalidTokens.length) return resultado.ok;
  await query(
    `UPDATE public.tb_dispositivos_usuario
        SET estado = FALSE, ultima_actualizacion = NOW()
      WHERE token_fcm = ANY($1::text[]) AND estado IS TRUE`,
    [resultado.invalidTokens],
  );
  return resultado.ok;
}

export async function notificarPersonalPush(modulo, permiso, notificacion) {
  try {
    await enviarA(await tokensDePersonal(modulo, permiso), notificacion);
  } catch (error) {
    console.error('No se pudo preparar una notificación push de personal.', {
      codigo: error?.code ?? 'FCM_RECIPIENTS_FAILED',
    });
  }
}

export async function notificarClientePush(idVenta, notificacion) {
  try {
    await enviarA(await tokensDelClienteDeVenta(idVenta), notificacion);
  } catch (error) {
    console.error('No se pudo preparar una notificación push de pedido.', {
      codigo: error?.code ?? 'FCM_RECIPIENTS_FAILED',
    });
  }
}

export async function notificarInsumosCriticosPush() {
  try {
    const [{ rows }, tokens] = await Promise.all([
      query(
        `SELECT id_insumo, nombre, stock_actual, stock_minimo, unidad_medida
           FROM tb_insumo
          WHERE estado IS TRUE AND stock_actual <= stock_minimo
          ORDER BY id_insumo`,
      ),
      tokensDePersonal('Compras', 'Insumos'),
    ]);
    const estadosActuales = new Map(rows.map((insumo) => [
      String(insumo.id_insumo),
      Number(insumo.stock_actual) <= 0 ? 'agotado' : 'bajo',
    ]));
    for (const id of estadosStockNotificados.keys()) {
      if (!estadosActuales.has(id)) estadosStockNotificados.delete(id);
    }
    if (!rows.length || !tokens.length) return;

    await Promise.all(rows.map(async (insumo) => {
      const agotado = Number(insumo.stock_actual) <= 0;
      const tipo = agotado ? 'stock_agotado' : 'stock_minimo';
      const id = String(insumo.id_insumo);
      const estado = agotado ? 'agotado' : 'bajo';
      if (estadosStockNotificados.get(id) === estado) return;
      estadosStockNotificados.set(id, estado);
      const cantidad = Number(insumo.stock_actual);
      const minimo = Number(insumo.stock_minimo);
      const unidad = insumo.unidad_medida ? ` ${insumo.unidad_medida}` : '';
      let enviado;
      try {
        enviado = await enviarA(tokens, {
          eventId: `insumo:${insumo.id_insumo}`,
          tag: `insumo:${insumo.id_insumo}`,
          type: tipo,
          title: agotado ? 'Insumo agotado' : 'Insumo en nivel mínimo',
          body: agotado
            ? `${insumo.nombre} se agotó.`
            : `${insumo.nombre}: ${cantidad}${unidad} (mínimo ${minimo}${unidad}).`,
          insumoId: insumo.id_insumo,
          stockState: agotado ? 'agotado' : 'bajo',
        });
      } catch (error) {
        if (estadosStockNotificados.get(id) === estado) estadosStockNotificados.delete(id);
        throw error;
      }
      if (!enviado && estadosStockNotificados.get(id) === estado) {
        estadosStockNotificados.delete(id);
      }
    }));
  } catch (error) {
    console.error('No se pudieron preparar los avisos de stock mínimo.', {
      codigo: error?.code ?? 'FCM_STOCK_FAILED',
    });
  }
}
