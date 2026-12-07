import AppError from '../errors/AppError.js';

const MAX_LENGTH = 255;

export function validarLogin(req, res, next) {
  const { correo, contrasena } = req.body || {};

  if (
    typeof correo !== 'string' ||
    correo.trim().length === 0 ||
    correo.length > MAX_LENGTH
  ) {
    throw new AppError(
      'El correo es obligatorio, debe ser texto y no puede superar 255 caracteres.',
      400
    );
  }

  if (
    typeof contrasena !== 'string' ||
    contrasena.length === 0 ||
    contrasena.length > MAX_LENGTH
  ) {
    throw new AppError(
      'La contraseña es obligatoria, debe ser texto y no puede superar 255 caracteres.',
      400
    );
  }

  next();
}

function esIdTokenFirebase(valor) {
  return typeof valor === 'string' && valor.length <= 8192 &&
    /^[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+){2}$/.test(valor);
}

export function validarIngresoGoogle(req, res, next) {
  const [esquema, idToken, extra] = (req.headers.authorization || '').split(' ');
  if (esquema !== 'Bearer' || !esIdTokenFirebase(idToken) || extra !== undefined) {
    throw new AppError('La credencial de Google no es válida.', 401, 'GOOGLE_TOKEN_INVALIDO');
  }
  req.firebaseIdToken = idToken;
  next();
}

function validarConfirmacion(body, vincular, codigo = 'CONFIRMACION_GOOGLE_INVALIDA') {
  const campos = vincular ? ['contrasena', 'firebaseIdToken'] : ['contrasena'];
  if (
    !body || typeof body !== 'object' || Array.isArray(body) ||
    Object.keys(body).some(campo => !campos.includes(campo)) ||
    typeof body.contrasena !== 'string' ||
    !body.contrasena.length || body.contrasena.length > MAX_LENGTH ||
    (vincular && !esIdTokenFirebase(body.firebaseIdToken))
  ) {
    throw new AppError('Los datos de confirmación son inválidos.', 400, codigo);
  }
}

export function validarVinculacionGoogle(req, res, next) {
  validarConfirmacion(req.body, true);
  next();
}

export function validarDesvinculacionGoogle(req, res, next) {
  validarConfirmacion(req.body, false);
  next();
}

export function validarRevocacionSesiones(req, res, next) {
  validarConfirmacion(req.body, false, 'CONFIRMACION_SESIONES_INVALIDA');
  next();
}

// Registro público: solo CC, CE y Pasaporte (el frontend manda el código "PP";
// "Pasaporte" se acepta como alias). TI u otro tipo → 400.
const TIPOS_DOCUMENTO = ['CC', 'CE', 'PP', 'Pasaporte'];

const TIPO_GUARDADO = {
  CC: 'CC',
  CE: 'CE',
  PP: 'Pasaporte',
  Pasaporte: 'Pasaporte',
};

// Lista blanca del registro público: cualquier otra clave (rol, estado, id…)
// se rechaza con 400.
const CAMPOS_REGISTRO = [
  'tipoDocumento',
  'numeroDocumento',
  'nombre',
  'correo',
  'telefono',
  'contrasena',
];

const LONGITUD_NUMERO = {
  CC: { min: 6, max: 10 },
  CE: { min: 6, max: 12 },
  Pasaporte: { min: 6, max: 12 },
};

const LETRA = '[A-Za-z\\u00C1-\\u00D6\\u00D8-\\u00DC\\u00E1-\\u00F6\\u00F8-\\u00FC]';
const REGEX_NOMBRE = new RegExp(`^${LETRA}+(?: ${LETRA}+)*$`);
// Mismo formato que el frontend (campo.tsx): sin lista de dominios; local con
// letras, dígitos y . _ % + -, y extensión final de al menos 2 letras.
const REGEX_CORREO =
  /^[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}$/;
// Regla única de teléfono (misma que el frontend): solo números, entre 7 y
// 15 dígitos. Ya no se exige empezar por 3 (acepta fijo o celular).
const REGEX_TELEFONO = /^\d{7,15}$/;
// Igual que el frontend: minúscula y mayúscula Unicode (Ñ, Á… cuentan) y un número.
const REGEX_PASSWORD_SEGURA = /(?=.*\p{Ll})(?=.*\p{Lu})(?=.*\d)/u;

const MAX_CORREO = 60;
const MAX_NOMBRE = 100;
const MIN_NOMBRE = 2;
const MIN_CONTRASENA = 8;
const MAX_CONTRASENA_CARACTERES = 72;
const MAX_CONTRASENA_BYTES = 72;

function esTexto(valor) {
  return typeof valor === 'string' && valor.trim().length > 0;
}

const MENSAJES = {
  tipoDocumento: 'Tipo de documento no válido.',
  numeroDocumento: 'El número de documento no es válido.',
  nombre: 'El nombre no es válido.',
  correo: 'Ingresa un correo válido y sin espacios.',
  telefono: 'El teléfono debe tener solo números, entre 7 y 15 dígitos.',
  contrasena: 'La contraseña no cumple los requisitos.',
};

export function validarFormatoCorreo(correo) {
  if (!esTexto(correo)) {
    throw new AppError(MENSAJES.correo, 400);
  }

  const correoLimpio = correo.trim().toLowerCase();
  if (correoLimpio.length > MAX_CORREO || !REGEX_CORREO.test(correoLimpio)) {
    throw new AppError(MENSAJES.correo, 400);
  }
  const local = correoLimpio.split('@')[0];
  if (local.startsWith('.') || local.endsWith('.')) {
    throw new AppError(MENSAJES.correo, 400);
  }

  return correoLimpio;
}

export function validarFormatoContrasena(contrasena) {
  if (typeof contrasena !== 'string' || contrasena.length === 0) {
    throw new AppError(MENSAJES.contrasena, 400);
  }

  if (
    contrasena.length < MIN_CONTRASENA ||
    contrasena.length > MAX_CONTRASENA_CARACTERES ||
    Buffer.byteLength(contrasena, 'utf8') > MAX_CONTRASENA_BYTES ||
    /\s/.test(contrasena) ||
    !REGEX_PASSWORD_SEGURA.test(contrasena)
  ) {
    throw new AppError(MENSAJES.contrasena, 400);
  }
}

/**
 * PUT /auth/perfil: actualiza el teléfono y acepta el correo vigente; otro campo del
 * body (nombre, documento, rol, estado, id…) se descarta al reescribir
 * req.body. El teléfono usa la MISMA regla única que el registro (solo
 * números, entre 7 y 15 dígitos), centralizada en MENSAJES/REGEX_TELEFONO.
 */
export function validarActualizacionPerfil(req, res, next) {
  const body = req.body || {};

  const correo = body.correo === undefined ? null : validarFormatoCorreo(body.correo);

  if (typeof body.telefono !== 'string') {
    throw new AppError('El teléfono es obligatorio.', 400);
  }
  const telefono = body.telefono.replace(/\s+/g, '');
  if (!REGEX_TELEFONO.test(telefono)) {
    throw new AppError(MENSAJES.telefono, 400);
  }

  req.body = { correo, telefono };
  next();
}

export function validarSolicitudCambioCorreo(req, res, next) {
  const { correo, contrasena } = req.body ?? {};
  validarConfirmacion({ contrasena }, false, 'CAMBIO_CORREO_SOLICITUD_INVALIDA');
  req.body = { correo: validarFormatoCorreo(correo), contrasena };
  next();
}

export function validarConfirmacionCambioCorreo(req, res, next) {
  const { solicitud, codigo } = req.body ?? {};
  if (typeof solicitud !== 'string' || solicitud.length !== 64 || !/^[a-f0-9]+$/.test(solicitud) ||
      typeof codigo !== 'string' || codigo.length !== 6 || !/^\d+$/.test(codigo)) {
    throw new AppError('El código es incorrecto o venció.', 400, 'CAMBIO_CORREO_CODIGO_INVALIDO');
  }
  req.body = { solicitud, codigo };
  next();
}

// Registro con Google: sin correo (sale del ID token) y con términos aceptados.
const CAMPOS_REGISTRO_GOOGLE = [
  ...CAMPOS_REGISTRO.filter((campo) => campo !== 'correo'),
  'aceptaTerminos',
];

function normalizarRegistro(body, camposPermitidos, { conCorreo }) {
  if (typeof body !== 'object' || Array.isArray(body)) {
    throw new AppError('La solicitud no es válida.', 400);
  }
  if (Object.keys(body).some((campo) => !camposPermitidos.includes(campo))) {
    throw new AppError('La solicitud tiene campos no permitidos.', 400);
  }

  const { tipoDocumento, numeroDocumento, nombre, correo, telefono, contrasena } =
    body;

  if (!esTexto(tipoDocumento)) {
    throw new AppError(MENSAJES.tipoDocumento, 400);
  }

  const tipoOriginal = tipoDocumento.trim();
  if (!TIPOS_DOCUMENTO.includes(tipoOriginal)) {
    throw new AppError(MENSAJES.tipoDocumento, 400);
  }
  const tipo = TIPO_GUARDADO[tipoOriginal];

  if (!esTexto(numeroDocumento)) {
    throw new AppError(MENSAJES.numeroDocumento, 400);
  }

  const numero = numeroDocumento.trim();
  const limites = LONGITUD_NUMERO[tipo];
  if (!/^\d+$/.test(numero)) {
    throw new AppError(MENSAJES.numeroDocumento, 400);
  }
  if (numero.length < limites.min || numero.length > limites.max) {
    throw new AppError(MENSAJES.numeroDocumento, 400);
  }

  if (!esTexto(nombre)) {
    throw new AppError(MENSAJES.nombre, 400);
  }

  const nombreLimpio = nombre.trim();
  if (
    nombreLimpio.length < MIN_NOMBRE ||
    nombreLimpio.length > MAX_NOMBRE ||
    !REGEX_NOMBRE.test(nombreLimpio)
  ) {
    throw new AppError(MENSAJES.nombre, 400);
  }

  const correoLimpio = conCorreo ? validarFormatoCorreo(correo) : undefined;

  if (!esTexto(telefono)) {
    throw new AppError(MENSAJES.telefono, 400);
  }

  const telefonoLimpio = telefono.replace(/\s+/g, '');
  if (!REGEX_TELEFONO.test(telefonoLimpio)) {
    throw new AppError(MENSAJES.telefono, 400);
  }

  validarFormatoContrasena(contrasena);

  return {
    tipoDocumento: tipo,
    numeroDocumento: numero,
    nombre: nombreLimpio,
    ...(conCorreo && { correo: correoLimpio }),
    telefono: telefonoLimpio,
    contrasena,
  };
}

export function validarRegistro(req, res, next) {
  req.body = normalizarRegistro(req.body || {}, CAMPOS_REGISTRO, { conCorreo: true });
  next();
}

export function validarRegistroGoogle(req, res, next) {
  const body = req.body || {};
  const datos = normalizarRegistro(body, CAMPOS_REGISTRO_GOOGLE, { conCorreo: false });
  if (body.aceptaTerminos !== true) {
    throw new AppError('Debes aceptar los términos y condiciones.', 400);
  }
  req.body = datos;
  next();
}

/**
 * Datos básicos de una persona (alta de cliente o empleado): tipo y número de
 * documento, nombre, correo y teléfono. `telefonoOpcional` acepta el formato
 * del formulario de empleado, donde el teléfono puede ir vacío; con valor
 * aplica la MISMA regla única (solo números, entre 7 y 15 dígitos).
 */
export function validarDatosPersona(body, { telefonoOpcional = false } = {}) {
  const datos = body || {};
  const tipo = TIPO_GUARDADO[datos.tipoDocumento];
  if (!tipo) throw new AppError(MENSAJES.tipoDocumento, 400);
  const numero = typeof datos.numeroDocumento === 'string' ? datos.numeroDocumento.trim() : '';
  const limites = LONGITUD_NUMERO[tipo];
  if (!/^\d+$/.test(numero) || numero.length < limites.min || numero.length > limites.max) {
    throw new AppError(MENSAJES.numeroDocumento, 400);
  }
  const contacto = validarNombreCorreoTelefono(datos, { telefonoOpcional });
  return { tipoDocumento: tipo, numeroDocumento: numero, ...contacto };
}

/** Nombre, correo y teléfono con las mismas reglas y longitudes que el alta
 *  (también lo usa la edición de empleados, que no recibe el documento). */
export function validarNombreCorreoTelefono(body, { telefonoOpcional = false } = {}) {
  const datos = body || {};
  const nombre = typeof datos.nombre === 'string' ? datos.nombre.trim() : '';
  if (nombre.length < MIN_NOMBRE || nombre.length > MAX_NOMBRE || !REGEX_NOMBRE.test(nombre)) {
    throw new AppError(MENSAJES.nombre, 400);
  }
  const correo = validarFormatoCorreo(datos.correo);
  const telefono = typeof datos.telefono === 'string' ? datos.telefono.replace(/\s+/g, '') : '';
  if (!telefono && telefonoOpcional) {
    return { nombre, correo, telefono: '' };
  }
  if (!REGEX_TELEFONO.test(telefono)) throw new AppError(MENSAJES.telefono, 400);
  return { nombre, correo, telefono };
}

// Alta administrativa: mismas reglas públicas del registro, sin aceptar una
// contraseña del cliente (el servicio genera una aleatoria).
export function validarAltaCliente(req, res, next) {
  req.body = validarDatosPersona(req.body);
  next();
}

export function validarEdicionCliente(req, res, next) {
  const body = req.body || {};
  const nombre = typeof body.nombre === 'string' ? body.nombre.trim() : '';
  if (nombre.length < MIN_NOMBRE || nombre.length > MAX_NOMBRE || !REGEX_NOMBRE.test(nombre)) {
    throw new AppError(MENSAJES.nombre, 400);
  }
  const correo = body.correo === null ? null : validarFormatoCorreo(body.correo);
  const telefono = body.telefono === null ? null : typeof body.telefono === 'string' ? body.telefono.replace(/\s+/g, '') : '';
  if (telefono !== null && !REGEX_TELEFONO.test(telefono)) throw new AppError(MENSAJES.telefono, 400);
  req.body = { nombre, correo, telefono };
  next();
}
