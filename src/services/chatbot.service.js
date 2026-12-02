import AppError from '../errors/AppError.js';
import { consultarGemini } from './gemini.service.js';
import { HERRAMIENTAS_CHATBOT, ejecutarHerramienta } from './chatbotConsultas.service.js';
import { DECLARACIONES_LECTURA, ejecutarConsultaAdministrativa } from './chatbotAdministrativo.service.js';
import { interpretarPregunta } from './chatbotIntenciones.service.js';
import { recordarConsulta } from './chatbotConversacion.service.js';
import { esTurnoPedido } from './chatbotBorradores.service.js';
import { prepararPropuesta } from './chatbotPropuestas.service.js';
import { verificarPermisoLectura } from './chatbotLectura.service.js';

const MAX_CONSULTAS_SIMULTANEAS = 3;
const TIEMPO_MAXIMO = 10000;
const consultasActivas = new Set();

const CATALOGO = [...HERRAMIENTAS_CHATBOT, ...DECLARACIONES_LECTURA];
const SYSTEM_PROMPT = [
  'Eres el selector de herramientas de solo lectura del asistente de SIVPRO.',
  'Selecciona una sola herramienta que corresponda a la pregunta administrativa.',
  'Cuando falte un dato o la pregunta sea ambigua, elige solicitarAclaracion.',
  'Si la pregunta está fuera del catálogo, elige consultaNoDisponible.',
  'Solo consultarVentas recibe un argumento: el periodo relativo que indica la pregunta.',
  'El backend resuelve los demás filtros y construye las cifras. No los inventes.',
  'No solicites credenciales, acceso a registros ni ejecutes SQL.',
].join(' ');

async function procesarConsulta({ pregunta, usuario, conversacion, signal }) {
  if (signal.aborted) throw new AppError('La consulta fue cancelada.', 504);

  const borrador = conversacion?.borrador;
  if (esTurnoPedido(pregunta, borrador?.vence > Date.now() ? borrador.entrada : undefined)) {
    if (!conversacion) return {
      type: 'clarification', reason: 'ambigua',
      message: 'Abre una conversación para preparar el pedido.',
    };
    await verificarPermisoLectura(usuario, [['Ventas', 'Ventas', 'Crear']]);
    return prepararPropuesta(pregunta, conversacion, signal);
  }

  const intencion = interpretarPregunta(pregunta, conversacion?.referencia);
  if (intencion.respuesta) return intencion.respuesta;

  const { herramienta } = intencion;
  if (['pagosPendientes', 'produccionPedido', 'serieVentas'].includes(herramienta) ||
      (herramienta === 'consultarInsumosComprados' && intencion.argumentos.insumoId) ||
      (herramienta === 'resumirVentas' && intencion.argumentos.promedio) ||
      (herramienta === 'listarPedidos' && (intencion.argumentos.programados || intencion.argumentos.ids)) ||
      (herramienta === 'productosVendidos' && intencion.argumentos.ascendente)) {
    const resultado = await ejecutarConsultaAdministrativa(herramienta, intencion.argumentos, usuario, signal);
    if (!signal.aborted) recordarConsulta(conversacion, herramienta, intencion.argumentos, resultado);
    return resultado;
  }
  const opciones = CATALOGO.filter(({ name }) =>
    name === herramienta || name === 'solicitarAclaracion' || name === 'consultaNoDisponible');
  const { nombre, argumentos } = await consultarGemini({
    instrucciones: SYSTEM_PROMPT, pregunta: intencion.pregunta, declaraciones: opciones, signal,
  });

  if (signal.aborted) throw new AppError('La consulta fue cancelada o agotó el tiempo permitido.', 504);
  if (!argumentos || typeof argumentos !== 'object' || Array.isArray(argumentos) ||
      (nombre !== 'consultarVentas' && Object.keys(argumentos).length > 0)) {
    throw new AppError('Parámetros no válidos.', 400);
  }
  if (nombre === 'consultarVentas' &&
      (Object.keys(argumentos).length !== 1 || argumentos.periodo !== intencion.argumentos.periodo)) {
    throw new AppError('El periodo solicitado no es válido.', 400);
  }

  const resultado = HERRAMIENTAS_CHATBOT.some(({ name }) => name === nombre)
    ? await ejecutarHerramienta(nombre, argumentos, usuario, signal)
    : await ejecutarConsultaAdministrativa(nombre, intencion.argumentos, usuario, signal);
  if (!signal.aborted && resultado.type !== 'clarification' && resultado.type !== 'error') {
    recordarConsulta(conversacion, nombre, intencion.argumentos, resultado);
  }
  return resultado;
}

export function procesarConsultaChatbot({ pregunta, usuario, conversacion, signalExterno }) {
  return ejecutarConCupoChatbot({ usuario, conversacion, signalExterno },
    (signal) => procesarConsulta({ pregunta, usuario, conversacion, signal }));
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
