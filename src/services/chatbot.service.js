import AppError from '../errors/AppError.js';
import { obtenerPermisos } from './auth.service.js';
import { HERRAMIENTAS_CHATBOT, ejecutarHerramienta } from './chatbotConsultas.service.js';
import { ejecutarConsultaAdministrativa } from './chatbotAdministrativo.service.js';
import { filtrosTemporales, interpretarPregunta, normalizar } from './chatbotIntenciones.service.js';
import { recordarConsulta, resolverSeleccionLectura } from './chatbotConversacion.service.js';
import { reconocerCortesia } from './chatbotCortesia.service.js';
import { interpretarConGemini } from './chatbotSemantica.service.js';
import { esTurnoPedido } from './chatbotBorradores.service.js';
import { prepararPropuesta } from './chatbotPropuestas.service.js';
import { verificarPermisoLectura } from './chatbotLectura.service.js';

const MAX_CONSULTAS_SIMULTANEAS = 3;
const TIEMPO_MAXIMO = 10000;
const consultasActivas = new Set();

const sugerirPeriodo = () => ({
  type: 'clarification', reason: 'ambigua', message: '¿Desea consultar las ventas de hoy, ayer, esta semana o este mes?',
});

async function procesarConsulta({ pregunta, usuario, conversacion, permisosVigentes, signal }) {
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

  const seleccion = resolverSeleccionLectura(conversacion, pregunta);
  let intencion = seleccion ?? interpretarPregunta(pregunta, conversacion?.referencia, ahora);
  if (intencion.respuesta?.reason === 'fuera_de_alcance' && !intencion.bloqueada) {
    intencion = await interpretarConGemini(pregunta, conversacion?.referencia, usuario, signal, ahora, permisosVigentes) ?? intencion;
  }
  if (intencion.respuesta) return intencion.respuesta;
  const { herramienta, argumentos } = intencion;
  if (herramienta === 'solicitarAclaracion' && /\b(?:ventas?|vend\w*|factur\w*|ingresos?)\b/.test(normalizar(pregunta))) {
    if (conversacion) conversacion.referencia = { ultima: 'ventas', pendienteVentas: true };
    return sugerirPeriodo();
  }
  if (signal.aborted) throw new AppError('La consulta fue cancelada o agotó el tiempo permitido.', 504);
  const permisos = intencion.permisos ?? permisosVigentes ?? await obtenerPermisos(usuario.idRol, usuario.id);
  const resultado = HERRAMIENTAS_CHATBOT.some(({ name }) => name === herramienta)
    ? await ejecutarHerramienta(herramienta, argumentos, usuario, signal, permisos)
    : await ejecutarConsultaAdministrativa(herramienta, argumentos, usuario, signal, { permisos, conversacion, seleccion });
  if (!signal.aborted && ['success', 'empty'].includes(resultado.type)) {
    recordarConsulta(conversacion, herramienta, argumentos, resultado, filtrosTemporales(pregunta, ahora));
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
