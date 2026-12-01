
import { pool } from '../config/db.js';
import AppError from '../errors/AppError.js';
import { obtenerPermisos } from './auth.service.js';

const PERIODOS = [
  'hoy',
  'ayer',
  'semana',
  'mes',
];

const formatoCOP = new Intl.NumberFormat('es-CO', {
  style: 'currency',
  currency: 'COP',
});

export const HERRAMIENTAS_CHATBOT = [
  {
    name: 'consultarVentas',
    description:
      'Consulta el total bruto registrado de ventas completadas durante un periodo. No calcula ingresos netos ni ganancias.',

    input_schema: {
      type: 'object',
      properties: {
        periodo: {
          type: 'string',
          enum: PERIODOS,
        },
      },
      required: ['periodo'],
      additionalProperties: false,
    },
  },

  {
    name: 'consultarPedidos',
    description:
      'Consulta la cantidad actual de pedidos pendientes por verificar, en espera o por entregar.',

    input_schema: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
  },

  {
    name: 'solicitarAclaracion',
    description:
      'Utiliza esta operación cuando la pregunta sea ambigua.',

    input_schema: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
  },

  {
    name: 'consultaNoDisponible',
    description:
      'Utiliza esta operación cuando la consulta no esté implementada o esté fuera del alcance administrativo.',

    input_schema: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
  },
];

async function verificarPermisoVentas(usuario) {
  const permisos = await obtenerPermisos(
    usuario.idRol,
    usuario.id
  );

  const permitido = permisos.some(
    (permiso) =>
      permiso.modulo === 'Ventas' &&
      permiso.nombre === 'Ventas' &&
      permiso.privilegios.includes('Ver')
  );

  if (!permitido) {
    throw new AppError(
      'No tienes permiso para consultar ventas.',
      403
    );
  }
}

async function ejecutarLectura(sql, parametros, signal) {
  if (signal?.aborted) {
    throw new AppError('La consulta ha expirado.', 504);
  }

  const client = await pool.connect();

  let transaccionIniciada = false;
  let descartarConexion = false;

  try {
    if (signal?.aborted) {
      throw new AppError('La consulta ha expirado.', 504);
    }

    await client.query('BEGIN READ ONLY');
    transaccionIniciada = true;

    await client.query(
      "SET LOCAL statement_timeout = '3000ms'"
    );

    if (signal?.aborted) {
      throw new AppError('La consulta ha expirado.', 504);
    }

    const resultado = await client.query(
      sql,
      parametros
    );

    await client.query('COMMIT');
    transaccionIniciada = false;

    return resultado.rows;
  } catch (error) {
    if (transaccionIniciada) {
      try {
        await client.query('ROLLBACK');
      } catch {
        descartarConexion = true;
      }
    }

    if (error instanceof AppError) {
      throw error;
    }

    throw new AppError(
      'No fue posible consultar la información.',
      503
    );
  } finally {
    client.release(descartarConexion);
  }
}

export async function consultarVentas(
  parametros,
  usuario,
  signal
) {
  await verificarPermisoVentas(usuario);

  const periodo = parametros?.periodo;

  if (
    !PERIODOS.includes(periodo) ||
    Object.keys(parametros).length !== 1
  ) {
    throw new AppError(
      'El periodo solicitado no es válido.',
      400
    );
  }

  const sql = `
    WITH calendario AS (
      SELECT
        (CURRENT_TIMESTAMP AT TIME ZONE
          'America/Bogota')::date AS hoy
    ),
    limites AS (
      SELECT
        CASE $1::text
          WHEN 'hoy' THEN hoy
          WHEN 'ayer' THEN hoy - 1
          WHEN 'semana' THEN
            date_trunc('week', hoy::timestamp)::date
          WHEN 'mes' THEN
            date_trunc('month', hoy::timestamp)::date
        END AS inicio,
        CASE $1::text
          WHEN 'ayer' THEN hoy
          ELSE hoy + 1
        END AS fin
      FROM calendario
    )
    SELECT
      COUNT(*)::integer AS cantidad,
      COALESCE(SUM(v.monto), 0)::text AS total
    FROM tb_venta v
    CROSS JOIN limites l
    WHERE v.fecha >= l.inicio
      AND v.fecha < l.fin
      AND v.estado = $2
  `;

  const filas = await ejecutarLectura(
    sql,
    [periodo, 'Completado'],
    signal
  );

  const resultado = filas[0];

  const cantidad = Number(resultado.cantidad);
  const total = Number(resultado.total);

  if (
    !Number.isSafeInteger(cantidad) ||
    !Number.isFinite(total) ||
    total < 0 ||
    total > Number.MAX_SAFE_INTEGER / 100
  ) {
    throw new AppError(
      'No fue posible verificar el resultado.',
      502
    );
  }

  if (cantidad === 0) {
    return {
      type: 'empty',
      message:
        'No se encontraron ventas completadas durante el periodo solicitado.',
    };
  }

  const nombresPeriodo = {
    hoy: 'Hoy',
    ayer: 'Ayer',
    semana: 'Esta semana',
    mes: 'Este mes',
  };

  return {
    type: 'success',

    message:
      `${nombresPeriodo[periodo]} se registraron ` +
      `${cantidad} ventas actualmente completadas.\n\n` +
      `Total bruto registrado: ${formatoCOP.format(total)}.`,
  };
}

export async function consultarPedidos(
  parametros,
  usuario,
  signal
) {
  await verificarPermisoVentas(usuario);

  if (Object.keys(parametros ?? {}).length !== 0) {
    throw new AppError('Parámetros no válidos.', 400);
  }

  const filas = await ejecutarLectura(
    `
      SELECT
        estado,
        COUNT(*)::integer AS cantidad
      FROM tb_venta
      WHERE estado = ANY($1::text[])
      GROUP BY estado
      ORDER BY estado
    `,
    [
      [
        'Por verificar',
        'En espera',
        'Por entregar',
      ],
    ],
    signal
  );

  if (filas.length === 0) {
    return {
      type: 'empty',
      message: 'Actualmente no tienes pedidos pendientes.',
    };
  }

  const total = filas.reduce(
    (suma, fila) => suma + Number(fila.cantidad),
    0
  );

  const detalle = filas
    .map((fila) => `${fila.estado}: ${fila.cantidad}`)
    .join('\n');

  return {
    type: 'success',
    message:
      `Actualmente hay ${total} pedidos pendientes.\n\n` +
      detalle,
  };
}

export async function ejecutarHerramienta(
  nombre,
  parametros,
  usuario,
  signal
) {
  switch (nombre) {
    case 'consultarVentas':
      return consultarVentas(
        parametros,
        usuario,
        signal
      );

    case 'consultarPedidos':
      return consultarPedidos(
        parametros,
        usuario,
        signal
      );

    case 'solicitarAclaracion':
    case 'consultaNoDisponible':
      if (!parametros || typeof parametros !== 'object' ||
          Array.isArray(parametros) || Object.keys(parametros).length !== 0) {
        throw new AppError('Par?metros no v?lidos.', 400);
      }
      return nombre === 'solicitarAclaracion'
        ? {
            type: 'clarification',
            message: '?Puedes especificar qu? informaci?n deseas consultar y de qu? periodo?',
          }
        : {
            type: 'error',
            message: 'Esta consulta todav?a no est? disponible en el asistente.',
          };

    default:
      throw new AppError(
        'La operaci?n solicitada no est? permitida.',
        400
      );
  }
}
