
import AppError from '../errors/AppError.js';

const ANTHROPIC_URL = 'https://api.anthropic.com/v1/messages';

export async function consultarAnthropic({
  system,
  messages,
  tools,
  signal,
}) {
  const apiKey = process.env.ANTHROPIC_API_KEY;
  const model = process.env.ANTHROPIC_MODEL;

  if (!apiKey || !model) {
    throw new AppError(
      'El asistente todavía no está configurado.',
      503
    );
  }

  const body = {
    model,
    max_tokens: 600,
    temperature: 0,
    system,
    messages,
  };

  if (Array.isArray(tools) && tools.length > 0) {
    body.tools = tools;
    body.tool_choice = {
      type: 'any',
    };
  }

  let respuesta;

  try {
    respuesta = await fetch(ANTHROPIC_URL, {
      method: 'POST',

      headers: {
        'Content-Type': 'application/json',
        'x-api-key': apiKey,
        'anthropic-version': '2023-06-01',
      },

      body: JSON.stringify(body),
      signal,
    });
  } catch (error) {
    if (signal?.aborted) {
      throw new AppError(
        'La consulta superó el tiempo permitido.',
        504
      );
    }

    throw new AppError(
      'No fue posible conectar con el asistente.',
      503
    );
  }

  if (respuesta.status === 429) {
    throw new AppError(
      'El asistente está ocupado. Intenta nuevamente.',
      429
    );
  }

  if (!respuesta.ok) {
    throw new AppError(
      'El servicio de inteligencia artificial no está disponible.',
      503
    );
  }

  const datos = await respuesta.json();

  if (!Array.isArray(datos.content)) {
    throw new AppError(
      'El asistente devolvió una respuesta inválida.',
      502
    );
  }

  return datos.content;
}
