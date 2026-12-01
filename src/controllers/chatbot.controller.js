
import {
  procesarConsultaChatbot,
} from '../services/chatbot.service.js';

export async function consultarChatbotController(
  req,
  res,
  next
) {
  const controller = new AbortController();

  const cancelarSolicitud = () => {
    if (!res.writableEnded) {
      controller.abort();
    }
  };

  res.once('close', cancelarSolicitud);

  try {
    const { pregunta, contexto } = req.consultaChatbot;

    const resultado = await procesarConsultaChatbot({
      pregunta,
      contexto,
      usuario: req.usuario,
      signalExterno: controller.signal,
    });

    if (
      controller.signal.aborted ||
      res.destroyed
    ) {
      return;
    }

    return res.status(200).json(resultado);
  } catch (error) {
    if (
      controller.signal.aborted ||
      res.destroyed
    ) {
      return;
    }

    next(error);
  } finally {
    res.removeListener(
      'close',
      cancelarSolicitud
    );
  }
}
