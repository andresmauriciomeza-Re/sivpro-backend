import AppError from '../errors/AppError.js';
import { obtenerPermisos } from './auth.service.js';
import { HERRAMIENTAS_CHATBOT, ejecutarHerramienta } from './chatbotConsultas.service.js';
import { ejecutarConsultaAdministrativa } from './chatbotAdministrativo.service.js';
import { filtrosTemporales, interpretarPregunta, limiteSolicitado, normalizar } from './chatbotIntenciones.service.js';
import { recordarConsulta, resolverSeleccionLectura } from './chatbotConversacion.service.js';
import { reconocerCortesia } from './chatbotCortesia.service.js';
import { interpretarConGemini } from './chatbotSemantica.service.js';
import { esTurnoPedido } from './chatbotBorradores.service.js';
import { prepararPropuesta } from './chatbotPropuestas.service.js';
import { contextoReporte, consultaDelReporte, limiteNuevoReporte, permisosReporte, recordarReporte, reportarTurno, responderReporte } from './chatbotAmpliaciones.service.js';
import { esHerramientaReporte, MAX_FILAS_REPORTE, verificarPermisoReporte } from './chatbotReportes.service.js';
import { contenidoSensibleChatbot, responderSoporte, separarConsultaSoporte } from './chatbotSoporte.service.js';
import { verificarPermisoLectura } from './chatbotLectura.service.js';

const MAX_CONSULTAS_SIMULTANEAS = 3;
const TIEMPO_MAXIMO = 10000;
const consultasActivas = new Set();

const sugerirPeriodo = () => ({
  type: 'clarification', reason: 'ambigua', message: '¿Desea consultar las ventas de hoy, ayer, esta semana o este mes?',
});

async function procesarConsulta({ pregunta, usuario, conversacion, permisosVigentes, signal, parteCombinada = false }) {
  if (signal.aborted) throw new AppError('La consulta fue cancelada.', 504);
  const ahora = new Date();
  const cortesia = reconocerCortesia(pregunta, usuario.nombre, ahora);
  if (cortesia.respuesta) return cortesia.respuesta;
  pregunta = cortesia.pregunta;

  const borrador = conversacion?.borrador;
  if (esTurnoPedido(pregunta, borrador?.vence > Date.now() ? borrador.entrada : undefined)) {
    if (!conversacion) return {
      type: 'clarification', reason: 'ambigua',
      message: 'Abre una conversación para preparar el pedido.',
    };
    await verificarPermisoLectura(usuario, [['Ventas', 'Ventas', 'Crear']], permisosVigentes);
    return prepararPropuesta(pregunta, conversacion, signal);
  }

  if (!parteCombinada && !contenidoSensibleChatbot(pregunta)) {
    const partes = separarConsultaSoporte(pregunta, reportarTurno);
    if (partes) {
      const permisos = permisosVigentes ?? await obtenerPermisos(usuario.idRol, usuario.id);
      const respuestas = [];
      for (const parte of partes) {
        try {
          respuestas.push(await procesarConsulta({ pregunta: parte, usuario, conversacion,
            permisosVigentes: permisos, signal, parteCombinada: true }));
        } catch (error) {
          if (error.statusCode !== 403) throw error;
          respuestas.push({ type: 'error', message: error.message });
        }
      }
      return {
        type: respuestas.find(({ type }) => type === 'success')?.type ??
          respuestas.find(({ type }) => type === 'empty')?.type ?? respuestas[0].type,
        message: respuestas.map(({ message }) => message).join('\n\n'),
        data: Object.assign({}, ...respuestas.map(({ data }) => data)),
      };
    }
  }

  if (!contenidoSensibleChatbot(pregunta)) {
    const soporte = await responderSoporte(pregunta, conversacion,
      permisosVigentes ?? (() => obtenerPermisos(usuario.idRol, usuario.id)), signal);
    if (soporte) return soporte;
  }

  const texto = normalizar(pregunta);
  const operacionMixta = /\b(?:elimin\w*|borra\w*|modifica\w*|desactiva\w*|edita\w*|anula\w*|cancela\w*|confirma\w* (?:el |un )?pedido)\b/.test(texto);
  const reporte = contenidoSensibleChatbot(pregunta) || operacionMixta ? null : reportarTurno(pregunta);
  if (reporte?.cantidad === 0 || reporte?.cantidad > MAX_FILAS_REPORTE) return {
    type: 'clarification', reason: 'ambigua', message: 'Puedes exportar entre 1 y ' + MAX_FILAS_REPORTE + ' filas. Ajusta la cantidad o acota los filtros.',
  };
  const previo = reporte?.anterior ? contextoReporte(conversacion) : null;
  if (reporte?.anterior && !previo) return {
    type: 'clarification', reason: 'ambigua',
    message: 'No hay un resultado de lectura vigente en esta conversación. Indica qué información y periodo quieres exportar.',
  };
  if (previo && !reporte.actualizado) {
    const permisos = permisosVigentes ?? await obtenerPermisos(usuario.idRol, usuario.id);
    return responderReporte({ previo, permisos, usuario, conversacion, signal });
  }
  const seleccion = reporte ? previo?.consulta.seleccion : resolverSeleccionLectura(conversacion, pregunta);
  const pendiente = conversacion?.reportePendiente;
  const continuacionReporte = seleccion?.herramienta && pendiente?.herramienta === seleccion.herramienta ? pendiente : null;
  if (conversacion && !conversacion.seleccionLectura) conversacion.reportePendiente = null;
  const preguntaLectura = reporte && !previo ? consultaDelReporte(pregunta) : pregunta;
  let intencion = previo?.consulta ?? seleccion ?? interpretarPregunta(preguntaLectura, conversacion?.referencia, ahora, { paraReporte: Boolean(reporte) });
  if (intencion.respuesta?.reason === 'fuera_de_alcance' && !intencion.bloqueada) {
    intencion = await interpretarConGemini(preguntaLectura, conversacion?.referencia, usuario, signal, ahora, permisosVigentes) ?? intencion;
  }
  if (intencion.respuesta) return intencion.respuesta;
  const { herramienta, argumentos } = intencion;
  const exportacion = (reporte || continuacionReporte) && esHerramientaReporte(herramienta);
  const limitado = previo?.limitado ?? continuacionReporte?.limitado ??
    (reporte?.limitado || limiteSolicitado(texto) !== undefined);
  const cantidad = reporte?.cantidad || continuacionReporte?.cantidad || previo?.cantidad;
  const limiteNuevo = exportacion ? limiteNuevoReporte(herramienta, argumentos, limitado, cantidad) : undefined;
  if (herramienta === 'solicitarAclaracion' && /\b(?:ventas?|vend\w*|factur\w*|ingresos?)\b/.test(normalizar(pregunta))) {
    if (conversacion) conversacion.referencia = { ultima: 'ventas', pendienteVentas: true };
    return sugerirPeriodo();
  }
  if (signal.aborted) throw new AppError('La consulta fue cancelada o agotó el tiempo permitido.', 504);
  const permisos = intencion.permisos ?? permisosVigentes ?? await obtenerPermisos(usuario.idRol, usuario.id);
  if (exportacion) verificarPermisoReporte(permisosReporte(herramienta, argumentos, permisos), permisos);
  const entidades = {};
  const resultado = HERRAMIENTAS_CHATBOT.some(({ name }) => name === herramienta)
    ? await ejecutarHerramienta(herramienta, argumentos, usuario, signal, permisos)
    : await ejecutarConsultaAdministrativa(herramienta, argumentos, usuario, signal, { permisos, conversacion, seleccion,
      limiteReporte: limiteNuevo, entidades: previo?.consulta.entidades,
      registrarEntidad: (campo, id) => { entidades[campo] = id; } });
  if (!signal.aborted && ['success', 'empty'].includes(resultado.type)) {
    if (exportacion) {
      return responderReporte({ consulta: { herramienta, argumentos, seleccion, entidades }, resultado,
        permisos, usuario, conversacion, signal, limiteNuevo, limitado, cantidad });
    }
    recordarConsulta(conversacion, herramienta, argumentos, resultado, filtrosTemporales(pregunta, ahora));
    recordarReporte(conversacion, herramienta, argumentos, resultado, permisos, seleccion, ahora, limitado, entidades);
  }
  if (exportacion && conversacion?.seleccionLectura?.herramienta === herramienta) {
    conversacion.reportePendiente = { herramienta, limitado, cantidad };
  }
  return resultado;
}

export function procesarConsultaChatbot({ pregunta, usuario, conversacion, permisosVigentes, signalExterno }) {
  return ejecutarConCupoChatbot({ usuario, conversacion, signalExterno },
    (signal) => procesarConsulta({ pregunta, usuario, conversacion, permisosVigentes, signal }));
}

export async function ejecutarConCupoChatbot({ usuario, conversacion, signalExterno }, ejecutar) {
  if (!usuario?.id) throw new AppError('Sesión no válida.', 401);

  const clave = conversacion ? 'conversacion:' + conversacion.id : 'usuario:' + usuario.id;
  if (consultasActivas.has(clave) || consultasActivas.size >= MAX_CONSULTAS_SIMULTANEAS) {
    throw new AppError('El asistente está ocupado. Intenta nuevamente.', 429);
  }

  const controller = new AbortController();
  const cierre = conversacion?.controller.signal;
  const cancelar = () => controller.abort();
  signalExterno?.addEventListener('abort', cancelar, { once: true });
  cierre?.addEventListener('abort', cancelar, { once: true });
  if (signalExterno?.aborted || cierre?.aborted) cancelar();

  consultasActivas.add(clave);
  const trabajo = Promise.resolve().then(() => ejecutar(controller.signal));
  const liberar = () => consultasActivas.delete(clave);
  trabajo.then(liberar, liberar);

  let temporizador;
  const limite = new Promise((_, reject) => {
    temporizador = setTimeout(() => {
      controller.abort();
      reject(new AppError('La consulta tardó demasiado. Intenta nuevamente.', 504));
    }, TIEMPO_MAXIMO);
  });
  try {
    return await Promise.race([trabajo, limite]);
  } catch (error) {
    if (cierre?.aborted) throw new AppError('La conversación está cerrada.', 410);
    throw error;
  } finally {
    clearTimeout(temporizador);
    signalExterno?.removeEventListener('abort', cancelar);
    cierre?.removeEventListener('abort', cancelar);
  }
}
