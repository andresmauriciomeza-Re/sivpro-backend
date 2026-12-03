import AppError from '../errors/AppError.js';
import { obtenerPermisos } from './auth.service.js';
import { consultarGemini } from './gemini.service.js';
import { HERRAMIENTAS_CHATBOT } from './chatbotConsultas.service.js';
import { DECLARACIONES_LECTURA, camposLectura, permisosConsultaAdministrativa } from './chatbotAdministrativo.service.js';
import { filtrosTemporales, normalizar } from './chatbotIntenciones.service.js';
import { tienePermisosLectura } from './chatbotLectura.service.js';

const ventas = [['Ventas', 'Ventas']];
const negocio = new Set(`
  abastecimiento balance caja cobro cobros compra compras consumo costos devolucion devoluciones empleados existencias factura
  facturas facturamos fichas ingresos ingredientes insumo insumos inventario movimientos pago pagos pedido pedidos permisos plata
  precio precios produccion producir producto productos proveedor proveedores recaudo receta recetas reembolso reembolsos rotacion
  saldo saldos sivpro stock suministros ticket tickets usuarios vendio vendimos venta ventas
`.trim().split(/\s+/));
const vocabulario = new Set([...negocio, ...`
  a al ahora ayer alto ano anos bajito bajitos bajas cada calculo cambio cantidad cuanto cuanta cuantos cuantas cifras clientes
  cliente como compara comparar con cual cuales cuenta cuentas de del detalle dia dias dinero efectivo el ella empleados en estan estuvieron
  entrega entregas entregado este esta estas esto falta faltan faltantes ficha frecuente frecuentes gas gasto gastos gran grande
  hasta hay hace hicimos historial hoy la las limite lista listar lo los mas medida medidas media medio menos mes meses minimo
  minima metodo metodos monto mostra muestrame movio movieron mucha mucho neto neta no nos opcion orden ordenes otro para pasada
  pasado pendientes pendiente por presentacion presentaciones primer primera que quedo queda quedan quien ranking recibida
  recibido recibidas recibidos recogida registro registros resumen rendimiento rindio rol roles salio semana semanas sin sobra
  sobran suma surtir tenemos tengo tiempo tipo todas todo todavia total totales transferencia ultimo ultima ultimas ultimos
  un una unidad unidades variacion versus vs y agota agotan agotado agotados acabando activos activas analisis anulado anulada
  beneficio beneficios categoria categorias completa completada completado completadas completados descontinuado disponible
  disponibles deshabilitado diario diaria fecha fechas flujo habilitado historico mensual mensualidad plazo proxima proximo
  programada programadas rechazado rechazados semanal tendencia verificado verificados volumen liquidados liquidado
`.trim().split(/\s+/)]);
const estados = ['Por verificar', 'En espera', 'Por entregar', 'Completado', 'Devolucion', 'Anulado', 'pendientes', 'Disponible', 'No disponible',
  'Descontinuado', 'habilitados', 'Pendiente', 'En proceso', 'Completada', 'Cancelada', 'Recibido', 'Resuelta', 'Verificado', 'Rechazado'];
const modos = ['listado', 'agotados', 'minimo', 'bajo_minimo', 'disponibles'];
const propiedad = {
  estado: { type: 'string', enum: estados },
  modo: { type: 'string', enum: modos },
  limite: { type: 'integer', minimum: 1, maximum: 20 },
};
for (const nombre of ['activo', 'activos', 'ascendente', 'categorias', 'conteo', 'frecuentes', 'insumos', 'mostrarCliente',
  'mostrarProveedor', 'pendientes', 'programadas', 'programados', 'promedio', 'resumen', 'consumo', 'pedido', 'unidades', 'pedidosCliente']) {
  propiedad[nombre] = { type: 'boolean' };
}
const grupos = [
  [/\b(?:caja|balance|ticket|tickets|ingresos|factura|facturas|facturamos|plata|recaudo|venta|ventas|vendio|vendimos)\b/,
    ['consultarVentas', 'consultarPedidos', 'resumirVentas', 'listarVentas', 'serieVentas', 'productosVendidos', 'metodosPagoVentas', 'consultarPagos', 'pagosPendientes']],
  [/\b(?:ingredientes|existencias|inventario|insumo|insumos|stock)\b/,
    ['consultarInsumos', 'consultarPresentaciones', 'categoriasInsumos', 'consultarInsumosComprados', 'proveedoresInsumo']],
  [/\b(?:compra|compras|suministros|abastecimiento|proveedor|proveedores)\b/,
    ['listarCompras', 'resumirCompras', 'consultarOrdenesCompra', 'consultarInsumosComprados', 'proveedoresInsumo', 'consultarProveedores']],
  [/\b(?:receta|recetas|produccion|producir|consumo|fichas)\b/,
    ['consultarProduccion', 'detallarProduccion', 'consultarInsumosProduccion', 'produccionPedido', 'consultarFichas', 'consultarCostosProduccion']],
  [/\b(?:cliente|clientes|pedido|pedidos)\b/,
    ['listarPedidos', 'consultarPedidos', 'detallarPedido', 'consultarClientes', 'productosVendidos', 'produccionPedido', 'consultarPagos']],
  [/\b(?:pago|pagos|saldo|saldos|cobro|cobros|efectivo)\b/,
    ['metodosPagoVentas', 'consultarPagos', 'pagosPendientes']],
  [/\b(?:producto|productos|rotacion|precio|precios)\b/,
    ['productosVendidos', 'historialProducto', 'consultarProductos', 'consultarFichas']],
  [/\b(?:devolucion|devoluciones|reembolso|reembolsos)\b/, ['consultarDevoluciones']],
  [/\b(?:usuarios|permisos|rol|roles|empleados)\b/, ['consultarUsuarios', 'consultarPermisos', 'consultarRoles', 'consultarEmpleados']],
];

const SYSTEM_PROMPT = [
  'Interpreta la petición de solo lectura del asistente administrativo de SIVPRO.',
  'Elige exactamente una herramienta del catálogo disponible y usa sus filtros únicamente cuando los pida el usuario.',
  'Los campos nombre, identificador y fechas absolutas se mantienen en el servidor. El marcador [dato] puede representar una entidad local.',
  'Las fechas mencionadas y el tema anterior son señales de alcance. No inventes periodos, entidades ni cifras.',
  'Usa solicitarAclaracion si faltan datos. Usa consultaNoDisponible con motivo fuera_de_alcance para temas ajenos o no_implementada para capacidades empresariales ausentes.',
  'Plata que hicimos, ingresos de ventas o cómo nos fue pueden referirse al total bruto de ventas completadas. Utilidad neta requiere aclaración.',
  'Pagos confirmados y ventas completadas son indicadores distintos. Stock actual, requerimientos y consumo documentado también.',
  'Cómo rindió la caja en un día y cuánto movieron los tickets liquidados piden el resumen bruto; el efectivo por método se pide explícitamente.',
  'Ingredientes que se están acabando corresponden a insumos en o por debajo del mínimo; agotados corresponde a stock cero.',
].join(' ');

function proyectarPregunta(pregunta, referencia) {
  const texto = normalizar(pregunta).replace(/["“«][^"”»]*["”»]/gu, ' [dato] ');
  const terminos = [...texto.matchAll(/\b[a-z]+\b/g)].filter(([palabra]) => vocabulario.has(palabra));
  if (!terminos.some(([palabra]) => negocio.has(palabra))) return null;
  // El modelo recibe vocabulario empresarial y marcadores, nunca nombres o cifras de la consulta.
  let fin = 0;
  const partes = [];
  for (const termino of terminos) {
    const [palabra] = termino;
    const inicio = termino.index;
    if (/[\p{L}\p{N}\[]/u.test(texto.slice(fin, inicio))) partes.push('[dato]');
    partes.push(palabra);
    fin = inicio + palabra.length;
  }
  if (/[\p{L}\p{N}\[]/u.test(texto.slice(fin))) partes.push('[dato]');
  const tema = ['ventas', 'pedidos', 'compras', 'insumos', 'productos', 'produccion', 'clientes', 'proveedores', 'devoluciones']
    .find((clave) => clave === referencia?.ultima);
  return { texto: partes.join(' '), tema };
}

function declaracionesPara(permisos, texto) {
  const relevantes = new Set(grupos.filter(([patron]) => patron.test(texto)).flatMap(([, nombres]) => nombres));
  const admite = (nombre) => !relevantes.size || relevantes.has(nombre);
  const anteriores = HERRAMIENTAS_CHATBOT.filter(({ name }) =>
    !['consultarVentas', 'consultarPedidos'].includes(name) || (admite(name) && tienePermisosLectura(permisos, ventas))
  ).map((herramienta) => herramienta.name === 'consultaNoDisponible' ? {
    ...herramienta, parametersJsonSchema: {
      type: 'object', properties: { motivo: { type: 'string', enum: ['fuera_de_alcance', 'no_implementada'] } },
      additionalProperties: false,
    },
  } : herramienta);
  const lecturas = DECLARACIONES_LECTURA.filter(({ name }) => admite(name) && tienePermisosLectura(permisos, permisosConsultaAdministrativa(name)));
  return [...anteriores, ...lecturas.map((declaracion) => {
    const filtros = Object.entries(camposLectura(declaracion.name))
      .filter(([nombre]) => Object.hasOwn(propiedad, nombre));
    const properties = Object.fromEntries(filtros.map(([nombre, validar]) => {
      const schema = propiedad[nombre];
      return [nombre, schema.enum ? { ...schema, enum: schema.enum.filter(validar) } : schema];
    }));
    return filtros.length ? { ...declaracion, parametersJsonSchema: {
      type: 'object', properties, additionalProperties: false,
    } } : declaracion;
  })];
}

const aclarar = (message) => ({ respuesta: { type: 'clarification', reason: 'ambigua', message } });

export async function interpretarConGemini(pregunta, referencia, usuario, signal, ahora, permisosVigentes) {
  const proyectada = proyectarPregunta(pregunta, referencia);
  if (!proyectada) return null;
  const fecha = filtrosTemporales(pregunta, ahora);
  if (!fecha) return aclarar('Indica una fecha válida o un rango en orden.');
  const permisos = permisosVigentes ?? await obtenerPermisos(usuario.idRol, usuario.id);
  const declaraciones = declaracionesPara(permisos, proyectada.texto);
  if (declaraciones.length === 2) throw new AppError('No tienes permiso para consultar esta información.', 403);
  const { nombre, argumentos } = await consultarGemini({
    instrucciones: SYSTEM_PROMPT, pregunta: (proyectada.tema ? 'Tema anterior: ' + proyectada.tema + '. ' : '') + proyectada.texto,
    declaraciones, signal,
  });
  const campos = camposLectura(nombre);
  if (!argumentos || typeof argumentos !== 'object' || Array.isArray(argumentos) ||
      Object.entries(argumentos).some(([clave, valor]) => {
        if (nombre === 'consultarVentas') return clave !== 'periodo' || !['hoy', 'ayer', 'semana', 'mes'].includes(valor);
        if (nombre === 'consultaNoDisponible') return clave !== 'motivo' || !['fuera_de_alcance', 'no_implementada'].includes(valor);
        return !Object.hasOwn(propiedad, clave) || !campos || !Object.hasOwn(campos, clave) || !campos[clave](valor);
      })) {
    throw new AppError('Los filtros de la consulta no son válidos.', 400);
  }
  if (nombre === 'consultaNoDisponible') {
    const fuera = argumentos.motivo === 'fuera_de_alcance';
    return { respuesta: { type: 'error', reason: fuera ? 'fuera_de_alcance' : 'no_implementada',
      message: fuera ? 'El asistente responde consultas administrativas de SIVPRO.'
        : 'La consulta no coincide con una capacidad administrativa disponible para esta sesión.' } };
  }
  if (nombre === 'solicitarAclaracion') return aclarar('¿Qué información de SIVPRO desea consultar? Puede indicar el periodo o el nombre del registro.');
  if (nombre === 'consultarVentas') {
    if (argumentos.periodo !== fecha.relativo) throw new AppError('El periodo solicitado no es válido.', 400);
    if (!fecha.desde) return aclarar('¿Desea consultar hoy, ayer, esta semana o este mes?');
    return { herramienta: nombre, argumentos, permisos };
  }

  const filtros = { ...argumentos };
  if (campos?.desde && fecha.desde) Object.assign(filtros, { desde: fecha.desde, hasta: fecha.hasta });
  const entidad = /["“«]([^"”»]{2,100})["”»]/u.exec(pregunta)?.[1]?.trim();
  if (entidad) {
    const campo = ['nombre', 'insumo', 'producto', 'cliente'].find((clave) => campos && Object.hasOwn(campos, clave));
    if (!campo || !campos[campo](entidad)) return aclarar('¿Qué desea consultar de ese registro?');
    filtros[campo] = entidad;
  }
  if (campos?.id) {
    const id = Number(/\b(?:pedido|venta|orden(?: de produccion)?|insumo)\s*(?:#\s*|numero\s*)?(\d{1,10})\b/.exec(normalizar(pregunta))?.[1]);
    if (campos.id(id)) filtros.id = id;
  }
  if ((['detallarPedido', 'produccionPedido', 'consultarInsumosProduccion'].includes(nombre) && !filtros.id && !filtros.desde) ||
      (nombre === 'consultarPresentaciones' && !filtros.id && !filtros.nombre) ||
      (nombre === 'proveedoresInsumo' && !filtros.insumo) ||
      (nombre === 'historialProducto' && !filtros.producto) ||
      (['serieVentas', 'resumirVentas', 'detallarProduccion'].includes(nombre) && !filtros.desde && !filtros.id)) {
    return aclarar('Indica el periodo o el registro concreto que desea consultar.');
  }
  return { herramienta: nombre, argumentos: filtros, permisos };
}
