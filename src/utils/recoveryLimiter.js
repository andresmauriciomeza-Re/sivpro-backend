import AppError from '../errors/AppError.js';

const MENSAJE_LIMITE = 'Espera un momento antes de pedir otro código.';
const MAX_POR_IP = 10;
const MAX_POR_CORREO = 5;
const VENTANA_MS = 60 * 60 * 1000;
const INTERVALO_MINIMO_MS = 30 * 1000;

const porIp = new Map();
const porCorreo = new Map();
const intentosPorCodigo = new Map();
const verificacionesPorIp = new Map();
const MAX_INTENTOS_CODIGO = 5;
const MAX_VERIFICACIONES_IP = 60;
const MAX_ENTRADAS = 10_000;
const VENTANA_VERIFICACION_MS = 15 * 60 * 1000;
const MENSAJE_VERIFICACION = 'Demasiados intentos. Solicita un código nuevo.';
let proximaLimpieza = 0;

function limpiarEntradas(ahora) {
  if (ahora < proximaLimpieza) return;
  for (const mapa of [porIp, porCorreo, verificacionesPorIp, intentosPorCodigo]) {
    for (const [clave, entrada] of mapa) {
      if (entrada.vence <= ahora) mapa.delete(clave);
    }
  }
  proximaLimpieza = ahora + 60_000;
}

function crearClaveCorreo(correo) {
  return typeof correo === 'string' ? correo.trim().toLowerCase() : '';
}

function obtenerEntrada(mapa, clave) {
  const entrada = mapa.get(clave);
  if (!entrada) {
    return undefined;
  }
  if (entrada.vence <= Date.now()) {
    mapa.delete(clave);
    return undefined;
  }
  return entrada;
}

export function solicitarRateLimit(req, res, next) {
  limpiarEntradas(Date.now());
  const ip = req.ip;
  const correo = crearClaveCorreo(req.body?.correo);

  const entradaIp = obtenerEntrada(porIp, ip);
  if (entradaIp && entradaIp.total >= MAX_POR_IP) {
    return next(new AppError(MENSAJE_LIMITE, 429));
  }

  const entradaCorreo = obtenerEntrada(porCorreo, correo);
  if (entradaCorreo) {
    if (Date.now() - entradaCorreo.ultimo < INTERVALO_MINIMO_MS) {
      return next(new AppError(MENSAJE_LIMITE, 429));
    }
    if (entradaCorreo.total >= MAX_POR_CORREO) {
      return next(new AppError(MENSAJE_LIMITE, 429));
    }
  }

  if ((!entradaIp && porIp.size >= MAX_ENTRADAS) || (!entradaCorreo && porCorreo.size >= MAX_ENTRADAS)) {
    return next(new AppError(MENSAJE_LIMITE, 429));
  }
  registrarSolicitud(ip, correo);
  next();
}

function registrarSolicitud(ip, correo) {
  const ahora = Date.now();

  const entradaIp = obtenerEntrada(porIp, ip);
  if (entradaIp) {
    entradaIp.total += 1;
  } else {
    porIp.set(ip, { total: 1, vence: ahora + VENTANA_MS });
  }

  const entradaCorreo = obtenerEntrada(porCorreo, correo);
  if (entradaCorreo) {
    entradaCorreo.total += 1;
    entradaCorreo.ultimo = ahora;
  } else {
    porCorreo.set(correo, { total: 1, vence: ahora + VENTANA_MS, ultimo: ahora });
  }
}

export function verificarRateLimit(req, res, next) {
  const ahora = Date.now();
  limpiarEntradas(ahora);
  let entrada = obtenerEntrada(verificacionesPorIp, req.ip);
  if ((!entrada && verificacionesPorIp.size >= MAX_ENTRADAS) || entrada?.total >= MAX_VERIFICACIONES_IP) {
    return next(new AppError(MENSAJE_VERIFICACION, 429));
  }
  if (!entrada) {
    entrada = { total: 0, vence: ahora + VENTANA_VERIFICACION_MS };
    verificacionesPorIp.set(req.ip, entrada);
  }
  entrada.total += 1;
  next();
}

// Reserva antes de bcrypt para que las comprobaciones simultáneas compartan el mismo límite.
export function reservarIntentoVerificacion(clave) {
  const ahora = Date.now();
  limpiarEntradas(ahora);
  let entrada = obtenerEntrada(intentosPorCodigo, clave);
  if ((!entrada && intentosPorCodigo.size >= MAX_ENTRADAS) ||
      (entrada && entrada.fallos + entrada.enCurso >= MAX_INTENTOS_CODIGO)) {
    throw new AppError(MENSAJE_VERIFICACION, 429);
  }
  if (!entrada) {
    entrada = { fallos: 0, enCurso: 0, vence: ahora + VENTANA_VERIFICACION_MS };
    intentosPorCodigo.set(clave, entrada);
  }
  entrada.enCurso += 1;
  return (valido) => {
    entrada.enCurso -= 1;
    if (valido) return false;
    entrada.fallos += 1;
    return entrada.fallos >= MAX_INTENTOS_CODIGO;
  };
}
