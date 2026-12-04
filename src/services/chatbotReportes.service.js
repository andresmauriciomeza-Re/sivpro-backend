import { randomUUID } from 'node:crypto';
import AppError from '../errors/AppError.js';
import { fechaHoraBogota } from '../utils/produccion.js';
import { idConversacionValido } from './chatbotConversacion.service.js';
import { tienePermisosLectura } from './chatbotLectura.service.js';
import { generarXlsx } from './chatbotXlsx.service.js';

export const MAX_FILAS_REPORTE = 250;
export const MIME_XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const VIGENCIA_MS = 5 * 60_000;
const MAX_BYTES = 512 * 1024;
const MAX_BYTES_DATOS = 384 * 1024;
const CAPACIDAD = 36;
const MAX_POR_USUARIO = 4;

const VENTAS = 'Ventas';
const PEDIDOS = 'Pedidos';
const PAGOS = 'Pagos';
const COMPRAS = 'Compras';
const PRODUCCION = 'Producción';
const INSUMOS = 'Insumos';
const PRODUCTOS = 'Productos';
const proyecciones = {
  consultarVentas: [VENTAS, 'Ventas completadas', ''],
  listarVentas: [VENTAS, 'Listado de ventas', 'id fecha estado total'],
  resumirVentas: [VENTAS, 'Resumen de ventas completadas', 'periodo cantidad total promedio'],
  serieVentas: [VENTAS, 'Serie diaria de ventas', 'fecha cantidad total'],
  metodosPagoVentas: [PAGOS, 'Métodos de pago', 'metodo cantidad total'],
  consultarPagos: [PAGOS, 'Pagos registrados', 'venta metodo estado confirmado saldo'],
  pagosPendientes: [PAGOS, 'Pagos pendientes', 'id id_venta metodo saldo'],
  productosVendidos: [VENTAS, 'Productos vendidos', 'nombre tamano cantidad total lineas'],
  listarPedidos: [PEDIDOS, 'Pedidos registrados', 'id fecha estado total cliente metodos horaRecogida cantidad'],
  consultarPedidos: [PEDIDOS, 'Pedidos pendientes', 'estado cantidad'],
  detallarPedido: [PEDIDOS, 'Líneas del pedido', 'nombre tamano cantidad precio_unitario total'],
  produccionPedido: [PRODUCCION, 'Producción vinculada al pedido', 'id estado insumos'],
  consultarProduccion: [PRODUCCION, 'Órdenes de producción', 'id fecha hora tipo estado cantidad'],
  detallarProduccion: [PRODUCCION, 'Detalle de producción', 'id nombre tamano unidad cantidad_estimada cantidad_real insumos'],
  consultarInsumosProduccion: [PRODUCCION, 'Insumos de producción', 'id fecha nombre unidad cantidad stock faltante'],
  listarCompras: [COMPRAS, 'Listado de compras', 'id fecha estado total proveedor'],
  resumirCompras: [COMPRAS, 'Resumen de compras recibidas', 'periodo cantidad total'],
  consultarOrdenesCompra: [COMPRAS, 'Órdenes de compra', 'id fecha total proveedor estado'],
  consultarInsumosComprados: [COMPRAS, 'Insumos comprados', 'id fecha nombre cantidad medida unidades_base unidad_base costo_unitario'],
  consultarInsumos: [INSUMOS, 'Existencias de insumos activos', 'id nombre stock minimo unidad categoria'],
  categoriasInsumos: [INSUMOS, 'Categorías de insumos', 'nombre'],
  consultarPresentaciones: [INSUMOS, 'Presentaciones de insumos', 'nombre unidad presentacion unidades_base'],
  proveedoresInsumo: ['Proveedores', 'Proveedores del insumo', 'id proveedor estado compras fecha'],
  consultarProveedores: ['Proveedores', 'Proveedores registrados', 'id nombre nombre_comercial estado'],
  consultarProductos: [PRODUCTOS, 'Productos y categorías', 'id nombre estado categoria precio_venta precio_grande stock stock_partes disponibles_mediana disponibles_grande'],
  historialProducto: [PRODUCTOS, 'Historial de ventas del producto', 'id fecha nombre tamano cantidad total'],
  consultarClientes: ['Clientes', 'Clientes registrados', 'id nombre estado pendientes pedidos cantidad'],
  consultarDevoluciones: ['Devoluciones', 'Devoluciones registradas', 'id venta fecha estado tipo total unidades motivos productos cantidad'],
  consultarFichas: ['Fichas técnicas', 'Fichas técnicas vigentes', 'id nombre version rendimiento medida componente cantidad unidad'],
  consultarCostosProduccion: ['Costos', 'Parámetros de costos', 'mano_obra_hora tarifa_gas_m3 consumo_gas_m3_hora margen_ganancia'],
  consultarEmpleados: ['Empleados', 'Empleados por estado', 'estado cantidad'],
  consultarNoConformes: [PRODUCCION, 'Productos no conformes', 'id nombre fecha estado cantidad_afectada unidad_medida'],
  consultarUsuarios: ['Usuarios', 'Usuarios por rol y estado', 'rol estado cantidad'],
  consultarRoles: ['Roles', 'Roles registrados', 'nombre estado'],
  consultarPermisos: ['Permisos', 'Privilegios asignados a roles', 'rol modulo permiso privilegios'],
};

export function esHerramientaReporte(nombre) {
  return Object.hasOwn(proyecciones, nombre);
}

const filtrosPublicos = 'periodo estado modo nombre producto cliente insumo activo activos categorias programados programadas id limite conteo resumen ascendente mayor menor mostrarCliente mostrarProveedor frecuentes pendientes consumo insumos pedido promedio unidades pedidosCliente ids insumoId'.split(' ');

function valorSeguro(valor) {
  if (typeof valor === 'string') return valor.replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\uFFFE\uFFFF]/g, '').slice(0, 300);
  if (typeof valor === 'boolean' || (typeof valor === 'number' && Number.isFinite(valor))) return valor;
  if (Array.isArray(valor)) return valorSeguro(valor.slice(0, 20).map((parte) =>
    parte && typeof parte === 'object' && !Array.isArray(parte)
      ? [parte.nombre, parte.cantidad, parte.unidad].map(valorSeguro).filter((v) => v != null).join(' ')
      : valorSeguro(parte)).filter((v) => v != null).join(' · '));
  return null;
}

export function prepararDatosReporte({ herramienta, argumentos, resultado, permisos, limite, extendido }) {
  if (!esHerramientaReporte(herramienta)) return null;
  const [modulo, titulo, campos] = proyecciones[herramienta];
  const datos = resultado.data ?? {};
  const filas = (extendido ? datos.serie?.puntos : undefined) ?? datos.rows ??
    datos.tabla?.filas.map((fila) => Object.fromEntries(datos.tabla.columnas.map(({ id }, i) => [id, fila[i]]))) ?? [];
  const claves = campos ? campos.split(' ') : [];
  const columnas = claves.filter((clave) => filas.some((fila) => fila[clave] != null));
  const periodos = datos.comparacion?.periodos ?? [datos.serie?.periodo ?? datos.indicadores?.[0]?.periodo];
  const intervalo = periodos[0] ?? { desde: argumentos.desde, hasta: argumentos.hasta };
  const periodo2 = periodos[1] ?? (argumentos.desde2 ? { desde: argumentos.desde2, hasta: argumentos.hasta2 } : null);
  const formatoPeriodo = (p) => p?.desde && p?.hasta ? p.desde + ' – ' + p.hasta : null;
  const indicadores = (datos.indicadores ?? []).map(({ etiqueta, valor, unidad, moneda, periodo }) => ({
    indicador: valorSeguro(etiqueta), valor: valorSeguro(valor),
    unidad: moneda ?? valorSeguro(unidad), periodo: formatoPeriodo(periodo),
  }));
  const comparacion = datos.comparacion?.periodos.map((periodo, i) => ({
    periodo: formatoPeriodo(periodo), total: datos.comparacion.valores[i],
    diferencia: i === 0 ? datos.comparacion.diferencia : null,
    variacionPorcentual: i === 0 ? datos.comparacion.variacionPorcentual : null,
  }));
  const truncado = filas.length > MAX_FILAS_REPORTE;
  const registros = filas.slice(0, MAX_FILAS_REPORTE);
  if (['listarVentas', 'listarCompras', 'consultarOrdenesCompra', 'detallarPedido'].includes(herramienta) && registros.length) {
    const centavos = registros.map(({ total }) => total == null ? NaN : Math.round(Number(total) * 100));
    const suma = centavos.reduce((a, b) => a + b, 0);
    if (centavos.every(Number.isSafeInteger) && Number.isSafeInteger(suma)) {
      indicadores.push({ indicador: 'Total de las filas exportadas', valor: suma / 100, unidad: 'COP', periodo: formatoPeriodo(intervalo) });
    }
  }
  return {
    modulo, titulo, periodo: intervalo, periodo2, permisos, limite, truncado, vacio: resultado.type === 'empty',
    filtros: Object.fromEntries(filtrosPublicos.filter((clave) => argumentos[clave] != null)
      .map((clave) => [clave, valorSeguro(argumentos[clave])])),
    columnas: columnas.length ? columnas : claves.length ? claves : ['resultado'],
    filas: registros.map((fila) =>
      Object.fromEntries(columnas.map((clave) => [clave, valorSeguro(fila[clave])]))),
    indicadores, comparacion,
  };
}

export function crearServicioReportes({ ahora = Date.now, escribir = generarXlsx } = {}) {
  const reportes = new Map();
  const generando = new Set();
  const durante = new Map();

  function vigente(reporte, instante) {
    return reporte.vence > instante && !reporte.cierre?.aborted;
  }

  function retirar(id) {
    const previo = reportes.get(id);
    if (!previo) return;
    clearTimeout(previo.temporizador);
    previo.cierre?.removeEventListener('abort', previo.retirar);
    reportes.delete(id);
  }

  async function generar({ plan, usuario, permisos, conversacion, signal, origen }) {
    verificarPermisoReporte(plan.permisos, permisos);
    const idUsuario = String(usuario.id);
    const instante = ahora();
    for (const [id, reporte] of reportes) if (!vigente(reporte, instante)) retirar(id);
    for (const [id, usos] of durante) if (usos.at(-1) <= instante - VIGENCIA_MS) durante.delete(id);
    const usos = (durante.get(idUsuario) ?? []).filter((uso) => uso > instante - VIGENCIA_MS);
    if (generando.has(idUsuario) || generando.size >= 2 || reportes.size + generando.size >= CAPACIDAD ||
        usos.length >= MAX_POR_USUARIO || (!durante.has(idUsuario) && durante.size >= 256)) {
      throw new AppError('Se alcanzó el cupo temporal de reportes. Intenta más tarde.', 429, 'REPORTE_CUPO');
    }

    comprobarPlazo(signal);
    if (Buffer.byteLength(JSON.stringify(plan)) > MAX_BYTES_DATOS) {
      throw new AppError('Los datos superan el tamaño permitido. Reduce el alcance del reporte.', 413, 'REPORTE_TAMANO');
    }
    generando.add(idUsuario);
    durante.set(idUsuario, [...usos, instante]);
    try {
      const fecha = new Date(instante);
      const archivo = await escribir({ plan, fecha, origen });
      comprobarPlazo(signal);
      if (!Buffer.isBuffer(archivo) || !archivo.length) throw new AppError('No se pudo generar el archivo Excel.', 503, 'REPORTE_GENERACION');
      if (archivo.length > MAX_BYTES) throw new AppError('El archivo supera el tamaño permitido. Reduce el alcance del reporte.', 413, 'REPORTE_TAMANO');
      const id = randomUUID();
      const vence = ahora() + VIGENCIA_MS;
      const nombre = 'SIVPRO-' + plan.modulo.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-zA-Z]+/g, '-') +
        '-' + fechaHoraBogota(fecha).fecha + '-' + id.slice(0, 8) + '.xlsx';
      const resumen = {
        id, nombre, mime: MIME_XLSX, tamanoBytes: archivo.length, registros: plan.filas.length, estado: 'listo',
        descarga: '/api/chatbot/reportes/' + id, generadoEn: fecha.toISOString(),
        expiraEn: new Date(vence).toISOString(), origen, truncado: plan.truncado, limite: plan.limite,
      };
      const cierre = conversacion?.controller.signal;
      const retirarReporte = () => retirar(id);
      const temporizador = setTimeout(retirarReporte, VIGENCIA_MS);
      temporizador.unref();
      cierre?.addEventListener('abort', retirarReporte, { once: true });
      reportes.set(id, { resumen, archivo, vence, idUsuario, permisos: plan.permisos, cierre, temporizador, retirar: retirarReporte });
      return resumen;
    } catch (error) {
      if (error instanceof AppError) throw error;
      throw new AppError('No se pudo generar el archivo Excel.', 503, 'REPORTE_GENERACION');
    } finally {
      generando.delete(idUsuario);
    }
  }

  function descargar(id, usuario, permisos) {
    if (!idConversacionValido(id)) throw new AppError('Identificador de reporte inválido.', 400, 'REPORTE_ID');
    const reporte = reportes.get(id);
    if (reporte && !vigente(reporte, ahora())) retirar(id);
    if (!reportes.has(id) || reporte.idUsuario !== String(usuario.id)) {
      throw new AppError('El reporte no está disponible. Genera uno nuevo si ya venció.', 404, 'REPORTE_NO_DISPONIBLE');
    }
    verificarPermisoReporte(reporte.permisos, permisos);
    return { resumen: reporte.resumen, archivo: reporte.archivo };
  }

  return { generar, descargar };
}

export function verificarPermisoReporte(requeridos, permisos) {
  if (!tienePermisosLectura(permisos, requeridos)) {
    throw new AppError('No tienes los permisos vigentes para este reporte.', 403, 'REPORTE_PERMISO');
  }
}

function comprobarPlazo(signal) {
  if (signal?.aborted) throw new AppError('La generación del reporte superó el plazo permitido.', 504, 'REPORTE_PLAZO');
}

export const reportesChatbot = crearServicioReportes();
