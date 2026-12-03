import AppError from '../errors/AppError.js';

const API_MODELOS = 'https://generativelanguage.googleapis.com/v1beta/models';
const RESPUESTA_INVALIDA = 'El asistente devolvió una respuesta inválida. Intenta nuevamente.';

function errorGemini(status, datos) {
  if (status === 429) {
    return new AppError('El asistente alcanzó su límite de uso. Intenta más tarde.', 429);
  }
  if (status === 404) {
    return new AppError('El modelo configurado no está disponible para el asistente.', 503);
  }
  if (status === 408 || status === 504) {
    return new AppError('La consulta tardó demasiado. Intenta nuevamente.', 504);
  }
  const detalles = datos?.error?.details;
  const claveInvalida = Array.isArray(detalles) &&
    detalles.some((detalle) => ['API_KEY_INVALID', 'API_KEY_EXPIRED'].includes(detalle?.reason));
  if (status === 401 || status === 403 || claveInvalida) {
    return new AppError('El proveedor rechazó el acceso del asistente.', 503);
  }
  return new AppError('El servicio de inteligencia artificial no está disponible.', 503);
}

export async function consultarGemini({
  instrucciones,
  pregunta,
  declaraciones,
  signal = AbortSignal.timeout(10000),
}) {
  if (signal.aborted) throw new AppError('La consulta fue cancelada o agotó el tiempo permitido.', 504);

  const apiKey = process.env.GEMINI_API_KEY?.trim();
  const modelo = process.env.GEMINI_MODEL?.trim();
  if (!apiKey || !modelo) {
    throw new AppError('El asistente todavía no está configurado.', 503);
  }
  if (!/^gemini-[a-z0-9][a-z0-9.-]*$/.test(modelo)) {
    throw new AppError('El identificador del modelo del asistente no es válido.', 503);
  }

  const nombres = declaraciones.map(({ name }) => name);
  let respuesta;
  let datos;
  try {
    respuesta = await fetch(`${API_MODELOS}/${modelo}:generateContent`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': apiKey,
      },
      redirect: 'error',
      signal,
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: instrucciones }] },
        contents: [{ role: 'user', parts: [{ text: pregunta }] }],
        tools: [{ functionDeclarations: declaraciones }],
        toolConfig: { functionCallingConfig: { mode: 'ANY', allowedFunctionNames: nombres } },
        generationConfig: {
          temperature: 0, maxOutputTokens: 512, candidateCount: 1,
          ...(modelo === 'gemini-3.5-flash-lite' && { thinkingConfig: { thinkingLevel: 'MINIMAL' } }),
        },
      }),
    });

    if (respuesta.ok || respuesta.status === 400) {
      datos = await respuesta.json();
    } else {
      await respuesta.body?.cancel();
    }
  } catch {
    if (signal.aborted) {
      throw new AppError('La consulta fue cancelada o agotó el tiempo permitido.', 504);
    }
    if (respuesta?.ok) throw new AppError(RESPUESTA_INVALIDA, 502);
    if (respuesta) throw errorGemini(respuesta.status);
    throw new AppError('No fue posible conectar con el asistente.', 503);
  }

  if (!respuesta.ok) throw errorGemini(respuesta.status, datos);

  const candidatos = datos?.candidates;
  const partes = candidatos?.[0]?.content?.parts;
  if (!Array.isArray(candidatos) || candidatos.length !== 1 ||
      candidatos[0]?.finishReason !== 'STOP' || !Array.isArray(partes)) {
    throw new AppError(RESPUESTA_INVALIDA, 502);
  }

  const llamadas = partes.filter((parte) => parte && Object.hasOwn(parte, 'functionCall'));
  const llamada = llamadas[0]?.functionCall;
  if (llamadas.length !== 1 || !nombres.includes(llamada?.name)) {
    throw new AppError(RESPUESTA_INVALIDA, 502);
  }

  return {
    nombre: llamada.name,
    argumentos: Object.hasOwn(llamada, 'args') ? llamada.args : {},
  };
}
