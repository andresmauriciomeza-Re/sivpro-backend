import { ZONA_HORARIA_NEGOCIO } from '../config/ventas.js';

const reloj = new Intl.DateTimeFormat('es-CO', {
  timeZone: ZONA_HORARIA_NEGOCIO, hour: 'numeric', hourCycle: 'h23',
});
const saludo = /^(?:hola(?:\s+(?:buenos días|buen día|buenas tardes|buenas noches|(?:muy )?buenas))?|buenos días|buen día|buenas tardes|buenas noches|(?:muy )?buenas)(?=$|[\s,.;!?¡¿])/iu;
const signos = /^[\s,.;!?¡¿]+|[\s,.;!?¡¿]+$/gu;

export function reconocerCortesia(pregunta, nombre, ahora = new Date()) {
  const texto = pregunta.replace(signos, '');
  if (/^(?:muchas |mil )?gracias(?: por (?:la información|la ayuda|tu ayuda|todo))?$/iu.test(texto)) {
    return { respuesta: { type: 'success', message: 'Con mucho gusto. ¿Necesita consultar algo más?' } };
  }
  if (/^(?:hasta (?:luego|pronto|mañana)|adiós|chao|chau|nos vemos)$/iu.test(texto)) {
    return { respuesta: { type: 'success', message: '¡Hasta pronto! Que tenga un buen día.' } };
  }
  const inicio = saludo.exec(texto);
  const resto = inicio ? texto.slice(inicio[0].length).replace(signos, '') : texto;
  if (/^(?:cómo (?:estás|está|vas)|qué tal)$/iu.test(resto)) {
    return { respuesta: { type: 'success', message: 'Estoy bien, gracias. ¿En qué puedo ayudarle?' } };
  }
  if (!inicio) return { pregunta };
  if (resto) return { pregunta: resto };

  const hora = Number(reloj.format(ahora));
  const saludoLocal = hora < 12 ? 'Buenos días' : hora < 19 ? 'Buenas tardes' : 'Buenas noches';
  const primerNombre = typeof nombre === 'string' ? nombre.trim().split(/\s+/u)[0] : '';
  const trato = /^[\p{L}\p{M}'’-]{1,50}$/u.test(primerNombre) ? ', ' + primerNombre : '';
  return { respuesta: { type: 'success', message: '¡' + saludoLocal + trato + '! ¿En qué puedo ayudarle hoy?' } };
}
