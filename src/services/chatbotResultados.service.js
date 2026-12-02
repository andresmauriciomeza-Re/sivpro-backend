const MAX_FILAS = 20;
const MAX_COLUMNAS = 16;
const MAX_TEXTO = 300;
const IMPORTES = new Set(['total', 'promedio', 'precio_unitario', 'saldo', 'costo_unitario']);
const ETIQUETAS = { id: 'ID', total: 'Total', cantidad: 'Cantidad', horaRecogida: 'Hora de recogida',
  precio_unitario: 'Precio unitario', costo_unitario: 'Costo unitario', fecha: 'Fecha', estado: 'Estado' };

function escalar(valor) {
  if (typeof valor === 'string') return valor.slice(0, MAX_TEXTO);
  if (typeof valor === 'number' && Number.isFinite(valor)) return valor;
  if (typeof valor === 'boolean') return valor;
  return null;
}

export function tablaChatbot(filas) {
  const acotadas = filas.slice(0, MAX_FILAS);
  const claves = [...new Set(acotadas.flatMap((fila) => Object.keys(fila)))].filter((clave) =>
    /^[a-z][a-z0-9_]{0,39}$/i.test(clave) &&
    acotadas.every((fila) => fila[clave] == null || escalar(fila[clave]) !== null)).slice(0, MAX_COLUMNAS);
  if (!claves.length) return undefined;
  return {
    columnas: claves.map((id) => {
      const valores = acotadas.map((fila) => fila[id]).filter((valor) => valor != null);
      const decimal = IMPORTES.has(id) && valores.length && valores.every((valor) => /^-?\d+(\.\d+)?$/.test(String(valor)));
      const tipo = decimal ? 'decimal' : valores.length && valores.every((valor) => typeof valor === 'number') ? 'numero'
        : valores.length && valores.every((valor) => typeof valor === 'boolean') ? 'booleano' : 'texto';
      return { id, etiqueta: ETIQUETAS[id] ?? id.replaceAll('_', ' '), tipo, ...(decimal && { moneda: 'COP' }) };
    }),
    filas: acotadas.map((fila) => claves.map((clave) => escalar(fila[clave]))),
    limite: MAX_FILAS,
  };
}

export function metricasMonetarias(filas, args, definicion) {
  const periodos = [
    { desde: args.desde ?? null, hasta: args.hasta ?? null },
    { desde: args.desde2, hasta: args.hasta2 },
  ];
  const indicadores = filas.flatMap(({ cantidad, total, promedio }, i) => [
    { id: 'total', etiqueta: 'Total', valor: total, unidad: 'moneda', moneda: 'COP', definicion, periodo: periodos[i] },
    { id: 'cantidad', etiqueta: 'Cantidad de registros', valor: Number(cantidad), unidad: 'registro', definicion, periodo: periodos[i] },
    ...(args.promedio && promedio != null ? [{ id: 'promedio', etiqueta: 'Promedio por venta', valor: promedio,
      unidad: 'moneda', moneda: 'COP', definicion, periodo: periodos[i] }] : []),
  ]);
  if (filas.length !== 2) return { indicadores };
  const [actual, base] = filas.map(({ total }) => Math.round(Number(total) * 100));
  const dias = ({ desde, hasta }) => (Date.parse(hasta) - Date.parse(desde)) / 86400000 + 1;
  const diferencia = actual - base;
  const mismaDuracion = dias(periodos[0]) === dias(periodos[1]);
  const disponible = filas.some(({ cantidad }) => Number(cantidad) > 0) && Number.isSafeInteger(diferencia);
  return { indicadores, comparacion: {
    periodos, valores: filas.map(({ total }) => total), unidad: 'moneda', moneda: 'COP',
    mismaDuracion, estado: disponible ? 'disponible' : 'sin_datos',
    diferencia: disponible ? (diferencia / 100).toFixed(2) : null,
    variacionPorcentual: disponible && mismaDuracion && base > 0 ? Math.round(diferencia / base * 10000) / 100 : null,
  } };
}
