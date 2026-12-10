import AppError from '../errors/AppError.js';

function validarDispositivoFcm(req, _res, next) {
  const token = req.body?.token;
  const plataforma = req.body?.plataforma;
  if (typeof token !== 'string' || token.trim().length === 0 || token.length > 4096) {
    return next(new AppError('El token FCM no es válido.', 400, 'TOKEN_FCM_INVALIDO'));
  }
  if (plataforma !== 'android') {
    return next(new AppError('La plataforma del dispositivo no es válida.', 400, 'PLATAFORMA_INVALIDA'));
  }
  req.body = { token: token.trim(), plataforma };
  return next();
}

export function validarRegistroDispositivoFcm(req, res, next) {
  return validarDispositivoFcm(req, res, next);
}

export function validarDesvinculacionDispositivoFcm(req, res, next) {
  return validarDispositivoFcm(req, res, next);
}
