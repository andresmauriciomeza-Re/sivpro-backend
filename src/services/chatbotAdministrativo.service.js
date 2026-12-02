import AppError from '../errors/AppError.js';
import { ESTADOS_VENTA } from '../config/ventas.js';
import { formatearFechaHora } from '../utils/hora.js';
import { esFechaChatbot } from './chatbotIntenciones.service.js';
import { ejecutarLectura, verificarPermisoLectura } from './chatbotLectura.service.js';

import { distanciaNombre } from './chatbotPropuestas.service.js';
import { normalizarNombrePedido } from './chatbotBorradores.service.js';
import { tablaChatbot, metricasMonetarias } from './chatbotResultados.service.js';

const VENTAS = ['Ventas', 'Ventas'];
const CLIENTES = ['Ventas', 'Clientes'];
const COMPRAS = ['Compras', 'Compra'];
const ORDEN_COMPRA = ['Compras', 'Orden de Compra'];
const PROVEEDORES = ['Compras', 'Proveedores'];
const INSUMOS = ['Compras', 'Insumos'];
const PRODUCCION = ['Producción', 'Orden de Producción'];
const PRODUCTOS = ['Producción', 'Productos'];
const NO_CONFORMES = ['Producción', 'Producto No Conforme'];
const CONSULTAS_POR_PROVEEDOR = ['listarCompras', 'resumirCompras', 'consultarOrdenesCompra', 'consultarInsumosComprados'];
const BUSQUEDAS = {
  consultarInsumos: 'SELECT nombre FROM tb_insumo WHERE estado AND ',
  consultarProductos: 'SELECT nombre FROM tb_productos WHERE ',
  consultarClientes: 'SELECT u.nombre AS nombre FROM tb_cliente c JOIN tb_usuarios u USING(id_usuario) WHERE ',
  consultarProveedores: 'SELECT nombre FROM tb_proveedores WHERE ',
};
const CAMPO_BUSQUEDA = { consultarClientes: 'u.nombre' };
const USUARIOS = ['Configuración', 'Usuarios'];
const ROLES = ['Configuración', 'Roles'];
const PENDIENTES = [ESTADOS_VENTA.POR_VERIFICAR, ESTADOS_VENTA.EN_ESPERA, ESTADOS_VENTA.POR_ENTREGAR];
const ESTADOS_PEDIDOS = [...Object.values(ESTADOS_VENTA), 'pendientes'];
const ESTADOS_PRODUCCION = ['Pendiente', 'En proceso', 'Completada', 'Cancelada'];
const cop = new Intl.NumberFormat('es-CO', { style: 'currency', currency: 'COP' });

const limite = (valor) => Number.isInteger(valor) && valor >= 1 && valor <= 20;
const id = (valor) => Number.isInteger(valor) && valor >= 1 && valor <= 2147483647;
const texto = (valor) => typeof valor === 'string' && /^[\p{L}\p{M} .&'-]{2,100}$/u.test(valor);
const booleano = (valor) => typeof valor === 'boolean';
const esUnoDe = (...valores) => (valor) => valores.includes(valor);
const periodo = { desde: esFechaChatbot, hasta: esFechaChatbot };
const comparacion = { ...periodo, desde2: esFechaChatbot, hasta2: esFechaChatbot };
const estados = { estado: esUnoDe(...ESTADOS_PEDIDOS) };

function validarArgumentos(argumentos, campos) {
  if (!argumentos || typeof argumentos !== 'object' || Array.isArray(argumentos) ||
    Object.entries(argumentos).some(([clave, valor]) => !Object.hasOwn(campos, clave) ||
      (valor !== undefined && !campos[clave](valor)))) {
    throw new AppError('Los filtros de la consulta no son válidos.', 400);
  }
  for (const [desde, hasta] of [[argumentos.desde, argumentos.hasta], [argumentos.desde2, argumentos.hasta2]]) {
    if (Boolean(desde) !== Boolean(hasta) || desde > hasta ||
        (desde && new Date(hasta) - new Date(desde) > 366 * 86400000)) {
      throw new AppError('Indica un rango de fechas válido de hasta 367 días.', 400);
    }
  }
  if (argumentos.desde2 && !argumentos.desde) throw new AppError('Indica los dos periodos a comparar.', 400);
}

// Los fragmentos SQL proceden de este catálogo. Los filtros y límites se enlazan
// como parámetros, incluso cuando se usan nombres de registros.
function filtrosFecha(columna, indice = 1) {
  return '($' + indice + '::date IS NULL OR ' + columna + ' >= $' + indice + '::date)' +
    ' AND ($' + (indice + 1) + '::date IS NULL OR ' + columna + ' < $' + (indice + 1) + '::date + 1)';
}

function fechas(args) { return [args.desde ?? null, args.hasta ?? null]; }
function estadoLista(estado) { return estado === 'pendientes' ? PENDIENTES : estado ? [estado] : null; }
function dinero(valor) {
  const numero = Number(valor);
  if (valor == null || !Number.isFinite(numero) || Math.abs(numero) > Number.MAX_SAFE_INTEGER / 100) {
    throw new AppError('No fue posible verificar el valor monetario.', 502);
  }
  return cop.format(numero);
}

function datos(titulo, filas, linea) {
  if (!filas.length) return { type: 'empty', message: 'No se encontraron registros para esta consulta.' };
  return { type: 'success', message: titulo + '\n\n' + filas.map(linea).join('\n'), data: { rows: filas, tabla: tablaChatbot(filas) } };
}

function etiquetaFecha(desde, hasta) {
  if (!desde) return 'Todos los registros';
  const inicio = formatearFechaHora(desde);
  return desde === hasta ? inicio : inicio + ' a ' + formatearFechaHora(hasta);
}

function resumenMonetario(titulo, filas, args) {
  const grupos = filas.map((fila) => ({
    periodo: fila.orden === 1 ? etiquetaFecha(args.desde, args.hasta) : etiquetaFecha(args.desde2, args.hasta2),
    cantidad: fila.cantidad,
    total: fila.total,
    ...(args.promedio && { promedio: fila.promedio }),
  }));
  const hayDatos = grupos.some((grupo) => Number(grupo.cantidad) > 0);
  const resultado = datos(titulo, hayDatos ? grupos : [], (f) => f.periodo + ': ' + f.cantidad + ' registros · ' + dinero(f.total) +
    (f.promedio == null ? '' : ' · Promedio por venta: ' + dinero(f.promedio)));
  return { ...resultado, data: { ...resultado.data, ...metricasMonetarias(grupos, args, titulo) } };
}

async function consultarTotales(consultar, args, titulo, sql, estado, nombre) {
  const primera = fechas(args);
  const segunda = [args.desde2 ?? null, args.hasta2 ?? null];
  const filas = await consultar(sql, [...primera, ...segunda, Boolean(args.desde2), estado, ...(nombre ? [args.entidadId ?? null] : [])]);
  return resumenMonetario(titulo, filas, args);
}

const ordenes = {
  listarPedidos: {
    descripcion: 'Lista pedidos registrados o vuelve a consultar pedidos de una selección.',
    permisos: [VENTAS], campos: { ...periodo, ...estados, ids: (v) => Array.isArray(v) && v.length > 0 && v.length <= 20 && v.every(id), nombre: texto, limite, mayor: booleano, mostrarCliente: booleano, conteo: booleano, programados: booleano },
    async ejecutar(consultar, a) {
      if (a.conteo) {
        const filas = await consultar('SELECT v.estado,COUNT(*)::int AS cantidad FROM tb_venta v' +
          ' LEFT JOIN tb_cliente c ON c.id_cliente=v.id_cliente LEFT JOIN tb_usuarios u ON u.id_usuario=c.id_usuario' +
          ' WHERE ' + filtrosFecha('v.fecha') +
          ' AND ($3::text[] IS NULL OR v.estado = ANY($3)) AND ($4::int IS NULL OR v.id_cliente=$4)' +
          ' GROUP BY v.estado ORDER BY v.estado', [...fechas(a), estadoLista(a.estado), a.entidadId ?? null]);
        return datos('Cantidad de pedidos por estado', filas, (f) => f.estado + ': ' + f.cantidad);
      }
      const filas = await consultar(
        'SELECT v.id_venta AS id, to_char(v.fecha, \'YYYY-MM-DD"T"HH24:MI:SS\') AS fecha, v.estado, v.monto AS total,' +
          ' CASE WHEN $7 THEN u.nombre END AS cliente, mp.metodos, CASE WHEN v.venta_local IS NOT TRUE THEN v.hora_recogida::text END AS "horaRecogida" FROM tb_venta v' +
          ' LEFT JOIN tb_cliente c ON c.id_cliente=v.id_cliente LEFT JOIN tb_usuarios u ON u.id_usuario=c.id_usuario' +
          ' LEFT JOIN LATERAL (SELECT array_agg(DISTINCT tipo ORDER BY tipo) AS metodos FROM tb_pagos WHERE id_venta=v.id_venta) mp ON TRUE' +
          ' WHERE ' + filtrosFecha('v.fecha') +
          ' AND ($3::text[] IS NULL OR v.estado = ANY($3)) AND ($4::int[] IS NULL OR v.id_venta = ANY($4))' +
          ' AND ($5::int IS NULL OR v.id_cliente=$5) AND (NOT $9::boolean OR (v.venta_local IS NOT TRUE AND v.hora_recogida IS NOT NULL))' +
          ' ORDER BY CASE WHEN $8 THEN v.monto END DESC NULLS LAST, v.fecha DESC, v.id_venta DESC LIMIT $6',
        [...fechas(a), estadoLista(a.estado), a.ids ?? null, a.entidadId ?? null, a.mayor ? 1 : a.limite ?? 5, Boolean(a.mostrarCliente), Boolean(a.mayor), Boolean(a.programados)]);
      return datos(a.mayor ? 'Pedido de mayor valor de la lista' : 'Pedidos registrados', filas, (f) =>
        '#' + f.id + ' · ' + formatearFechaHora(f.fecha) + ' · ' + f.estado + ' · ' + dinero(f.total) +
        (a.mostrarCliente ? ' · Cliente: ' + (f.cliente ?? 'Sin nombre registrado') : '') +
        (f.horaRecogida ? ' · Recogida: ' + f.horaRecogida : '') +
        (f.metodos?.length ? ' · Método registrado: ' + f.metodos.join(', ') : ''));
    },
  },
  detallarPedido: {
    descripcion: 'Consulta los productos, cantidades y valores de un pedido.',
    permisos: [VENTAS], campos: { id, limite },
    async ejecutar(q, a) {
      if (!a.id) throw new AppError('Indica el número de pedido.', 400);
      const filas = await q(
        'SELECT p.nombre, d.tamano, d.cantidad, d.precio_unitario, d.sub_total AS total FROM tb_detalle_venta d' +
          ' JOIN tb_productos p ON p.id_producto=d.id_producto WHERE d.id_venta=$1 ORDER BY d.id_detalle_venta LIMIT $2',
        [a.id, a.limite ?? 20]);
      return datos('Productos del pedido #' + a.id, filas, (f) =>
        f.nombre + (f.tamano ? ' · ' + f.tamano : '') + ' × ' + f.cantidad + ' · ' + dinero(f.total));
    },
  },
  listarVentas: {
    descripcion: 'Lista ventas recientes o filtradas por estado.',
    permisos: [VENTAS], campos: { ...periodo, ...estados, limite },
    async ejecutar(q, a) {
      const filas = await q(
        'SELECT id_venta AS id, to_char(fecha, \'YYYY-MM-DD"T"HH24:MI:SS\') AS fecha, estado, monto AS total' +
          ' FROM tb_venta WHERE ' + filtrosFecha('fecha') + ' AND ($3::text[] IS NULL OR estado=ANY($3))' +
          ' ORDER BY fecha DESC, id_venta DESC LIMIT $4', [...fechas(a), estadoLista(a.estado), a.limite ?? 5]);
      return datos('Ventas registradas', filas, (f) => '#' + f.id + ' · ' + formatearFechaHora(f.fecha) + ' · ' + f.estado + ' · ' + dinero(f.total));
    },
  },
  resumirVentas: {
    descripcion: 'Calcula y compara el total bruto de ventas completadas.',
    permisos: [VENTAS], campos: { ...comparacion, promedio: booleano },
    ejecutar: (q, a) => consultarTotales(q, a, 'Total bruto de ventas completadas',
      'SELECT 1 AS orden, COUNT(*)::int AS cantidad, COALESCE(SUM(monto),0)::text AS total, ROUND(AVG(monto),2)::text AS promedio FROM tb_venta WHERE estado=$6 AND ' + filtrosFecha('fecha') +
      ' UNION ALL SELECT 2, COUNT(*)::int, COALESCE(SUM(monto),0)::text, ROUND(AVG(monto),2)::text FROM tb_venta WHERE estado=$6 AND ' + filtrosFecha('fecha', 3) + ' HAVING $5 ORDER BY orden',
      ESTADOS_VENTA.COMPLETADO, false),
  },
  serieVentas: {
    descripcion: 'Consulta una serie diaria de ventas completadas.',
    permisos: [VENTAS], campos: periodo,
    async ejecutar(q, a) {
      if (!a.desde || Date.parse(a.hasta) - Date.parse(a.desde) >= 31 * 86400000) {
        throw new AppError('Indica un periodo de hasta 31 días para la serie diaria.', 400);
      }
      const filas = await q(
        'SELECT fecha::date::text AS fecha, COUNT(*)::int AS cantidad, SUM(monto)::text AS total' +
          ' FROM tb_venta WHERE estado=$3 AND ' + filtrosFecha('fecha') +
          ' GROUP BY fecha::date ORDER BY fecha::date LIMIT 31',
        [...fechas(a), ESTADOS_VENTA.COMPLETADO]);
      const resultado = datos('Serie diaria de ventas completadas', filas.slice(0, 20),
        (f) => f.fecha + ' · ' + f.cantidad + ' ventas · ' + dinero(f.total));
      return { ...resultado, data: { ...resultado.data, serie: {
        id: 'ventas_completadas', granularidad: 'dia', moneda: 'COP', periodo: a, puntos: filas,
      } } };
    },
  },
  productosVendidos: {
    descripcion: 'Identifica los productos más vendidos por unidades de ventas completadas.',
    permisos: [VENTAS], campos: { ...periodo, limite, ascendente: booleano },
    async ejecutar(q, a) {
      const filas = await q(
        'SELECT p.nombre, d.tamano, SUM(d.cantidad)::text AS cantidad, SUM(d.sub_total)::text AS total' +
          ' FROM tb_detalle_venta d JOIN tb_venta v ON v.id_venta=d.id_venta JOIN tb_productos p ON p.id_producto=d.id_producto' +
          ' WHERE v.estado=$3 AND ' + filtrosFecha('v.fecha') +
          ' GROUP BY p.id_producto,p.nombre,d.tamano ORDER BY SUM(d.cantidad) ' + (a.ascendente ? 'ASC' : 'DESC') + ',p.id_producto,d.tamano LIMIT $4',
        [...fechas(a), ESTADOS_VENTA.COMPLETADO, a.limite ?? 10]);
      return datos(a.ascendente ? 'Productos menos vendidos por unidades (con ventas)' : 'Productos más vendidos por unidades', filas, (f) => f.nombre + (f.tamano ? ' · ' + f.tamano : '') + ': ' + f.cantidad + ' unidades · ' + dinero(f.total));
    },
  },
  pagosPendientes: {
    descripcion: 'Lista pagos pendientes de ventas vigentes.',
    permisos: [VENTAS], campos: { ...periodo, limite },
    async ejecutar(q, a) {
      const filas = await q(
        'SELECT p.id_pago AS id, p.id_venta, p.tipo AS metodo, p.faltante AS saldo FROM tb_pagos p' +
          ' JOIN tb_venta v USING(id_venta) WHERE p.estado=$3 AND v.estado<>$4 AND ' + filtrosFecha('v.fecha') +
          ' ORDER BY v.fecha DESC,p.id_pago DESC LIMIT $5',
        [...fechas(a), 'Pendiente', ESTADOS_VENTA.ANULADO, a.limite ?? 10]);
      return datos('Pagos pendientes · fecha de venta', filas, (f) =>
        'Venta #' + f.id_venta + ' · ' + f.metodo + (f.saldo == null ? '' : ' · Saldo registrado: ' + dinero(f.saldo)));
    },
  },
  produccionPedido: {
    descripcion: 'Consulta órdenes de producción vinculadas a un pedido y sus requerimientos registrados.',
    permisos: [VENTAS, PRODUCCION], campos: { id },
    async ejecutar(q, a) {
      if (!a.id) throw new AppError('Indica el número de pedido.', 400);
      const filas = await q('SELECT id_orden_produccion AS id, estado, insumos_requeridos FROM tb_orden_produccion' +
        ' WHERE id_venta=$1 ORDER BY id_orden_produccion DESC LIMIT 10', [a.id]);
      return datos('Producción vinculada al pedido #' + a.id, filas.map(({ id, estado, insumos_requeridos }) =>
        ({ id, estado, insumos: proyectarRequeridos(insumos_requeridos) })),
      (f) => '#' + f.id + ' · ' + f.estado + ' · ' +
        (f.insumos.map((i) => i.nombre + ': ' + i.cantidad + ' ' + i.unidad).join(', ') || 'Sin requerimientos registrados'));
    },
  },
  metodosPagoVentas: {
    descripcion: 'Agrupa los pagos confirmados por método según la fecha registrada del pago.',
    permisos: [VENTAS], campos: periodo,
    async ejecutar(q, a) {
      const filas = await q(
        'SELECT tipo AS metodo, COUNT(*)::int AS cantidad, SUM(monto_confirmado)::text AS total FROM tb_pagos' +
          ' WHERE estado=$3 AND monto_confirmado IS NOT NULL AND ' + filtrosFecha('fecha') + ' GROUP BY tipo ORDER BY tipo',
        [...fechas(a), 'Verificado']);
      return datos('Pagos verificados por método · Importes confirmados, sin descontar devoluciones', filas,
        (f) => f.metodo + ': ' + f.cantidad + ' pagos · ' + dinero(f.total));
    },
  },
  consultarProduccion: {
    descripcion: 'Resume el estado de las órdenes de producción según la fecha solicitada.',
    permisos: [PRODUCCION], campos: { ...periodo, estado: esUnoDe(...ESTADOS_PRODUCCION), limite, resumen: booleano, programadas: booleano },
    async ejecutar(q, a) {
      const condicion = ' WHERE ' + filtrosFecha('fecha_solicitada') +
        ' AND ($3::text IS NULL OR estado=$3) AND (NOT $4::boolean OR (fecha_solicitada >= (now() AT TIME ZONE \'America/Bogota\')::date AND estado=$5))';
      const params = [...fechas(a), a.estado ?? null, Boolean(a.programadas), 'Pendiente'];
      const titulo = 'Producción por fecha solicitada' + (a.desde ? ' · ' + etiquetaFecha(a.desde, a.hasta) : '');
      if (a.resumen) {
        const filas = await q('SELECT estado, COUNT(*)::int AS cantidad FROM tb_orden_produccion' + condicion + ' GROUP BY estado ORDER BY estado', params);
        if (!filas.length) return datos(titulo, [], () => '');
        const total = filas.reduce((suma, f) => suma + Number(f.cantidad), 0);
        return datos(titulo + ' · ' + total + ' órdenes', filas, (f) => f.estado + ': ' + f.cantidad);
      }
      const filas = await q('SELECT id_orden_produccion AS id, fecha_solicitada::text AS fecha, tipo, estado FROM tb_orden_produccion' +
        condicion + ' ORDER BY fecha_solicitada DESC,hora_solicitada DESC NULLS LAST,id_orden_produccion DESC LIMIT $6', [...params, a.limite ?? 10]);
      return datos(titulo, filas, (f) => '#' + f.id + ' · ' + formatearFechaHora(f.fecha) + ' · ' + f.tipo + ' · ' + f.estado);
    },
  },
  detallarProduccion: {
    descripcion: 'Consulta cantidades de las líneas de producción o insumos requeridos registrados.',
    permisos: [PRODUCCION], campos: { ...periodo, id, limite, insumos: booleano, estado: esUnoDe(...ESTADOS_PRODUCCION) },
    async ejecutar(q, a) {
      if (!a.id && !a.desde) throw new AppError('Indica la orden o un periodo de producción.', 400);
      if (a.insumos) {
        const filas = await q(
          'SELECT id_orden_produccion AS id, insumos_requeridos FROM tb_orden_produccion WHERE ' + filtrosFecha('fecha_solicitada') +
          ' AND ($3::int IS NULL OR id_orden_produccion=$3) AND ($5::text IS NULL OR estado=$5) ORDER BY fecha_solicitada DESC,id_orden_produccion DESC LIMIT $4',
          [...fechas(a), a.id ?? null, Math.min(a.limite ?? 10, 10), a.estado ?? null]);
        return datos('Insumos requeridos guardados en las órdenes', filas.map(({ id, insumos_requeridos }) => ({
          id, insumos: proyectarRequeridos(insumos_requeridos),
        })), (f) => '#' + f.id + ' · ' + (f.insumos.map((i) => i.nombre + ': ' + i.cantidad + ' ' + i.unidad).join(', ') || 'Sin requerimientos registrados'));
      }
      const filas = await q(
        'SELECT o.id_orden_produccion AS id, d.nombre, d.tamano, d.unidad, d.cantidad_estimada, d.cantidad_real' +
          ' FROM tb_orden_produccion o JOIN tb_detalle_orden_produccion d USING(id_orden_produccion) WHERE ' +
          filtrosFecha('o.fecha_solicitada') +
          ' AND ($3::int IS NULL OR o.id_orden_produccion=$3) AND ($5::text IS NULL OR o.estado=$5) ORDER BY o.fecha_solicitada DESC,o.id_orden_produccion DESC,d.id_detalle_op LIMIT $4',
        [...fechas(a), a.id ?? null, a.limite ?? 10, a.estado ?? null]);
      return datos('Cantidades de producción registradas', filas, (f) => '#' + f.id + ' · ' + f.nombre + ' · Estimada: ' + f.cantidad_estimada +
        ' · Real: ' + (f.cantidad_real ?? 'sin registro') + ' ' + (f.unidad ?? ''));
    },
  },
  consultarNoConformes: {
    descripcion: 'Consulta productos e insumos no conformes registrados.',
    permisos: [NO_CONFORMES], campos: { ...periodo, limite },
    async ejecutar(q, a) {
      const filas = await q(
        'SELECT id_producto_no_conforme AS id,nombre,fecha_registro::text AS fecha,estado,cantidad_afectada,unidad_medida' +
          ' FROM tb_productos_no_conformes WHERE ' + filtrosFecha('fecha_registro') +
          ' ORDER BY fecha_registro DESC,id_producto_no_conforme DESC LIMIT $3', [...fechas(a), a.limite ?? 10]);
      return datos('No conformidades registradas', filas, (f) => '#' + f.id + ' · ' + f.nombre + ' · ' + f.estado +
        ' · ' + f.cantidad_afectada + ' ' + f.unidad_medida);
    },
  },
  listarCompras: {
    descripcion: 'Lista compras recientes, por estado o por proveedor.',
    permisos: [COMPRAS], campos: { ...periodo, nombre: texto, estado: esUnoDe('Recibido', 'Anulado'), limite, mayor: booleano, mostrarProveedor: booleano,
      ids: (v) => Array.isArray(v) && v.length > 0 && v.length <= 20 && v.every(id) },
    async ejecutar(q, a) {
      const filas = await q(
        'SELECT c.id_compra AS id, to_char(c.fecha, \'YYYY-MM-DD"T"HH24:MI:SS\') AS fecha,c.estado,c.total,p.nombre AS proveedor' +
          ' FROM tb_compras c LEFT JOIN tb_proveedores p USING(id_proveedor) WHERE ' + filtrosFecha('c.fecha') +
          ' AND ($3::text IS NULL OR c.estado=$3) AND ($4::int IS NULL OR c.id_proveedor=$4)' +
          ' AND ($6::int[] IS NULL OR c.id_compra = ANY($6))' +
          ' ORDER BY CASE WHEN $7 THEN c.total END DESC NULLS LAST,c.fecha DESC,c.id_compra DESC LIMIT $5',
        [...fechas(a), a.estado ?? null, a.entidadId ?? null, a.mayor ? 1 : a.limite ?? 10, a.ids ?? null, Boolean(a.mayor)]);
      return datos(a.mayor ? 'Compra de mayor valor de la lista' : 'Compras registradas', filas, (f) => '#' + f.id + ' · ' + formatearFechaHora(f.fecha) +
        ' · ' + (f.proveedor ?? 'Sin proveedor') + ' · ' + f.estado + ' · ' + dinero(f.total));
    },
  },
  resumirCompras: {
    descripcion: 'Calcula y compara el total de compras recibidas, excluyendo las anuladas.',
    permisos: [COMPRAS], campos: { ...comparacion, nombre: texto },
    ejecutar: (q, a) => {
      const compra = ' FROM tb_compras c LEFT JOIN tb_proveedores p USING(id_proveedor) WHERE c.estado=$6' +
        ' AND ($7::int IS NULL OR c.id_proveedor=$7) AND ';
      return consultarTotales(q, a, 'Total registrado de compras recibidas',
        'SELECT 1 AS orden,COUNT(*)::int AS cantidad,COALESCE(SUM(c.total),0)::text AS total' + compra + filtrosFecha('c.fecha') +
        ' UNION ALL SELECT 2,COUNT(*)::int,COALESCE(SUM(c.total),0)::text' + compra + filtrosFecha('c.fecha', 3) + ' HAVING $5 ORDER BY orden',
        'Recibido', true);
    },
  },
  consultarOrdenesCompra: {
    descripcion: 'Lista órdenes de compra con su estado actual.',
    permisos: [ORDEN_COMPRA], campos: { ...periodo, nombre: texto, limite },
    async ejecutar(q, a) {
      const filas = await q(
        'SELECT o.id_ocompra AS id, o.fecha::date::text AS fecha,o.total,p.nombre AS proveedor,v.estado_actual AS estado' +
          ' FROM tb_ordencompras o JOIN vw_ordencompras_estado v ON v.id_ocompra=o.id_ocompra JOIN tb_proveedores p ON p.id_proveedor=o.id_proveedor' +
          ' WHERE ' + filtrosFecha('o.fecha') + ' AND ($3::int IS NULL OR o.id_proveedor=$3)' +
          ' ORDER BY o.fecha DESC,o.id_ocompra DESC LIMIT $4', [...fechas(a), a.entidadId ?? null, a.limite ?? 10]);
      return datos('Órdenes de compra', filas, (f) => '#' + f.id + ' · ' + f.proveedor + ' · ' + f.estado + ' · ' + dinero(f.total));
    },
  },
  consultarInsumosComprados: {
    descripcion: 'Consulta insumos adquiridos con la cantidad y unidad registradas.',
    permisos: [COMPRAS], campos: { ...periodo, nombre: texto, limite, id, insumoId: id },
    async ejecutar(q, a) {
      const filas = await q(
        'SELECT c.id_compra AS id, COALESCE(d.nombre,i.nombre) AS nombre,d.cantidad,d.medida,d.unidades_base,d.unidad_base,d.precio_unitario AS costo_unitario' +
          ' FROM tb_detallecompra d JOIN tb_compras c USING(id_compra) JOIN tb_insumo i USING(id_insumo)' +
          ' LEFT JOIN tb_proveedores p USING(id_proveedor) WHERE ($3::text IS NULL OR c.estado=$3) AND ' + filtrosFecha('c.fecha') +
          ' AND ($4::int IS NULL OR c.id_proveedor=$4) AND ($6::int IS NULL OR c.id_compra=$6) AND ($7::int IS NULL OR d.id_insumo=$7)' +
          ' ORDER BY c.fecha DESC,c.id_compra DESC,d.id_dcompra LIMIT $5',
        [...fechas(a), a.id ? null : 'Recibido', a.entidadId ?? null, a.limite ?? 10, a.id ?? null, a.insumoId ?? null]);
      return datos('Insumos adquiridos', filas, (f) => '#' + f.id + ' · ' + f.nombre + ': ' + f.cantidad + ' ' + f.medida +
        (f.unidades_base != null ? ' (' + f.unidades_base + ' ' + f.unidad_base + ')' : '') +
        (f.costo_unitario == null ? '' : ' · Costo por ' + f.medida + ': ' + dinero(f.costo_unitario)));
    },
  },
  consultarInsumos: {
    descripcion: 'Lista insumos activos, agotados, disponibles o en el mínimo de inventario.',
    permisos: [INSUMOS], campos: { modo: esUnoDe('listado', 'agotados', 'minimo', 'bajo_minimo', 'disponibles'), nombre: texto, limite, menor: booleano, ids: (v) => Array.isArray(v) && v.length > 0 && v.length <= 20 && v.every(id) },
    async ejecutar(q, a) {
      const filas = await q(
        'SELECT i.id_insumo AS id, i.nombre, i.stock_actual AS stock,i.stock_minimo AS minimo,i.unidad_medida AS unidad,c.nombre AS categoria' +
          ' FROM tb_insumo i JOIN tb_categoria_insumos c USING(id_categoria_insumo) WHERE i.estado' +
          ' AND ($1::text IS NULL OR lower(i.nombre)=lower($1)) AND ($4::int[] IS NULL OR i.id_insumo=ANY($4))' +
          ' AND CASE $2::text WHEN \'agotados\' THEN i.stock_actual<=0 WHEN \'minimo\' THEN i.stock_actual<=i.stock_minimo' +
          ' WHEN \'bajo_minimo\' THEN i.stock_actual<i.stock_minimo WHEN \'disponibles\' THEN i.stock_actual>0 ELSE true END ORDER BY CASE WHEN $5 THEN i.stock_actual END ASC NULLS LAST,i.nombre,i.id_insumo LIMIT $3',
        [a.nombre ?? null, a.modo ?? 'listado', a.menor ? 20 : a.limite ?? 10, a.ids ?? null, Boolean(a.menor)]);
      if (a.menor && new Set(filas.map((fila) => fila.unidad)).size > 1) {
        return { type: 'clarification', reason: 'ambigua', message: 'Los insumos usan unidades distintas. Indica cuál quieres consultar.' };
      }
      return datos('Existencias de insumos activos', a.menor ? filas.slice(0, 1) : filas, (f) => f.nombre + ' · ' + f.stock + ' ' + f.unidad + ' · Mínimo: ' + f.minimo + ' · ' + f.categoria);
    },
  },
  categoriasInsumos: {
    descripcion: 'Lista categorías de insumos activas.',
    permisos: [INSUMOS], campos: { limite },
    async ejecutar(q, a) {
      const filas = await q('SELECT nombre FROM tb_categoria_insumos WHERE estado ORDER BY nombre,id_categoria_insumo LIMIT $1', [a.limite ?? 10]);
      return datos('Categorías de insumos activas', filas, (f) => f.nombre);
    },
  },
  consultarPresentaciones: {
    descripcion: 'Consulta presentaciones activas y sus equivalencias en unidades base.',
    permisos: [INSUMOS], campos: { id, nombre: texto, limite },
    async ejecutar(q, a) {
      if (!a.id && !a.nombre) throw new AppError('Indica el insumo.', 400);
      const filas = await q(
        'SELECT i.nombre, i.unidad_medida AS unidad,p.presentacion,p.unidades_base FROM tb_insumo_presentacion p' +
          ' JOIN tb_insumo i USING(id_insumo) WHERE p.estado AND ($1::int IS NULL OR i.id_insumo=$1)' +
          ' AND ($2::text IS NULL OR lower(i.nombre)=lower($2)) ORDER BY p.presentacion,p.id_presentacion LIMIT $3',
        [a.id ?? null, a.nombre ?? null, a.limite ?? 10]);
      return datos('Presentaciones de compra', filas, (f) => f.nombre + ' · ' + f.presentacion + ': ' + f.unidades_base + ' ' + f.unidad);
    },
  },
  consultarProductos: {
    descripcion: 'Consulta productos por estado y categoría con sus precios y existencias registradas.',
    permisos: [PRODUCTOS], campos: { estado: esUnoDe('Disponible', 'No disponible', 'Descontinuado', 'habilitados'), nombre: texto, limite, categorias: booleano },
    async ejecutar(q, a) {
      if (a.categorias) {
        const filas = await q('SELECT nombre,estado FROM tb_categoria_productos ORDER BY nombre,id_categoria LIMIT $1', [a.limite ?? 10]);
        return datos('Categorías de productos', filas, (f) => f.nombre + ' · ' + (f.estado ? 'Activa' : 'Inactiva'));
      }
      const filas = await q(
        'SELECT p.nombre,p.estado,c.nombre AS categoria,p.precio_venta,p.precio_grande,p.stock,p.stock_partes, FLOOR(p.stock_partes::numeric/3)::int AS disponibles_mediana,FLOOR(p.stock_partes::numeric/4)::int AS disponibles_grande' +
          ' FROM tb_productos p JOIN tb_categoria_productos c USING(id_categoria)' +
          ' WHERE ($1::text IS NULL OR p.estado=$1 OR ($1=\'habilitados\' AND p.estado IN (\'Disponible\',\'No disponible\'))) AND ($2::text IS NULL OR lower(p.nombre)=lower($2))' +
          ' AND ($1 IS DISTINCT FROM \'Disponible\' OR (c.estado AND p.precio_venta>0)) ORDER BY p.nombre,p.id_producto LIMIT $3',
        [a.estado ?? null, a.nombre ?? null, a.limite ?? 10]);
      return datos('Productos y precios registrados', filas, (f) => f.nombre + ' · ' + f.categoria + ' · ' + f.estado +
        (f.precio_venta != null ? ' · ' + dinero(f.precio_venta) : '') +
        (Number(f.precio_grande) > 0 ? ' · Grande: ' + dinero(f.precio_grande) : ''));
    },
  },
  consultarClientes: {
    descripcion: 'Consulta clientes registrados y su frecuencia de pedidos no anulados.',
    permisos: [CLIENTES], campos: { nombre: texto, limite, frecuentes: booleano, resumen: booleano },
    async ejecutar(q, a) {
      if (a.resumen) {
        const filas = await q('SELECT estado, COUNT(*)::int AS cantidad FROM tb_cliente GROUP BY estado ORDER BY estado DESC', []);
        return datos('Clientes registrados', filas, (f) => (f.estado ? 'Activos' : 'Inactivos') + ': ' + f.cantidad);
      }
      const filas = await q(
        'SELECT u.nombre,c.estado, (SELECT COUNT(*)::int FROM tb_venta v WHERE v.id_cliente=c.id_cliente AND v.estado<>$3) AS pedidos' +
          ' FROM tb_cliente c JOIN tb_usuarios u USING(id_usuario) WHERE ($1::text IS NULL OR lower(u.nombre)=lower($1))' +
          ' ORDER BY CASE WHEN $4 THEN (SELECT COUNT(*) FROM tb_venta v WHERE v.id_cliente=c.id_cliente AND v.estado<>$3) END DESC NULLS LAST,' +
          ' CASE WHEN NOT $4 THEN c.id_cliente END DESC NULLS LAST, u.nombre,c.id_cliente DESC LIMIT $2',
        [a.nombre ?? null, a.limite ?? 10, ESTADOS_VENTA.ANULADO, Boolean(a.frecuentes)]);
      return datos('Clientes registrados', filas, (f) => f.nombre + ' · ' + (f.estado ? 'Activo' : 'Inactivo') + ' · ' + f.pedidos + ' pedidos sin anular');
    },
  },
  consultarProveedores: {
    descripcion: 'Consulta proveedores registrados o activos sin datos de contacto.',
    permisos: [PROVEEDORES], campos: { nombre: texto, activos: booleano, limite },
    async ejecutar(q, a) {
      const filas = await q(
        'SELECT nombre,nombre_comercial,estado FROM tb_proveedores WHERE (NOT $1::boolean OR estado)' +
          ' AND ($2::text IS NULL OR lower(nombre)=lower($2) OR lower(nombre_comercial)=lower($2)) ORDER BY nombre,id_proveedor LIMIT $3',
        [Boolean(a.activos), a.nombre ?? null, a.limite ?? 10]);
      return datos('Proveedores', filas, (f) => (f.nombre_comercial || f.nombre) + ' · ' + (f.estado ? 'Activo' : 'Inactivo'));
    },
  },
  consultarDevoluciones: {
    descripcion: 'Resume o lista devoluciones con importes, unidades y motivos de catálogo.',
    permisos: [VENTAS], campos: { ...periodo, limite, resumen: booleano, estado: esUnoDe('Pendiente', 'Resuelta') },
    async ejecutar(q, a) {
      if (a.resumen) {
        const filas = await q('SELECT estado,COUNT(*)::int AS cantidad,SUM(monto)::text AS total FROM tb_devolucion WHERE ' +
          filtrosFecha('fecha') + ' AND ($3::text IS NULL OR estado=$3) GROUP BY estado ORDER BY estado', [...fechas(a), a.estado ?? null]);
        return datos('Resumen de devoluciones por estado', filas, (f) => f.estado + ': ' + f.cantidad +
          (f.total == null ? ' · Sin importe registrado' : ' · ' + dinero(f.total)));
      }
      const filas = await q(
        'SELECT d.id_devolucion AS id,d.id_venta AS venta,d.fecha::date::text AS fecha,d.estado,d.tipo,d.monto AS total,' +
          ' dl.unidades,dl.motivos FROM tb_devolucion d LEFT JOIN LATERAL (' +
          ' SELECT SUM(cantidad)::text AS unidades,array_agg(DISTINCT motivo ORDER BY motivo) AS motivos FROM tb_detalle_devolucion' +
          ' WHERE id_devolucion=d.id_devolucion) dl ON true WHERE ' + filtrosFecha('d.fecha') +
          ' AND ($3::text IS NULL OR d.estado=$3) ORDER BY d.fecha DESC,d.id_devolucion DESC LIMIT $4', [...fechas(a), a.estado ?? null, a.limite ?? 10]);
      return datos('Devoluciones registradas', filas, (f) => '#' + f.id + ' · ' + formatearFechaHora(f.fecha) + ' · ' + f.estado +
        (f.unidades != null ? ' · ' + f.unidades + ' unidades' : '') + (f.total != null ? ' · ' + dinero(f.total) : '') +
        (f.motivos?.length ? ' · ' + f.motivos.join(', ') : ''));
    },
  },
  consultarUsuarios: {
    descripcion: 'Cuenta usuarios por rol y estado sin revelar su identidad.',
    permisos: [USUARIOS], campos: { activo: booleano, limite },
    async ejecutar(q, a) {
      const filas = await q(
        'SELECT r.nombre AS rol,u.estado,COUNT(*)::int AS cantidad FROM tb_usuarios u JOIN tb_roles r USING(id_rol)' +
          ' WHERE ($1::boolean IS NULL OR u.estado=$1) GROUP BY r.id_rol,r.nombre,u.estado ORDER BY r.nombre,r.id_rol,u.estado DESC LIMIT $2',
        [a.activo ?? null, a.limite ?? 20]);
      return datos('Usuarios por rol', filas, (f) => f.rol + ' · ' + (f.estado ? 'Habilitados' : 'Deshabilitados') + ': ' + f.cantidad);
    },
  },
  consultarRoles: {
    descripcion: 'Lista roles existentes y su estado.',
    permisos: [ROLES], campos: { nombre: texto, limite },
    async ejecutar(q, a) {
      const filas = await q('SELECT nombre,estado FROM tb_roles WHERE ($1::text IS NULL OR lower(nombre)=lower($1))' +
        ' ORDER BY nombre,id_rol LIMIT $2', [a.nombre ?? null, a.limite ?? 20]);
      return datos('Roles existentes', filas, (f) => f.nombre + ' · ' + (f.estado ? 'Activo' : 'Inactivo'));
    },
  },
  consultarPermisos: {
    descripcion: 'Consulta permisos y privilegios activos asignados a roles.',
    permisos: [ROLES], campos: { nombre: texto, limite },
    async ejecutar(q, a) {
      const filas = await q(
        'SELECT r.nombre AS rol,p.modulo,p.nombre AS permiso,array_agg(DISTINCT pr.nombre ORDER BY pr.nombre) AS privilegios' +
          ' FROM tb_roles_permiso rp JOIN tb_roles r USING(id_rol) JOIN tb_permisos p USING(id_permiso) JOIN tb_privilegio pr USING(id_privilegio)' +
          ' WHERE r.estado AND p.estado AND ($1::text IS NULL OR lower(r.nombre)=lower($1))' +
          ' GROUP BY r.id_rol,r.nombre,p.id_permiso,p.modulo,p.nombre ORDER BY r.nombre,p.modulo,p.nombre,p.id_permiso LIMIT $2',
        [a.nombre ?? null, a.limite ?? 20]);
      return datos('Permisos asignados a roles activos', filas, (f) => f.rol + ' · ' + f.modulo + ' / ' + f.permiso + ': ' + f.privilegios.join(', '));
    },
  },
};

function proyectarRequeridos(valor) {
  if (!Array.isArray(valor)) return [];
  return valor.slice(0, 20).filter((i) => i && typeof i.nombre === 'string' && i.requerido != null && Number.isFinite(Number(i.requerido)))
    .map((i) => ({ nombre: i.nombre, cantidad: Number(i.requerido), unidad: i.unidad ?? '' }));
}

export const DECLARACIONES_LECTURA = Object.entries(ordenes).map(([name, operacion]) => ({
  name, description: operacion.descripcion,
}));

export async function ejecutarConsultaAdministrativa(nombre, argumentos, usuario, signal) {
  if (!Object.hasOwn(ordenes, nombre)) throw new AppError('La operación solicitada no está permitida.', 400);
  const operacion = ordenes[nombre];
  validarArgumentos(argumentos, operacion.campos);
  const permisos = [...operacion.permisos];
  if (nombre === 'listarPedidos' && (argumentos.nombre || argumentos.mostrarCliente)) permisos.push(CLIENTES);
  const filtrarProveedor = Boolean(argumentos.nombre) && CONSULTAS_POR_PROVEEDOR.includes(nombre);
  const filtrarCliente = Boolean(argumentos.nombre) && nombre === 'listarPedidos';
  if (filtrarProveedor || (nombre === 'listarCompras' && argumentos.mostrarProveedor)) permisos.push(PROVEEDORES);
  if (nombre === 'consultarInsumosComprados' && argumentos.insumoId) permisos.push(INSUMOS);
  await verificarPermisoLectura(usuario, permisos);
  const consultar = (sql, params) => ejecutarLectura(sql, params, signal);
  if (!filtrarProveedor && !filtrarCliente) {
    const resultado = await operacion.ejecutar(consultar, argumentos);
    if (argumentos.nombre && BUSQUEDAS[nombre] && resultado.type === 'empty' && argumentos.nombre.length >= 4) {
      const entrada = normalizarNombrePedido(argumentos.nombre);
      const campo = CAMPO_BUSQUEDA[nombre] ?? 'nombre';
      const candidatos = await consultar(BUSQUEDAS[nombre] +
        "abs(char_length(" + campo + ")-char_length($1))<=2 AND left(translate(lower(" + campo +
        "), 'áéíóúüñ', 'aeiouun'),1)=left($1,1) ORDER BY " + campo + " LIMIT 60", [entrada]);
      const alternativas = [...new Set(candidatos.map((fila) => fila.nombre))].filter((valor) =>
        typeof valor === 'string' && valor.length <= 100 && distanciaNombre(entrada, normalizarNombrePedido(valor)) <= 2).slice(0, 5);
      if (alternativas.length) return { type: 'clarification', reason: 'ambigua',
        message: 'Confirma el nombre exacto en una nueva consulta entre comillas.', data: { alternativas } };
    }
    if (argumentos.nombre && BUSQUEDAS[nombre] && resultado.data?.rows?.length > 1) {
      return { type: 'clarification', reason: 'ambigua',
        message: 'El nombre corresponde a varios registros. Indica un identificador si está disponible para este módulo.' };
    }
    const sugerencias = {
      resumirVentas: ['Productos más vendidos', 'Lista los pagos pendientes'],
      listarPedidos: ['Lista los pedidos pendientes', 'Horarios de recogida de los pedidos'],
      consultarInsumos: ['Lista los insumos agotados', 'Lista los insumos bajitos'],
      consultarProduccion: ['Lista las órdenes de producción pendientes'],
      listarCompras: ['Compara compras de hoy con ayer'],
    }[nombre];
    return sugerencias ? { ...resultado, data: { ...resultado.data,
      sugerencias: sugerencias.map((pregunta) => ({ etiqueta: pregunta, pregunta })) } } : resultado;
  }

  const sql = filtrarProveedor
    ? 'SELECT id_proveedor AS id FROM tb_proveedores WHERE lower(nombre)=lower($1) OR lower(nombre_comercial)=lower($1) ORDER BY id_proveedor LIMIT 2'
    : 'SELECT c.id_cliente AS id FROM tb_cliente c JOIN tb_usuarios u USING(id_usuario) WHERE lower(u.nombre)=lower($1) ORDER BY c.id_cliente LIMIT 2';
  const coincidencias = await consultar(sql, [argumentos.nombre]);
  if (!coincidencias.length) return datos('', [], () => '');
  if (coincidencias.length > 1) {
    return { type: 'clarification', message: 'El nombre coincide con más de un registro. Consulta sin ese filtro o usa el número de un pedido específico.', reason: 'ambigua' };
  }
  return operacion.ejecutar(consultar, { ...argumentos, entidadId: coincidencias[0].id });
}
