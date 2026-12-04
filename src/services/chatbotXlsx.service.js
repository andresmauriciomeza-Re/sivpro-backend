import ExcelJS from 'exceljs';

const ROJO = 'FF991B1B';
const COP = '"COP $" #,##0.00;[Red]("COP $" #,##0.00)';
const DECIMAL = '#,##0.########';
const zona = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/Bogota', dateStyle: 'short', timeStyle: 'medium', hourCycle: 'h23',
});

const MONEDA = new Set('total promedio precio_unitario precio_venta precio_grande costo_unitario saldo confirmado mano_obra_hora tarifa_gas_m3 diferencia'.split(' '));
const NUMERICO = new Set('id venta id_venta cantidad minimo stock stock_partes disponibles_mediana disponibles_grande cantidad_estimada cantidad_real cantidad_afectada unidades unidades_base rendimiento version compras pendientes pedidos consumo_gas_m3_hora margen_ganancia variacionPorcentual'.split(' '));
const ETIQUETAS = { id: 'ID', id_venta: 'ID de venta', horaRecogida: 'Hora de recogida',
  variacionPorcentual: 'Variación (%)', tamano: 'Tamaño', metodos: 'Métodos de pago',
  mano_obra_hora: 'Mano de obra por hora', unidad_medida: 'Unidad de medida',
};

function nombreColumna(clave) {
  return ETIQUETAS[clave] ?? clave[0].toUpperCase() + clave.slice(1).replaceAll('_', ' ');
}

function ponerValor(celda, valor, clave, moneda) {
  if (valor == null) return;
  if ((moneda || MONEDA.has(clave) || NUMERICO.has(clave)) && /^-?\d+(?:\.\d+)?$/.test(String(valor))) {
    const numero = Number(valor);
    if (Number.isFinite(numero) && Math.abs(numero) < 1e15) {
      celda.value = numero;
      celda.numFmt = moneda || MONEDA.has(clave) ? COP : DECIMAL;
      return;
    }
  }
  if (clave === 'fecha' && typeof valor === 'string' && /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}:\d{2})?$/.test(valor)) {
    const fecha = new Date(valor.length === 10 ? valor + 'T00:00:00Z' : valor + 'Z');
    if (Number.isFinite(fecha.getTime())) {
      celda.value = fecha;
      celda.numFmt = valor.length === 10 ? 'dd/mm/yyyy' : 'dd/mm/yyyy hh:mm:ss';
      return;
    }
  }
  // Las cadenas se escriben como celdas de texto, incluso si empiezan por =, +, - o @.
  celda.value = valor;
}

function tabla(hoja, columnas, filas) {
  const encabezado = hoja.addRow(columnas.map(({ etiqueta }) => etiqueta));
  encabezado.height = 21;
  encabezado.eachCell((celda) => {
    celda.font = { color: { argb: 'FFFFFFFF' }, bold: true };
    celda.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: ROJO } };
  });
  columnas.forEach(({ etiqueta }, indice) => {
    hoja.getColumn(indice + 1).width = Math.max(17, Math.min(48, etiqueta.length + 6));
  });
  for (const fila of filas) {
    const renglon = hoja.addRow([]);
    columnas.forEach(({ clave, moneda }, indice) => {
      const celda = renglon.getCell(indice + 1);
      ponerValor(celda, fila[clave], clave, moneda || (clave === 'valor' && fila.unidad === 'COP'));
      celda.border = { bottom: { style: 'hair', color: { argb: 'FFE5E7EB' } } };
      const columna = hoja.getColumn(indice + 1);
      const longitud = String(fila[clave] ?? '').length;
      if (longitud + 3 > columna.width) columna.width = Math.min(48, longitud + 3);
    });
  }
  if (filas.length) {
    hoja.autoFilter = { from: { row: encabezado.number, column: 1 }, to: { row: hoja.rowCount, column: columnas.length } };
    hoja.views = [{ state: 'frozen', ySplit: encabezado.number }];
  }
}

export function periodoReporte({ desde, hasta } = {}) {
  return desde && hasta ? (desde === hasta ? desde : desde + ' a ' + hasta) : 'Sin periodo especificado';
}

export async function generarXlsx({ plan, fecha, origen }) {
  const libro = new ExcelJS.Workbook();
  libro.creator = 'SIVPRO';
  libro.created = fecha;
  const resumen = libro.addWorksheet('Resumen');
  resumen.getColumn(1).width = 28;
  resumen.getColumn(2).width = 78;
  const titulo = resumen.addRow(['SIVPRO | ' + plan.titulo]);
  titulo.font = { color: { argb: ROJO }, size: 18, bold: true };
  resumen.addRows([
    ['Módulo', plan.modulo],
    ['Generado (Bogotá)', zona.format(fecha)],
    ['Origen', origen === 'resultado_anterior' ? 'Resultado anterior de la conversación' : 'Consulta ejecutada al generar el archivo'],
    ['Periodo', periodoReporte(plan.periodo)],
    ...(plan.periodo2 ? [['Periodo de comparación', periodoReporte(plan.periodo2)]] : []),
    ...Object.entries(plan.filtros).map(([clave, valor]) => [nombreColumna(clave), valor]),
    ['Filas de detalle', plan.filas.length],
    ...(plan.truncado ? [['Límite aplicado', plan.limite]] : []),
    ...(plan.vacio ? [['Resultado', 'Sin registros para los filtros solicitados']] : []),
  ]);
  if (plan.indicadores.length) {
    resumen.addRow([]);
    const columnas = [{ clave: 'indicador', etiqueta: 'Indicador' }, { clave: 'valor', etiqueta: 'Valor' },
      { clave: 'unidad', etiqueta: 'Unidad' }, { clave: 'periodo', etiqueta: 'Periodo' }];
    tabla(resumen, columnas, plan.indicadores);
  }
  if (plan.comparacion) {
    const hoja = libro.addWorksheet('Comparación');
    tabla(hoja, ['periodo', 'total', 'diferencia', 'variacionPorcentual'].map((clave) =>
      ({ clave, etiqueta: nombreColumna(clave) })), plan.comparacion);
  }
  const detalle = libro.addWorksheet('Datos');
  tabla(detalle, plan.columnas.map((clave) => ({ clave, etiqueta: nombreColumna(clave) })), plan.filas);
  return Buffer.from(await libro.xlsx.writeBuffer());
}
