import { applicationDefault, initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getMessaging } from 'firebase-admin/messaging';
import AppError from '../errors/AppError.js';

const PROYECTO = 'sivpro-77efe';
const EMISOR = `https://securetoken.google.com/${PROYECTO}`;
const MAX_ANTIGUEDAD_AUTENTICACION = 5 * 60;

let firebaseApp;
let auth;

export function googleSignInHabilitado() {
  return process.env.GOOGLE_SIGN_IN_ENABLED === 'true';
}

export function obtenerAppFirebase() {
  if (process.env.FIREBASE_PROJECT_ID !== PROYECTO || process.env.FIREBASE_AUTH_EMULATOR_HOST) {
    throw new AppError('Google Sign-In no está disponible.', 503, 'FIREBASE_NO_DISPONIBLE');
  }

  // ADC resuelve la ruta explícita o la ubicación predeterminada del entorno.
  firebaseApp ??= initializeApp({
    credential: applicationDefault(),
    projectId: PROYECTO,
  }, 'sivpro-google');

  return firebaseApp;
}

export function obtenerAuthFirebase() {
  auth ??= getAuth(obtenerAppFirebase());

  return auth;
}

export function obtenerMessagingFirebase() {
  return getMessaging(obtenerAppFirebase());
}

function errorTokenFirebase(error) {
  // Firebase Admin 14.5.1 también usa argument-error si falla la descarga de certificados.
  if (error?.code === 'auth/argument-error' &&
      /^(Error fetching public keys|Error while making request:)/.test(error.message ?? '')) {
    return new AppError('Google Sign-In no está disponible.', 503, 'FIREBASE_NO_DISPONIBLE');
  }
  switch (error?.code) {
    case 'auth/id-token-expired':
      return new AppError('La credencial de Google expiró.', 401, 'GOOGLE_TOKEN_EXPIRADO');
    case 'auth/id-token-revoked':
    case 'auth/user-disabled':
    case 'auth/user-not-found':
      return new AppError('La credencial de Google ya no es válida.', 401, 'GOOGLE_TOKEN_REVOCADO');
    case 'auth/argument-error':
    case 'auth/invalid-argument':
    case 'auth/invalid-id-token':
    case 'auth/tenant-id-mismatch':
      return new AppError('La credencial de Google no es válida.', 401, 'GOOGLE_TOKEN_INVALIDO');
    default:
      return new AppError('Google Sign-In no está disponible.', 503, 'FIREBASE_NO_DISPONIBLE');
  }
}

export async function verificarIdentidadGoogle(idToken, { reciente = false } = {}) {
  let datos;
  try {
    datos = await obtenerAuthFirebase().verifyIdToken(idToken, true);
  } catch (error) {
    throw errorTokenFirebase(error);
  }

  const { uid, sub, aud, iss, email, email_verified, firebase, auth_time } = datos;
  if (aud !== PROYECTO || iss !== EMISOR || sub !== uid ||
      typeof uid !== 'string' || !uid || uid.length > 128) {
    throw errorTokenFirebase({ code: 'auth/invalid-id-token' });
  }

  const identidadGoogle = firebase?.identities?.['google.com'];
  const googleSubject = Array.isArray(identidadGoogle) && identidadGoogle.length === 1
    ? identidadGoogle[0]
    : null;
  if (
    firebase?.tenant !== undefined ||
    firebase?.sign_in_provider !== 'google.com' ||
    email_verified !== true ||
    typeof email !== 'string' ||
    !email.trim() ||
    typeof googleSubject !== 'string' ||
    !googleSubject ||
    googleSubject.length > 255
  ) {
    throw new AppError('El acceso con Google no está habilitado para esta identidad.', 403, 'ACCESO_GOOGLE_NO_HABILITADO');
  }

  const ahora = Math.floor(Date.now() / 1000);
  if (reciente && (
    !Number.isInteger(auth_time) || auth_time <= 0 || auth_time > ahora ||
    ahora - auth_time > MAX_ANTIGUEDAD_AUTENTICACION
  )) {
    throw new AppError('Vuelve a autenticarte con Google.', 403, 'GOOGLE_AUTENTICACION_REQUERIDA');
  }

  return { firebaseUid: uid, googleSubject, correo: email.trim().toLowerCase() };
}
