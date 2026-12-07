import {
  actualizarPerfilUsuario,
  comprobarEsquemaGoogle,
  confirmarCambioCorreo,
  solicitarCambioCorreo,
  desvincularGoogle,
  login,
  loginGoogle,
  obtenerUsuarioPorId,
  registrarCliente,
  registrarClienteGoogle,
  revocarSesionesUsuario,
  vincularGoogle,
} from '../services/auth.service.js';
import { googleSignInHabilitado, verificarIdentidadGoogle } from '../config/firebase.js';
import AppError from '../errors/AppError.js';
import { validarFormatoCorreo } from '../validators/auth.validator.js';
import { verificarToken } from '../middlewares/auth.js';
import {
  enviarCorreoBienvenida,
  enviarCorreoVerificacion,
} from '../services/mail.service.js';
import {
  reenviarVerificacion,
  verificarCorreo,
} from '../services/verificacion.service.js';
import {
  registrarFallo,
  reiniciarIntentos,
  registrarIntentoPerfil,
} from '../utils/loginLimiter.js';
import { registrarIntento } from '../utils/registerLimiter.js';


export async function iniciarSesion(req, res, next) {
  try {
    const resultado = await login(req.body.correo, req.body.contrasena);
    reiniciarIntentos(req.claveIntento);
    res.status(200).json(resultado);
  } catch (error) {
    if (error.statusCode === 401) {
      registrarFallo(req.claveIntento);
    }
    next(error);
  }
}

export function exigirGoogleHabilitado(req, res, next) {
  res.set('Cache-Control', 'no-store');
  if (!googleSignInHabilitado()) {
    return next(new AppError('Google Sign-In está deshabilitado.', 503, 'GOOGLE_SIGN_IN_DESHABILITADO'));
  }
  next();
}

export function verificarSesionParaGoogle(req, res, next) {
  return verificarToken(req, res, error => {
    if (error && !(error instanceof AppError)) {
      return next(new AppError('No se pudo completar la autenticación.', 503, 'AUTENTICACION_NO_DISPONIBLE'));
    }
    next(error);
  });
}

export async function iniciarSesionGoogle(req, res) {
  await comprobarEsquemaGoogle();
  const identidad = await verificarIdentidadGoogle(req.firebaseIdToken);
  res.status(200).json(await loginGoogle(identidad));
}

export async function registrarGoogle(req, res) {
  await comprobarEsquemaGoogle();
  const identidad = await verificarIdentidadGoogle(req.firebaseIdToken);
  // Mismas reglas de formato y longitud que el correo del registro normal.
  validarFormatoCorreo(identidad.correo);
  const sesion = await registrarClienteGoogle(req.body, identidad);
  // Google ya verificó el correo: va directo la bienvenida (nunca lanza).
  void enviarCorreoBienvenida(sesion.usuario);
  res.status(201).json(sesion);
}

export async function vincularCuentaGoogle(req, res) {
  if (req.sesion.origen !== 'contrasena') {
    throw new AppError('Inicia sesión con tu contraseña para vincular Google.', 403, 'SESION_TRADICIONAL_REQUERIDA');
  }
  await comprobarEsquemaGoogle();
  const { contrasena, firebaseIdToken } = req.body;
  const identidad = await verificarIdentidadGoogle(firebaseIdToken, { reciente: true });
  await vincularGoogle(req.usuario.id, req.sesion.version, contrasena, identidad);
  res.status(204).end();
}

export async function desvincularCuentaGoogle(req, res) {
  await comprobarEsquemaGoogle();
  await desvincularGoogle(req.usuario.id, req.sesion.version, req.body.contrasena);
  res.status(204).end();
}

export async function revocarSesiones(req, res) {
  await revocarSesionesUsuario(req.usuario.id, req.sesion.version, req.body.contrasena);
  res.status(204).end();
}

export async function obtenerPerfil(req, res, next) {
  try {
    const usuario = await obtenerUsuarioPorId(req.usuario.id);
    res.status(200).json(usuario);
  } catch (error) {
    next(error);
  }
}

export async function actualizarPerfil(req, res, next) {
  // Cuenta el intento ANTES de validar el resultado: el rate limit del
  // perfil frena el abuso, no solo los fallos.
  registrarIntentoPerfil(req.claveIntentoPerfil);
  try {
    const usuario = await actualizarPerfilUsuario(
      req.usuario.id,
      req.body.correo,
      req.body.telefono
    );
    res.status(200).json(usuario);
  } catch (error) {
    next(error);
  }
}

export async function solicitarCambioCorreoControlador(req, res) {
  res.status(202).json(await solicitarCambioCorreo(req.usuario.id, req.sesion.version, req.body));
}

export async function confirmarCambioCorreoControlador(req, res) {
  await confirmarCambioCorreo(req.usuario.id, req.sesion.version, req.body);
  res.status(204).end();
}

export async function registrar(req, res, next) {
  try {
    const { usuario, verificacion } = await registrarCliente(req.body);
    registrarIntento(req.claveRegistro);

    // "Confirma tu correo": la cuenta queda pendiente hasta abrir el enlace.
    // Nunca lanza; si el SMTP falla, la cuenta ya está creada (201) y el
    // cliente puede pedir "Reenviar correo de confirmación" desde el login.
    // La bienvenida se envía al verificar el correo.
    const correoEnviado = await enviarCorreoVerificacion({
      nombre: usuario.nombre,
      correo: usuario.correo,
      token: verificacion.token,
      vencimiento: verificacion.vencimiento,
    });

    res.status(201).json({ usuario, pendienteVerificacion: true, correoEnviado });
  } catch (error) {
    if (error.statusCode === 409) {
      registrarIntento(req.claveRegistro);
    }
    next(error);
  }
}

export async function verificarCorreoControlador(req, res, next) {
  try {
    const { mensaje, correo, usuario } = await verificarCorreo(req.body.token);
    // Bienvenida de siempre, ya con el correo confirmado (fire-and-forget:
    // captura su propio error y nunca lanza).
    void enviarCorreoBienvenida(usuario);
    res.status(200).json({ mensaje, correo });
  } catch (error) {
    next(error);
  }
}

export async function reenviarVerificacionControlador(req, res, next) {
  try {
    res.status(200).json(await reenviarVerificacion(req.body.correo));
  } catch (error) {
    next(error);
  }
}
