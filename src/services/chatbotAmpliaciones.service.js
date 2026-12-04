import { camposLectura, permisosConsultaAdministrativa } from './chatbotAdministrativo.service.js';
import { filtrosTemporales, limiteSolicitado, normalizar } from './chatbotIntenciones.service.js';
import { esHerramientaReporte, MAX_FILAS_REPORTE, prepararDatosReporte, reportesChatbot } from './chatbotReportes.service.js';
import { tienePermisosLectura } from './chatbotLectura.service.js';
import { tienePrivilegioExcel } from './roles.service.js';

const VENTAS = ['Ventas', 'Ventas'];
const PROVEEDORES = ['Compras', 'Proveedores'];
const INSUMOS = ['Compras', 'Insumos'];

const exportar = /\b(?:export\w*|descarg\w*|en excel|a excel|xlsx|reporte|informe|(?:genera\w*|haz\w*|crea\w*|necesito|quiero|quisiera|sac\w*|arma\w*|baja\w*|pasa\w*|manda\w*|envia\w*) (?:un |el |mi |al |a )?(?:excel|archivo|hoja de calculo))\b/;
const solicitarReporte = /\b(?:export\w*|descarg\w*|en excel|a excel|xlsx|reporte de|informe de|(?:genera\w*|haz\w*|crea\w*|necesito|quiero|quisiera|sac\w*|arma\w*|baja\w*|pasa\w*|manda\w*|envia\w*) (?:un |el |mi |al |a )?(?:excel|archivo|reporte|informe|hoja de calculo))\b/;
const anterior = /\b(?:eso|esto|es[oa]s? (?:resultados?|datos?|comparacion|listado|informe|reporte|resumen|informacion)|(?:lo|la informacion) que (?:me )?(?:acabas? de )?(?:mostra\w*|dijiste|diste|consulta\w*)|resultado(?:s)? anterior(?:es)?|consulta anterior|misma consulta|mismo reporte|igual que antes)\b/;
const actualizar = /\b(?:actualiza\w*|nuevamente|otra vez|datos nuevos|datos de ahora|refresca\w*|vuelve a consultar)\b/;


export function reportarTurno(pregunta) {
  const texto = normalizar(pregunta.replace(/["“«][^"”»]*["”»]/gu, ' '));
  const soloExcel = /^(?:[¿¡]\s*)?(?:(?:y |por favor |ahora )?en )?(?:excel|xlsx)[?.! ]*$/.test(texto);
  if (!soloExcel && !solicitarReporte.test(texto) && !(anterior.test(texto) && exportar.test(texto))) return null;
  if (/\b(?:como|donde|por que)\s+(?:puedo\s+)?(?:descarg|export|generar el reporte)/.test(texto) && !/\b(?:genera(?:me)?|exporta(?:me)?|descarga(?:me)?)\b/.test(texto)) return null;
  const unRegistro = /\b(?:ultim[oa]|primer[oa])\s+(?:compra|pedido|venta|orden)\b/.test(texto);
  const cantidad = limiteSolicitado(texto) ?? (unRegistro ? 1 : undefined);
  return { anterior: anterior.test(texto) || soloExcel, actualizado: actualizar.test(texto),
    limitado: cantidad !== undefined, cantidad };
}

export function consultaDelReporte(pregunta) {
  const peticion = pregunta
    .replace(/^[¿¡\s]*(?:por favor[ ,]+)?(?:(?:me\s+)?puedes?\s+|(?:me\s+)?podr[ií]as?\s+)?(?:export\p{L}*|descarg\p{L}*|gener\p{L}*|haz\p{L}*|cre\p{L}*|necesito|quiero|quisiera|saca\p{L}*|arma\p{L}*|b[aá]ja\p{L}*|p[aá]sa\p{L}*|manda\p{L}*|env[ií]a\p{L}*)\s+/iu, '')
    .replace(/^(?:un |una |el |la )?(?:excel|xlsx|reporte|informe|archivo(?: de excel)?|hoja de c[aá]lculo)\b(?:\s+actualizad[oa])?(?:\s+(?:de|del|sobre|con)\s+)?/iu, '')
    .replace(/\b(?:en excel|a excel|en xlsx|a xlsx)\b/giu, '').trim();
  // Los reportes directos de registros usan el listado. Las comparaciones y los agregados conservan su intención original.
  const texto = normalizar(peticion);
  if (/\b(?:ventas?|pedidos?|compras?|devoluciones|produccion)\b/.test(texto) &&
      !/\b(?:cuant\w*|total\w*|compara\w*|versus|contra|vs|resumen|promedio|serie|tendencia|como|rendimiento|ingresos)\b/.test(texto)) {
    return 'Lista ' + peticion;
  }
  return peticion;
}

export function permisosReporte(herramienta, argumentos, permisos) {
  const requeridos = camposLectura(herramienta) ? permisosConsultaAdministrativa(herramienta, argumentos) : [VENTAS];
  if (herramienta === 'consultarDevoluciones') requeridos.push(['Ventas', 'Devoluciones']);
  const exportar = requeridos.filter(([modulo, nombre]) => tienePrivilegioExcel(modulo, nombre))
    .map(([modulo, nombre]) => [modulo, nombre, 'Descargar Excel']);
  if (['listarCompras', 'consultarOrdenesCompra'].includes(herramienta) && tienePermisosLectura(permisos, [PROVEEDORES])) requeridos.push(PROVEEDORES);
  if (herramienta === 'produccionPedido' && tienePermisosLectura(permisos, [INSUMOS])) requeridos.push(INSUMOS);
  return [...requeridos, ...exportar];
}

export function recordarReporte(conversacion, herramienta, argumentos, resultado, permisos, seleccion, ahora, limitado, entidades, generado) {
  if (!conversacion || conversacion.controller.signal.aborted || !esHerramientaReporte(herramienta)) return;
  const requeridos = permisosReporte(herramienta, argumentos, permisos);
  const plan = generado?.plan ?? prepararDatosReporte({ herramienta, argumentos, resultado, permisos: requeridos,
    limite: argumentos.limite ?? MAX_FILAS_REPORTE });
  let consulta = { herramienta, argumentos, seleccion, entidades };
  if (herramienta === 'consultarVentas') {
    const periodo = resultado.data?.indicadores?.[0]?.periodo ?? filtrosTemporales(argumentos.periodo, ahora);
    if (periodo?.desde && periodo.hasta) {
      consulta = { herramienta: 'resumirVentas', argumentos: { desde: periodo.desde, hasta: periodo.hasta } };
    }
  }
  conversacion.resultadoReporte = { plan, consulta, limitado, cantidad: generado?.cantidad, vence: Date.now() + 15 * 60_000 };
}

export function contextoReporte(conversacion) {
  const previo = conversacion?.resultadoReporte;
  return previo?.vence > Date.now() ? previo : null;
}

export function limiteNuevoReporte(herramienta, argumentos, limitado, cantidad) {
  if (cantidad && camposLectura(herramienta)?.limite) return cantidad;
  if (limitado || argumentos.limite === 1 || argumentos.mayor || argumentos.menor) return undefined;
  return camposLectura(herramienta)?.limite || herramienta === 'produccionPedido' ? MAX_FILAS_REPORTE + 1 : undefined;
}

export async function responderReporte({ previo, consulta, resultado, permisos, usuario, conversacion, signal, limiteNuevo, limitado, cantidad }) {
  const { herramienta, argumentos } = consulta ?? {};
  const esPrevio = Boolean(previo);
  const plan = esPrevio ? previo.plan : prepararDatosReporte({
    herramienta, argumentos: { ...argumentos, ...(limiteNuevo && { limite: limiteNuevo <= MAX_FILAS_REPORTE ? limiteNuevo : undefined }) }, resultado,
    permisos: permisosReporte(herramienta, argumentos, permisos), limite: limiteNuevo ? Math.min(limiteNuevo, MAX_FILAS_REPORTE) : argumentos.limite ?? MAX_FILAS_REPORTE,
    extendido: true,
  });
  const origen = esPrevio ? 'resultado_anterior' : 'consulta_actualizada';
  const reporte = await reportesChatbot.generar({ plan, usuario, permisos, conversacion, signal, origen });
  if (!esPrevio && conversacion && !conversacion.controller.signal.aborted) {
    recordarReporte(conversacion, herramienta, argumentos, resultado, permisos, consulta.seleccion,
      new Date(reporte.generadoEn), limitado, consulta.entidades, { plan, cantidad });
  }
  const fecha = new Intl.DateTimeFormat('es-CO', { timeZone: 'America/Bogota', dateStyle: 'medium', timeStyle: 'short' })
    .format(new Date(reporte.generadoEn));
  const descripcion = esPrevio ? 'El Excel contiene la proyección autorizada del resultado anterior.'
    : 'El Excel usa datos consultados al generarlo el ' + fecha + ' (Bogotá).';
  const alcance = reporte.truncado ? ' Se exportaron ' + reporte.registros + ' filas de detalle y se alcanzó el límite de ' + reporte.limite + '.' : '';
  const resumen = plan.vacio ? ' Sin registros para el alcance solicitado.' :
    ' Filas de detalle: ' + reporte.registros + '.';
  return { type: plan.vacio ? 'empty' : 'success',
    message: plan.titulo + '. ' + descripcion + (reporte.truncado ? alcance : resumen) +
      ' Archivo: ' + reporte.nombre + '. La descarga está disponible durante 5 minutos.',
    data: { reporte } };
}
