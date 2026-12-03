
import AppError from '../errors/AppError.js';
import { ejecutarLectura, verificarPermisoLectura } from './chatbotLectura.service.js';

import { tablaChatbot } from './chatbotResultados.service.js';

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
    parametersJsonSchema: {
      type: 'object',
      properties: {
        periodo: { type: 'string', enum: PERIODOS },
      },
      required: ['periodo'],
      additionalProperties: false,
    },
  },
  {
    name: 'consultarPedidos',
    description:
      'Consulta la cantidad actual de pedidos pendientes por verificar, en espera o por entregar.',
  },
  {
    name: 'solicitarAclaracion',
    description: 'Usa esta operación si la pregunta es ambigua o si falta el periodo de ventas.',
  },
  {
    name: 'consultaNoDisponible',
    description:
      'Usa esta operación cuando la consulta no esté implementada o esté fuera del alcance administrativo.',
  },
];

const permisoVentas = [['Ventas', 'Ventas']];

export async function consultarVentas(
  parametros,
  usuario,
  signal,
  permisos
) {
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

  await verificarPermisoLectura(usuario, permisoVentas, permisos);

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
      COUNT(v.id_venta)::integer AS cantidad,
      COALESCE(SUM(v.monto), 0)::text AS total,
      MIN(l.inicio)::text AS desde, (MIN(l.fin) - 1)::text AS hasta
    FROM limites l
    LEFT JOIN tb_venta v ON v.fecha >= l.inicio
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

  const intervalo = { desde: resultado.desde ?? null, hasta: resultado.hasta ?? null };
  const definicion = 'Ventas actualmente completadas, por fecha registrada';
  const data = {
    indicadores: [
      { id: 'ventas_total', etiqueta: 'Total bruto', valor: resultado.total, unidad: 'moneda', moneda: 'COP', periodo: intervalo, definicion },
      { id: 'ventas_cantidad', etiqueta: 'Ventas completadas', valor: cantidad, unidad: 'registro', periodo: intervalo, definicion },
    ],
    sugerencias: ['Compara ventas de hoy con ayer', ...(permisos?.some((p) =>
      p.modulo === 'Producción' && p.nombre === 'Productos' && p.privilegios.includes('Ver')) ? ['Productos más vendidos'] : []), 'Lista los pagos pendientes']
      .map((pregunta) => ({ etiqueta: pregunta, pregunta })),
  };
  if (cantidad === 0) {
    return {
      type: 'empty',
      message:
        'No se encontraron ventas completadas durante el periodo solicitado.',
      data,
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
    data,
    message:
      `${nombresPeriodo[periodo]} se registraron ` +
      `${cantidad} ventas actualmente completadas.\n\n` +
      `Total bruto registrado: ${formatoCOP.format(total)}.`,
  };
}

export async function consultarPedidos(
  parametros,
  usuario,
  signal,
  permisos
) {
  if (Object.keys(parametros ?? {}).length !== 0) {
    throw new AppError('Parámetros no válidos.', 400);
  }

  await verificarPermisoLectura(usuario, permisoVentas, permisos);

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
    data: { tabla: tablaChatbot(filas), indicadores: [
      { id: 'pedidos_pendientes', etiqueta: 'Pedidos pendientes', valor: total, unidad: 'registro',
        definicion: 'Pedidos Por verificar, En espera o Por entregar' },
    ], sugerencias: [{ etiqueta: 'Lista los pedidos pendientes', pregunta: 'Lista los pedidos pendientes' }] },
    message:
      `Actualmente hay ${total} pedidos pendientes.\n\n` +
      detalle,
  };
}

export async function ejecutarHerramienta(nombre, parametros, usuario, signal, permisos) {
  if (!HERRAMIENTAS_CHATBOT.some((herramienta) => herramienta.name === nombre)) {
    throw new AppError('La operación solicitada no está permitida.', 400);
  }
  if (!parametros || typeof parametros !== 'object' || Array.isArray(parametros) ||
      (nombre !== 'consultarVentas' && Object.keys(parametros).length !== 0)) {
    throw new AppError('Parámetros no válidos.', 400);
  }

  switch (nombre) {
    case 'consultarVentas':
      return consultarVentas(parametros, usuario, signal, permisos);
    case 'consultarPedidos':
      return consultarPedidos(parametros, usuario, signal, permisos);
    case 'solicitarAclaracion':
      return {
        type: 'clarification',
        message: '¿Puedes especificar qué información deseas consultar y de qué periodo?',
      };
    case 'consultaNoDisponible':
      return {
        type: 'error',
        message: 'Puedes consultar ventas por periodo y pedidos pendientes. Formula la pregunta sin datos privados ni detalles de registros.',
      };
  }
}
