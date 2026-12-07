import AppError from '../errors/AppError.js';
import { enviarComprobantePorCorreo, obtenerComprobanteVenta } from '../services/comprobanteVenta.service.js';
import {
  anularVenta,
  cancelarVentaCliente,
  confirmarPagoVenta,
  crearVentaCliente,
  crearVentaPanel,
  listarVentas,
  marcarVentaLista,
  adelantarVenta,
  marcarDevolucion,
  obtenerVentaCliente,
  obtenerResumenPagos,
  resolverDevolucion,
  subirComprobanteCliente,
  verificarVenta,
} from '../services/ventas.service.js';
import {
  validarAnulacion,
  validarClientePanel,
  validarComprobante,
  validarClaveIdempotencia,
  validarConfirmacionPago,
  validarCrearVenta,
  validarVerificacion,
} from '../validators/ventas.validator.js';
import responderConFaltantes from '../utils/responderConFaltantes.js';

function idNumerico(valor, recurso = 'venta') {
  const id = Number(valor);
  if (!Number.isSafeInteger(id) || id <= 0) throw new AppError(`El id de ${recurso} no es válido.`, 400);
  return id;
}

export async function crearVentaClienteController(req, res, next) {
  try {
    const entrada = validarCrearVenta(req.body);
    const clave = validarClaveIdempotencia(req.get('Idempotency-Key'));
    const { repetida, ...venta } = await crearVentaCliente(req.usuario.id, entrada, clave);
    if (repetida) {
      res.locals.omitirEvento = true;
      res.set('Idempotency-Replayed', 'true');
      if (res.get('Access-Control-Allow-Origin')) res.append('Access-Control-Expose-Headers', 'Idempotency-Replayed');
    } else {
      res.locals.ventasParaEventos = [venta.id_venta];
    }
    res.status(201).json(venta);
  } catch (error) { next(error); }
}

export async function crearVentaPanelController(req, res, next) {
  try {
    const cliente = validarClientePanel(req.body);
    const entrada = validarCrearVenta(req.body, { panel: true });
    const venta = await crearVentaPanel(cliente, entrada, req.usuario.id);
    res.locals.ventasParaEventos = [venta.id_venta];
    res.status(201).json(venta);
  } catch (error) { next(error); }
}

export async function listarMisVentasController(req, res, next) {
  try {
    const avanzar = req.app.locals.lecturasOperativasSinAvance !== true;
    res.json(await listarVentas({ idUsuario: req.usuario.id }, { avanzar }));
  } catch (error) { next(error); }
}

export async function listarVentasController(req, res, next) {
  try {
    const avanzar = req.app.locals.lecturasOperativasSinAvance !== true;
    res.json(await listarVentas({}, { avanzar }));
  } catch (error) { next(error); }
}

export async function obtenerVentaController(req, res, next) {
  try {
    const avanzar = req.app.locals.lecturasOperativasSinAvance !== true;
    const ventas = await listarVentas({
      idVenta: idNumerico(req.params.id),
      incluirComprobantes: true,
    }, { avanzar });
    if (!ventas[0]) throw new AppError('Venta no encontrada.', 404);
    res.json(ventas[0]);
  } catch (error) { next(error); }
}

export async function obtenerMiVentaController(req, res, next) {
  try {
    const avanzar = req.app.locals.lecturasOperativasSinAvance !== true;
    res.json(await obtenerVentaCliente(req.usuario.id, idNumerico(req.params.id), { avanzar }));
  } catch (error) { next(error); }
}

export async function descargarComprobanteVentaController(req, res, next) {
  try {
    const id = idNumerico(req.params.id);
    const pdf = await obtenerComprobanteVenta(id, Number(req.query.ancho ?? 80));
    res.set('Cache-Control', 'private, no-store');
    res.set('Content-Disposition', `inline; filename="Comprobante-${id}.pdf"`);
    res.type('application/pdf').send(pdf);
  } catch (error) { next(error); }
}

export async function enviarComprobanteVentaController(req, res, next) {
  try {
    const correo = typeof req.body?.correo === 'string' ? req.body.correo.trim() : req.body?.correo;
    res.json(await enviarComprobantePorCorreo(idNumerico(req.params.id), correo, Number(req.body?.ancho ?? 80)));
  } catch (error) { next(error); }
}

export async function obtenerPagosVentaController(req, res, next) {
  try {
    res.json(await obtenerResumenPagos(idNumerico(req.params.id)));
  } catch (error) { next(error); }
}

export async function obtenerMisPagosVentaController(req, res, next) {
  try {
    res.json(await obtenerResumenPagos(idNumerico(req.params.id), String(req.usuario.id)));
  } catch (error) { next(error); }
}

export async function confirmarPagoVentaController(req, res, next) {
  try {
    res.json(await confirmarPagoVenta(
      idNumerico(req.params.id),
      idNumerico(req.params.idPago, 'pago'),
      validarConfirmacionPago(req.body)
    ));
  } catch (error) { next(error); }
}

export async function verificarVentaController(req, res, next) {
  try {
    const resultado = await verificarVenta(idNumerico(req.params.id), validarVerificacion(req.body));
    res.json(resultado);
  } catch (error) {
    // Al aceptar puede rechazarse con 409 + faltantes de stock de pre-hechas.
    responderConFaltantes(error, res, next);
  }
}

export async function marcarVentaListaController(req, res, next) {
  try {
    res.json(await marcarVentaLista(idNumerico(req.params.id)));
  } catch (error) { next(error); }
}

export async function adelantarVentaController(req, res, next) {
  try {
    res.json(await adelantarVenta(idNumerico(req.params.id)));
  } catch (error) { next(error); }
}

export async function anularVentaController(req, res, next) {
  try {
    const resultado = await anularVenta(idNumerico(req.params.id), validarAnulacion(req.body), req.usuario.id);
    res.json(resultado);
  } catch (error) { next(error); }
}

/** Cancelación del propio cliente (sólo verificarToken, sin permiso de panel):
    la venta debe pertenecerle y estar dentro de los primeros 10 minutos. */
export async function cancelarVentaClienteController(req, res, next) {
  try {
    const resultado = await cancelarVentaCliente(idNumerico(req.params.id), req.usuario.id);
    res.json(resultado);
  } catch (error) { next(error); }
}

/** Marca una venta como devolución (Completado → Devolucion) y abre la fila
    pendiente en tb_devolucion. El detalle y la venta de canje se registran al
    confirmar, en el resolver. */
export async function marcarDevolucionController(req, res, next) {
  try {
    const resultado = await marcarDevolucion(idNumerico(req.params.id));
    res.json(resultado);
  } catch (error) { next(error); }
}

/** Resuelve la devolución: registra lo devuelto por línea y, si hay canje,
    crea la nueva venta del cliente + su orden de producción. El cuerpo se
    valida dentro del servicio (necesita la estructura ya parseada). */
export async function resolverDevolucionController(req, res, next) {
  try {
    const resultado = await resolverDevolucion(idNumerico(req.params.id), req.body);
    res.locals.ventasParaEventos = [resultado.id_venta, resultado.id_venta_reemplazo].filter(id => id != null);
    res.json(resultado);
  } catch (error) { next(error); }
}

export async function subirComprobanteController(req, res, next) {
  try {
    const resultado = await subirComprobanteCliente(
      req.usuario.id,
      idNumerico(req.params.id),
      validarComprobante(req.body)
    );
    res.status(201).json(resultado);
  } catch (error) { next(error); }
}
