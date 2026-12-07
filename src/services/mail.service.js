import { readFile } from 'node:fs/promises';
import nodemailer from 'nodemailer';
import QRCode from 'qrcode';
import AppError from '../errors/AppError.js';
import {
  buildIngresoEquipoEmail,
  buildInvitacionEmpleadoEmail,
  buildPasswordChangedEmail,
  buildResetEmail,
  buildVerificacionCorreoEmail,
  buildWelcomeEmail,
  buildMontoFaltanteEmail,
  buildEstadoPedidoEmail,
} from '../utils/emailTemplates.js';

let transporte = null;

const RESEND_TIMEOUT_MS = 10000;
const ID_MENSAJE_RESEND = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const CODIGOS_SMTP = new Set([
  'EAUTH', 'ECONFIG', 'ECONNECTION', 'EDNS', 'EENVELOPE', 'EFILEACCESS',
  'EMESSAGE', 'ENOENT', 'ENOTFOUND', 'EREQUIRETLS', 'ESOCKET', 'ESTREAM',
  'ETIMEDOUT', 'ETLS',
]);
const FASES_TIMEOUT_SMTP = new Set([
  'CONNECT_TIMEOUT', 'GREETING_TIMEOUT', 'SOCKET_TIMEOUT', 'UPGRADE_TIMEOUT',
]);

class ErrorResend extends Error {
  constructor(codigo, estadoHttp) {
    super(codigo);
    this.codigo = codigo;
    this.estadoHttp = estadoHttp;
  }
}

function proveedorConfigurado(tipo) {
  const proveedor = (process.env.MAIL_PROVIDER || 'smtp').trim().toLowerCase();
  const faltantes = [];
  if (proveedor === 'smtp') {
    if (!process.env.MAIL_USER) faltantes.push('MAIL_USER');
    if (!process.env.MAIL_PASS && !process.env.MAIL_APP_PASSWORD) {
      faltantes.push('MAIL_PASS o MAIL_APP_PASSWORD');
    }
  } else if (proveedor === 'resend') {
    if (!process.env.RESEND_API_KEY?.trim()) faltantes.push('RESEND_API_KEY');
    if (!process.env.RESEND_FROM?.trim()) faltantes.push('RESEND_FROM');
  } else {
    console.error('Correo omitido', { tipo, codigo: 'MAIL_PROVIDER_INVALIDO' });
    return null;
  }

  if (faltantes.length > 0) {
    console.error('Correo omitido', { proveedor, tipo, codigo: 'CONFIGURACION_INCOMPLETA', faltantes });
    return null;
  }
  return proveedor;
}

function codigoSmtpSeguro(error) {
  return CODIGOS_SMTP.has(error?.code) ? error.code : 'DESCONOCIDO';
}

function registrarFalloCorreo(proveedor, tipo, error, etapa = 'envio') {
  const fallo = error instanceof ErrorResend
    ? { codigo: error.codigo, estadoHttp: error.estadoHttp }
    : { codigo: codigoSmtpSeguro(error) };
  console.error('Fallo de correo', { proveedor, tipo, etapa, ...fallo });
}

/** Bases del QR de pago por medio: DEBEN coincidir con PAYMENT_INFO de
    shared/components/PasoPagoTransferencia.tsx (frontend). Al cambiar una,
    cambiar la otra: el QR del correo y el del checkout codifican lo mismo. */
const QR_BASES_PAGO = {
  Nequi: 'nequi://pay/3105551234?name=La%20Sirena%20Pizza',
  Bancolombia: 'https://banco.example.com/pagar?cuenta=690123456789&titular=La%20Sirena%20Pizza%20SAS',
};

/** Payload que codifica el QR: base del medio + valor=<monto>. Si la base ya
    trae "?" se concatena con "&"; si no, con "?" (igual que el frontend). */
function payloadQrPago(tipo, monto) {
  const base = QR_BASES_PAGO[tipo] ?? QR_BASES_PAGO.Nequi;
  return `${base}${base.includes('?') ? '&' : '?'}valor=${monto}`;
}

function obtenerTransporte() {
  if (!transporte) {
    // SMTP configurable por entorno; por defecto Gmail (465/secure).
    const seguro = String(process.env.MAIL_SECURE ?? 'true').toLowerCase() !== 'false';
    transporte = nodemailer.createTransport({
      host: process.env.MAIL_HOST || 'smtp.gmail.com',
      port: Number(process.env.MAIL_PORT) || 465,
      secure: seguro,
      auth: {
        user: process.env.MAIL_USER,
        // MAIL_PASS es el nombre canónico; MAIL_APP_PASSWORD se acepta como
        // alias para no romper el .env existente.
        pass: process.env.MAIL_PASS || process.env.MAIL_APP_PASSWORD,
      },
      connectionTimeout: 10000,
      greetingTimeout: 10000,
      socketTimeout: 10000,
    });
  }
  return transporte;
}

function codigoErrorResend(estado, datos) {
  const mensaje = typeof datos?.message === 'string' ? datos.message : '';
  if (estado === 401 || datos?.name === 'invalid_api_key' || /api key is invalid/i.test(mensaje)) {
    return 'RESEND_CLAVE_INVALIDA';
  }
  if (estado === 403) {
    if (/only send testing emails/i.test(mensaje)) return 'RESEND_REMITENTE_DE_PRUEBA';
    if (/domain is not verified/i.test(mensaje)) return 'RESEND_DOMINIO_NO_VERIFICADO';
    return 'RESEND_ACCESO_DENEGADO';
  }
  if (estado === 400 || estado === 422) return 'RESEND_SOLICITUD_INVALIDA';
  if (estado === 429) return 'RESEND_LIMITE';
  if (estado >= 500) return 'RESEND_ERROR_SERVIDOR';
  return 'RESEND_HTTP_INESPERADO';
}

async function enviarPorResend({ to, subject, html, text, attachments }) {
  const destinatario = typeof to === 'string' ? to : to?.address;
  if (!destinatario) throw new ErrorResend('RESEND_DESTINATARIO_AUSENTE');

  const adjuntos = attachments && await Promise.all(attachments.map(async archivo => ({
    filename: archivo.filename,
    content: (archivo.content ?? await readFile(archivo.path)).toString('base64'),
    content_id: archivo.cid,
    content_type: archivo.contentType,
  })));

  const cuerpo = JSON.stringify({
    from: process.env.RESEND_FROM.trim(),
    to: [destinatario],
    reply_to: process.env.MAIL_REPLY_TO || process.env.MAIL_USER,
    subject,
    html,
    text,
    attachments: adjuntos,
  });

  const signal = AbortSignal.timeout(RESEND_TIMEOUT_MS);
  let respuesta;
  let datos;
  try {
    respuesta = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: 'Bearer ' + process.env.RESEND_API_KEY.trim(),
        'Content-Type': 'application/json',
      },
      body: cuerpo,
      redirect: 'error',
      signal,
    });
    datos = await respuesta.json().catch(error => {
      if (signal.aborted || (respuesta.ok && !(error instanceof SyntaxError))) throw error;
      return null;
    });
  } catch (error) {
    const timeout = signal.aborted || error?.name === 'TimeoutError';
    throw new ErrorResend(timeout ? 'RESEND_TIMEOUT' : 'RESEND_RED');
  }

  if (!respuesta.ok) {
    throw new ErrorResend(codigoErrorResend(respuesta.status, datos), respuesta.status);
  }
  if (typeof datos?.id !== 'string' || !ID_MENSAJE_RESEND.test(datos.id)) {
    throw new ErrorResend('RESEND_RESPUESTA_INVALIDA', respuesta.status);
  }

  // El ID acredita la aceptación de la solicitud para su único destinatario.
  return { accepted: [destinatario], messageId: datos.id };
}

async function enviarMensaje(proveedor, tipo, mensaje) {
  console.info('Correo iniciado', { proveedor, tipo });
  const respuesta = proveedor === 'resend'
    ? await enviarPorResend(mensaje)
    : await obtenerTransporte().sendMail({
      from: `"Pizzería La Sirena" <${process.env.MAIL_USER}>`,
      replyTo: process.env.MAIL_REPLY_TO || process.env.MAIL_USER,
      ...mensaje,
    });

  if (respuesta?.accepted?.length) {
    const detalle = proveedor === 'resend' ? { idMensaje: respuesta.messageId } : {};
    console.info('Correo aceptado por el proveedor', { proveedor, tipo, ...detalle });
  } else {
    console.info('Correo sin confirmación de aceptación', { proveedor, tipo });
  }
  return respuesta;
}

export async function enviarCodigoCambioCorreo(correo, codigo, minutos) {
  const tipo = 'cambio_correo';
  const proveedor = proveedorConfigurado(tipo);
  if (!proveedor) return false;
  try {
    const respuesta = await enviarMensaje(proveedor, tipo, {
      to: correo,
      subject: 'Confirma tu nuevo correo en S.I.V.PRO',
      text: `Tu código para confirmar el cambio de correo es ${codigo}. Vence en ${minutos} minutos.`,
    });
    return Boolean(respuesta?.accepted?.length);
  } catch (error) {
    registrarFalloCorreo(proveedor, tipo, error);
    return false;
  }
}

export async function enviarCodigoRecuperacion(correo, nombre, codigo) {
  const tipo = 'recuperacion';
  const proveedor = proveedorConfigurado(tipo);
  if (!proveedor) return;

  const primerNombre = String(nombre || '').trim().split(/\s+/)[0] || 'usuario';

  try {
    const mail = buildResetEmail({ nombre: primerNombre, codigo, minutos: 15 });
    await enviarMensaje(proveedor, tipo, { ...mail, to: correo });
  } catch (error) {
    registrarFalloCorreo(proveedor, tipo, error);
  }
}

/**
 * Correo de bienvenida al crear cuenta. Fire-and-forget: captura su propio
 * error y NUNCA lanza, para que el registro no se vea afectado. El resultado
 * queda registrado en el servidor.
 */
export async function enviarCorreoBienvenida(datos) {
  const correo = datos?.correo;
  const tipo = 'bienvenida';
  const proveedor = proveedorConfigurado(tipo);
  if (!proveedor) return;

  try {
    const mail = buildWelcomeEmail(datos);
    await enviarMensaje(proveedor, tipo, { ...mail, to: correo });
  } catch (error) {
    registrarFalloCorreo(proveedor, tipo, error);
  }
}

/**
 * Aviso corto de "tu contraseña fue cambiada". Fire-and-forget: captura su
 * propio error y NUNCA lanza, para que el restablecimiento no se vea
 * afectado si el SMTP falla. Éxito y fallo se registran en consola.
 */
export async function enviarAvisoCambioContrasena(datos) {
  const correo = typeof datos?.correo === 'string' ? datos.correo.trim() : '';
  if (!correo) {
    console.error('Aviso de cambio de contraseña omitido: sin correo de destino');
    return;
  }
  const tipo = 'cambio_contrasena';
  const proveedor = proveedorConfigurado(tipo);
  if (!proveedor) return;

  try {
    const mail = buildPasswordChangedEmail(datos);
    await enviarMensaje(proveedor, tipo, { ...mail, to: correo });
  } catch (error) {
    registrarFalloCorreo(proveedor, tipo, error);
  }
}

/**
 * Invitación de empleado (alta de cuenta: el empleado crea su contraseña con el
 * enlace ?activar=<token>). A diferencia del resto de correos, SÍ informa si el
 * envío funcionó: el alta se completa igual y el panel necesita saber si debe
 * mostrar "Empleado creado, pero no se pudo enviar el correo". Nunca lanza.
 * Devuelve true si el correo salió, false en cualquier otro caso.
 */
export async function enviarInvitacionEmpleado(datos) {
  const correo = String(datos?.correo ?? '').trim();
  if (!correo) {
    console.error('Invitación de empleado omitida: sin correo de destino');
    return false;
  }
  const tipo = 'invitacion_empleado';
  const proveedor = proveedorConfigurado(tipo);
  if (!proveedor) return false;

  try {
    const mail = buildInvitacionEmpleadoEmail(datos);
    await enviarMensaje(proveedor, tipo, { ...mail, to: correo });
    return true;
  } catch (error) {
    registrarFalloCorreo(proveedor, tipo, error);
    return false;
  }
}

/**
 * "Confirma tu correo" del registro público (enlace ?verificar=<token>). Mismo
 * contrato que enviarInvitacionEmpleado: la cuenta ya quedó creada, así que
 * nunca lanza; devuelve true si el correo salió y false en cualquier otro caso
 * (el cliente puede pedir "Reenviar correo de confirmación" desde el login).
 */
export async function enviarCorreoVerificacion(datos) {
  const correo = String(datos?.correo ?? '').trim();
  if (!correo) {
    console.error('Correo de verificación omitido: sin correo de destino');
    return false;
  }
  const tipo = 'verificacion';
  const proveedor = proveedorConfigurado(tipo);
  if (!proveedor) return false;

  try {
    const mail = buildVerificacionCorreoEmail(datos);
    await enviarMensaje(proveedor, tipo, { ...mail, to: correo });
    return true;
  } catch (error) {
    registrarFalloCorreo(proveedor, tipo, error);
    return false;
  }
}

/**
 * Aviso "ya eres parte del equipo" para quien ya tenía cuenta con contraseña
 * (cliente registrado que acaba de ser contratado). Mismo contrato que
 * enviarInvitacionEmpleado: devuelve true/false y nunca lanza.
 */
export async function enviarAvisoIngresoEquipo(datos) {
  const correo = String(datos?.correo ?? '').trim();
  if (!correo) {
    console.error('Aviso de ingreso al equipo omitido: sin correo de destino');
    return false;
  }
  const tipo = 'ingreso_equipo';
  const proveedor = proveedorConfigurado(tipo);
  if (!proveedor) return false;

  try {
    const mail = buildIngresoEquipoEmail(datos);
    await enviarMensaje(proveedor, tipo, { ...mail, to: correo });
    return true;
  } catch (error) {
    registrarFalloCorreo(proveedor, tipo, error);
    return false;
  }
}

export async function enviarAvisoMontoFaltante(datos) {
  const correo = typeof datos?.correo === 'string' ? datos.correo.trim() : '';
  if (!correo) {
    console.error('Aviso de monto faltante omitido: sin correo de destino');
    return;
  }
  const tipo = 'saldo_pendiente';
  const proveedor = proveedorConfigurado(tipo);
  if (!proveedor) return;
  try {
    // QR con los MISMOS datos que codifica el checkout (base del medio de pago
    // + valor=<faltante>). Si la generación falla, el correo sale igual sin QR.
    let qrBuffer = null;
    try {
      qrBuffer = await QRCode.toBuffer(payloadQrPago(datos?.tipo, Number(datos?.faltante) || 0), {
        type: 'png',
        margin: 1,
        width: 260,
        color: { dark: '#141414', light: '#ffffff' },
      });
    } catch (error) {
      registrarFalloCorreo(proveedor, tipo, error, 'generacion_qr');
    }
    const mail = buildMontoFaltanteEmail({ ...datos, qrBuffer });
    await enviarMensaje(proveedor, tipo, { ...mail, to: correo });
  } catch (error) {
    registrarFalloCorreo(proveedor, tipo, error);
  }
}

export async function enviarEstadoPedido(datos) {
  const correo = typeof datos?.correo === 'string' ? datos.correo.trim() : '';
  if (!correo) return;
  const tipo = 'estado_pedido';
  const proveedor = proveedorConfigurado(tipo);
  if (!proveedor) return;
  try {
    const mail = buildEstadoPedidoEmail(datos);
    await enviarMensaje(proveedor, tipo, { ...mail, to: correo });
  } catch (error) {
    registrarFalloCorreo(proveedor, tipo, error);
  }
}

export async function enviarComprobanteVenta({ idVenta, destinatario, nombre, pdf }) {
  const tipo = 'comprobante_venta';
  const proveedor = proveedorConfigurado(tipo);
  if (!proveedor) throw new AppError('El servicio de correo del servidor aún no está configurado.', 503);
  let respuesta;
  try {
    respuesta = await enviarMensaje(proveedor, tipo, {
      from: process.env.MAIL_FROM || `"Pizzería La Sirena" <${process.env.MAIL_USER}>`,
      to: { address: destinatario, name: '' },
      subject: `Comprobante de compra #${idVenta} — Pizzería La Sirena`,
      text: `Hola${nombre ? `, ${nombre}` : ''}:\n\nGracias por comprar en la Pizzería La Sirena. Adjuntamos el comprobante de tu compra.\n\nEsperamos atenderte nuevamente.\nPizzería La Sirena`,
      attachments: [{ filename: `Comprobante-${idVenta}.pdf`, content: pdf, contentType: 'application/pdf' }],
    });
  } catch (error) {
    registrarFalloCorreo(proveedor, tipo, error);
    throw new AppError('El servicio de correo no aceptó el envío. Verifica el destinatario e intenta de nuevo.', 502);
  }
  if (!respuesta?.accepted?.some(direccion => direccion.toLowerCase() === destinatario.toLowerCase())) {
    throw new AppError('El proveedor de correo no aceptó el destinatario.', 502);
  }
}

/** Informa la configuración elegida e intenta verificar SMTP cuando corresponde. */
export async function verificarCorreo() {
  const proveedor = proveedorConfigurado('inicio');
  if (!proveedor) return;

  if (proveedor === 'resend') {
    console.info('Configuración de Resend presente; envío aún sin verificar', { proveedor });
    return;
  }

  try {
    await obtenerTransporte().verify();
    console.log('Correo SMTP listo');
  } catch (error) {
    const comando = /^(?:CONN|EHLO|HELO|STARTTLS|AUTH(?: LOGIN| PLAIN| XOAUTH2| CRAM-MD5)?|MAIL FROM|RCPT TO|DATA|QUIT)$/;
    const command = comando.test(error?.command || '') ? error.command : undefined;
    const timeoutType = FASES_TIMEOUT_SMTP.has(error?.timeoutType) ? error.timeoutType : undefined;
    console.error('El correo SMTP no quedó listo:', codigoSmtpSeguro(error), { command, timeoutType });
  }
}
