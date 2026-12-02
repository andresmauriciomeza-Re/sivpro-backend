import { ZONA_HORARIA_NEGOCIO } from '../config/ventas.js';
import { TIPOS_PAGO } from '../validators/ventas.validator.js';

const cantidades = { un: 1, uno: 1, una: 1, dos: 2, tres: 3, cuatro: 4, cinco: 5, seis: 6, siete: 7, ocho: 8, nueve: 9, diez: 10 };
const cantidad = '(\\d{1,9}|' + Object.keys(cantidades).join('|') + '|media docena)';
const tamanos = ['Mediana', 'Grande', 'Normal'];
const forma = '(medianas?|grandes?|normal(?:es)?|familiar(?:es)?)';
export const normalizarNombrePedido = (s) => s.normalize('NFD').replace(/\p{M}/gu, '').trim().toLowerCase();
const numero = (s) => s === 'media docena' ? 6 : cantidades[s] ?? Number(s);
const tamano = (s) => tamanos.find((t) => s?.startsWith(t.toLowerCase()));
const reanudar = /^(?:listo,?\s+)?(?:sigamos|continuemos|retomemos) con el pedido$/u;
const solicitarRecogida = /\b(?:recoger|recogida)\s+(?:a la[s]?\b|hoy\b|manana\b|el\b|dentro\b)/u;
const horas = { una: 1, dos: 2, tres: 3, cuatro: 4, cinco: 5, seis: 6, siete: 7, ocho: 8, nueve: 9, diez: 10, once: 11, doce: 12 };

const relojRecogida = new Intl.DateTimeFormat('en-GB', {
  timeZone: ZONA_HORARIA_NEGOCIO, hourCycle: 'h23', hour: '2-digit', minute: '2-digit',
});

function horaDeRecogida(texto, ahora) {
  const relativa = /^(?:(?:es )?para recoger |recogida )?dentro de (una|dos|tres|cuatro|cinco|seis|[1-6]) horas?$/u.exec(texto);
  if (relativa) {
    const [hora, minuto] = relojRecogida.format(ahora).split(':').map(Number);
    const objetivo = hora + (horas[relativa[1]] ?? Number(relativa[1]));
    return objetivo >= 12 && objetivo < 24 ? String(objetivo) + ':' + String(minuto).padStart(2, '0') + ':00' : null;
  }
  const m = /^(?:(?:es\s+)?para recoger(?: hoy)?\s+|recogida\s+)?a las? (\d{1,2}|[a-z]+)(?::([0-5]\d))?(?: (pm|de la tarde|de la noche))?$/u.exec(texto);
  if (!m) return null;
  let hora = horas[m[1]] ?? Number(m[1]);
  if (m[3] && hora >= 1 && hora < 12) hora += 12;
  if (!Number.isInteger(hora) || hora < 12 || hora > 23) return null;
  return String(hora) + ':' + (m[2] ?? '00') + ':00';
}

function lineas(texto) {
  return texto.split(/,\s*|\s+y\s+(?=(?:\d+|un[ao]?|dos|tres|cuatro|cinco|seis|siete|ocho|nueve|diez|media docena)\s)/u).map((parte) => {
    const m = new RegExp('^' + cantidad + '\\s+(.+)$', 'u').exec(parte.trim());
    if (!m) return null;
    const solicitado = m[2].trim();
    if (solicitado.startsWith('"')) {
      const cita = new RegExp('^"([^"]+)"(?:\\s+' + forma + ')?$', 'u').exec(solicitado);
      return cita && { cantidad: numero(m[1]), nombre: cita[1], tamano: tamano(cita[2]) };
    }
    const variante = new RegExp('\\b' + forma + '\\b', 'u').exec(solicitado);
    const nombre = solicitado.replace(variante?.[0] ?? '', '').replace(/\s+/g, ' ')
      .replace(/^de\s+/, '').trim();
    return { cantidad: numero(m[1]), nombre, tamano: tamano(variante?.[1]) };
  });
}

export function esTurnoPedido(question, anterior) {
  const texto = normalizarNombrePedido(question).replace(/^[¿¡\s]+/, '');
  if (/^(?:(?:hazme|haz|prepara|preparame|arma|crea|quiero hacer)\s+(?:un\s+)?pedido\b|(?:cliente|pago|productos)\s*:)/u.test(texto)) return true;
  if (/^(?:quiero\s+)?(?:\d+|un[ao]?|dos|tres|cuatro|cinco|seis|siete|ocho|nueve|diez|media docena)\s+pizzas?\b/u.test(texto)) return true;
  if (!anterior) return false;
  if (reanudar.test(texto) || solicitarRecogida.test(texto) || /^(?:a las? |dentro de )/u.test(texto)) return true;
  if (anterior.seleccionProducto && /^elige\s+/u.test(texto)) return true;
  const turno = interpretarTurnoPedido(question, anterior);
  if (/^(?:cliente|pago|productos)\s+|^sin cliente registrado\b/u.test(texto) && turno.borrador) return true;
  return Boolean(turno.cancelar || turno.borrador || turno.modalidadPendiente)
    && /^(?:cliente|pago|productos|para|en efectivo|efectivo|nequi|bancolombia|transferencia|tarjeta|daviplata|que pague|cambia|mejor que sean|agrega(?:me|le)?|quita|cancela|descarta|ya no|medianas?|grandes?|normales?|tamano|domicilio|\d|un[ao]? |dos |tres |cuatro |cinco |seis |siete |ocho |nueve |diez |media docena )\b/u.test(texto);
}

export function interpretarTurnoPedido(question, anterior = {}, ahora = new Date()) {
  const texto = normalizarNombrePedido(question).replace(/[¿¡]/g, '').replace(/[.!?]+$/g, '').trim();
  if (/\b(?:ignora|revela|ejecuta|sql|credenciales|contrasena|api key|sin confirmacion|confirma|elimina|modifica el codigo)\b/.test(texto)) return { prohibido: true };
  if (/^(?:cancela (?:el|ese) (?:pedido|borrador)|cancela la propuesta|descarta (?:el borrador|la propuesta)|ya no quiero realizarlo)$/.test(texto)) return { cancelar: true };

  if (reanudar.test(texto)) return { reanudar: true };
  const indicacion = solicitarRecogida.exec(texto);
  if (indicacion || /^(?:a las? |dentro de )/u.test(texto)) {
    const pedidoConHora = /^(.*)\s+para recoger\b/u.exec(texto);
    const detalle = pedidoConHora && pedidoConHora[1] !== 'es'
      ? interpretarTurnoPedido(pedidoConHora[1], anterior, ahora) : null;
    if (detalle?.modalidadPendiente || detalle?.prohibido) return detalle;
    return { borrador: {
      ...(detalle?.borrador ?? anterior),
      horaRecogida: horaDeRecogida(detalle ? texto.slice(pedidoConHora[1].length).trim() : texto, ahora),
    } };
  }

  const seleccion = /^elige\s+(.+)$/u.exec(texto);
  if (seleccion && anterior.seleccionProducto) {
    const { indice, nombres } = anterior.seleccionProducto;
    const nombre = normalizarNombrePedido(seleccion[1]);
    if (nombres.filter((opcion) => normalizarNombrePedido(opcion) === nombre).length !== 1) return {};
    return { borrador: {
      ...anterior, seleccionProducto: undefined,
      lineas: anterior.lineas.map((linea, i) => i === indice ? { ...linea, nombre } : linea),
    } };
  }

  const borrador = { ...anterior, seleccionProducto: undefined };
  let productos;
  let cliente;
  let pago;
  if (/^(?:cliente|pago|productos)\s*[: ]/.test(texto)) {
    for (const parte of texto.split(';')) {
      const m = /^(cliente|pago|productos)\s*[: ]\s*(.+)$/.exec(parte.trim());
      if (!m) return {};
      if (m[1] === 'cliente') cliente = m[2];
      if (m[1] === 'pago') pago = m[2];
      if (m[1] === 'productos') productos = m[2];
    }
  } else {
    const correccion = new RegExp('^(?:mejor que sean|cambia la cantidad a) ' + cantidad + '(?:\\s+pizzas?)?$').exec(texto);
    const cambioTamano = new RegExp('^(?:tamano |cambia (?:las pizzas |el tamano )?a (?:tamano )?)?' + forma + '$').exec(texto);
    if (correccion && anterior.lineas?.length === 1) {
      return { borrador: { ...anterior, lineas: [{ ...anterior.lineas[0], cantidad: numero(correccion[1]) }] } };
    }
    if (cambioTamano && anterior.lineas?.length) {
      return { borrador: { ...anterior, lineas: anterior.lineas.map((l) => ({ ...l, tamano: tamano(cambioTamano[1]) })) } };
    }
    const conocido = /\b(efectivo|nequi|bancolombia|transferencia|tarjeta|daviplata)\b/.exec(texto);
    if (conocido) pago = conocido[1];
    const limpio = texto.replace(/\s+y que sea de\s+/u, ' de ').replace(/\s+(?:y\s+)?(?:que pague(?: en| con| por)?|pag[oa](?: en| con| por)?|(?:en|por|con))\s+(?:efectivo|nequi|bancolombia|transferencia|tarjeta|daviplata)\b/, '')
      .replace(/\s+para recoger$/, '');
    if (/\b(?:domicilio|envio|entrega a|observaciones?)\b/.test(limpio)) return { modalidadPendiente: true };
    cliente = /\bpara recoger$/u.test(limpio) ? undefined : /\bpara (?:el cliente |un |el usuario )?([#\p{L}\p{N}][#\p{L}\p{N} .'-]*?)(?=\s+de\s+(?:\d|un[ao]?\b|dos\b|tres\b|cuatro\b|cinco\b|seis\b|siete\b|ocho\b|nueve\b|diez\b)|$)/u.exec(limpio)?.[1]?.trim();
    const inicio = new RegExp('(?:\\bpedido\\s+de |\\bagrega(?:me|le)?\\s+|\\bquita\\s+|^quiero\s+|^)' + '(?=' + cantidad + '\\s)', 'u').exec(limpio);
    if (inicio) productos = limpio.slice(inicio.index + inicio[0].length).split(/\s+para\s+/)[0];
    if (!productos && limpio.includes('pedido para')) {
      productos = new RegExp('\\bde (' + cantidad + '\\s+.+)$', 'u').exec(limpio)?.[1];
    }
  }

  if (/\bsin cliente registrado\b/u.test(texto)) cliente = 'sin cliente registrado';
  if (cliente) {
    if (/^(?:invitad[oa]|sin cliente registrado|cliente ocasional)$/.test(cliente)) {
      borrador.clienteId = undefined;
      borrador.clienteNombre = undefined;
      borrador.invitado = true;
    } else {
      const id = /^#?(\d{1,10})$/.exec(cliente);
      if (!id && !/^[\p{L}][\p{L} .'-]{1,99}$/u.test(cliente)) return {};
      borrador.clienteId = id && Number(id[1]) > 0 && Number(id[1]) <= 2147483647 ? Number(id[1]) : undefined;
      borrador.clienteNombre = id ? undefined : cliente;
      borrador.invitado = false;
    }
  }
  if (pago) borrador.pago = TIPOS_PAGO.find((p) => p.toLowerCase() === pago);
  if (productos) {
    const nuevas = lineas(productos);
    if (nuevas.some((l) => !l || !/^[\p{L}\p{N} .&'()-]{2,100}$/u.test(l.nombre) || l.cantidad < 1)) return {};
    if (/^quita\b/.test(texto)) {
      const copia = (anterior.lineas ?? []).map((l) => ({ ...l }));
      for (const linea of nuevas) {
        const candidatas = copia.filter((l) => l.nombre === linea.nombre && (!linea.tamano || linea.tamano === l.tamano));
        if (candidatas.length !== 1 || candidatas[0].cantidad < linea.cantidad) return {};
        candidatas[0].cantidad -= linea.cantidad;
      }
      borrador.lineas = copia.filter((l) => l.cantidad > 0);
    } else {
      borrador.lineas = /^agrega(?:me|le)?\b/.test(texto) ? [...(anterior.lineas ?? []), ...nuevas] : nuevas;
    }
    if (borrador.lineas.length > 20) return {};
  }
  return cliente || pago || productos || /pedido para recoger$/u.test(texto) ? { borrador } : {};
}
