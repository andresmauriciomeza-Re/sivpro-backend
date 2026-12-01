import { readFile } from 'node:fs/promises';
import { jsPDF } from 'jspdf';
import AppError from '../errors/AppError.js';
import { validarFormatoCorreo } from '../validators/auth.validator.js';
import { enviarComprobanteVenta } from './mail.service.js';
import { listarVentas } from './ventas.service.js';

const LOGO = new URL('../assets/logo-la-sirena.png', import.meta.url);
const formatoImporte = new Intl.NumberFormat('es-CO', { style: 'currency', currency: 'COP' });
const importe = (valor) => formatoImporte.format(Number(valor));
const DIRECCION_LOCAL = 'Cra. 45 #104-30, Laureles, Medellín, Antioquia';
const TELEFONO_LOCAL = '320 882 0029';
const enviosEnCurso = new Set();

export async function generarPDFComprobante(venta, ancho = 80) {
  if (ancho !== 80 && ancho !== 58) throw new AppError('El papel debe ser de 80 o 58 mm.', 400);
  const margen = 4;
  const util = ancho - 2 * margen;
  const medir = new jsPDF({ unit: 'mm' });
  medir.setFontSize(9);
  const dividir = (texto) => medir.splitTextToSize(texto, util);
  const pagos = [...new Set((venta.pagos ?? []).map(pago => pago.tipo).filter(Boolean))];
  const datos = [
    `Pedido #${venta.id_venta}`,
    venta.fecha ? `Fecha: ${venta.fecha.slice(0, 10)}   Hora: ${venta.fecha.slice(11, 16)}` : '',
    venta.cliente_nombre ? `Cliente: ${venta.cliente_nombre}` : '',
    venta.id_usuario ? `Documento: ${[venta.tipo_documento, venta.id_usuario].filter(Boolean).join(' ')}` : '',
    venta.empleado_nombre ? `Atendió: ${venta.empleado_nombre}` : '',
    pagos.length ? `Pago: ${pagos.join(', ')}` : '',
  ].filter(Boolean).flatMap(dividir);
  const productos = (venta.detalles ?? []).map((producto) => ({
    nombre: dividir(producto.nombre + (producto.tamano ? ` (${producto.tamano})` : '')),
    cantidadYPrecio: dividir(`${producto.cantidad} × ${importe(producto.precio_unitario)}`),
    total: dividir(`Importe: ${importe(producto.sub_total ?? Number(producto.precio_unitario) * Number(producto.cantidad))}`),
  }));
  const importesRegistrados = (venta.detalles ?? []).map(producto => producto.sub_total);
  const previoTotal = importesRegistrados.length > 0 && importesRegistrados.every(valor => valor != null)
    ? dividir(`Subtotal de productos: ${importe(importesRegistrados.reduce((total, valor) => total + Number(valor), 0))}`)
    : [];
  const depositos = (venta.pagos ?? []).filter(pago => pago.estado === 'Verificado' && Number(pago.depositado) > 0);
  const recibido = depositos.length ? depositos.reduce((total, pago) => total + Number(pago.depositado), 0) : null;
  const resumen = recibido !== null && recibido !== Number(venta.monto)
    ? [...previoTotal, ...dividir(`Valor recibido: ${importe(recibido)}`)]
    : previoTotal;
  const contacto = dividir(DIRECCION_LOCAL);
  const logo = await readFile(LOGO);
  const alturaNecesaria = 77 + (datos.length + contacto.length + resumen.length) * 4
    + productos.reduce((altura, producto) => altura + 2 + 4 * (producto.nombre.length + producto.cantidadYPrecio.length + producto.total.length), 0);
  const altura = Math.max(82, Math.min(alturaNecesaria, 500));
  const pdf = new jsPDF({ unit: 'mm', format: [ancho, altura] });
  pdf.setProperties({ title: `Comprobante de venta ${venta.id_venta}`, author: 'Pizzería La Sirena' });
  const imagen = pdf.getImageProperties(logo);
  const escala = Math.min(40 / imagen.width, 19 / imagen.height);
  const altoLogo = imagen.height * escala;
  const anchoLogo = imagen.width * escala;
  pdf.addImage(logo, 'PNG', (ancho - anchoLogo) / 2, margen, anchoLogo, altoLogo);
  let y = margen + altoLogo + 4;

  const texto = (lineas, { centro = false, negrita = false, tamano = 9 } = {}) => {
    for (const linea of lineas) {
      if (y > altura - 7) {
        pdf.addPage([ancho, altura]);
        y = 8;
      }
      pdf.setFont('helvetica', negrita ? 'bold' : 'normal').setFontSize(tamano);
      pdf.text(linea, centro ? ancho / 2 : margen, y, { align: centro ? 'center' : 'left' });
      y += 4;
    }
  };
  const separar = () => {
    pdf.setDrawColor(110);
    pdf.line(margen, y - 1.5, ancho - margen, y - 1.5);
    y += 2;
  };

  texto(['Pizzería La Sirena'], { centro: true, negrita: true, tamano: 11 });
  texto(['Comprobante de venta', ...contacto, TELEFONO_LOCAL], { centro: true });
  separar();
  texto(datos);
  separar();
  texto(['Productos'], { negrita: true });
  for (const producto of productos) {
    if (y + (producto.nombre.length + producto.cantidadYPrecio.length + producto.total.length) * 4 > altura - 7 && y > 8) {
      pdf.addPage([ancho, altura]);
      y = 8;
    }
    texto(producto.nombre, { negrita: true });
    texto([...producto.cantidadYPrecio, ...producto.total]);
    y += 2;
  }
  if (!productos.length) texto(['Sin productos registrados']);
  separar();
  texto(resumen);
  texto(dividir(`Total pagado: ${importe(venta.monto)}`), { negrita: true });
  texto(['¡Gracias por su compra!', 'S.I.V.PRO'], { centro: true });
  return Buffer.from(pdf.output('arraybuffer'));
}

async function obtenerVentaFacturable(idVenta) {
  const [venta] = await listarVentas({ idVenta });
  if (!venta) throw new AppError('Venta no encontrada.', 404);
  if (!['Por entregar', 'Completado'].includes(venta.estado)) {
    throw new AppError('El comprobante está disponible para ventas con pago confirmado.', 409);
  }
  return venta;
}

export async function obtenerComprobanteVenta(idVenta, ancho) {
  return generarPDFComprobante(await obtenerVentaFacturable(idVenta), ancho);
}

export async function enviarComprobantePorCorreo(idVenta, correo, ancho) {
  const correoSolicitado = correo === undefined ? undefined : validarFormatoCorreo(correo);
  if (enviosEnCurso.has(idVenta)) throw new AppError('El comprobante de este pedido ya se está enviando.', 409);
  enviosEnCurso.add(idVenta);
  try {
    const venta = await obtenerVentaFacturable(idVenta);
    const destinatario = correoSolicitado ?? validarFormatoCorreo(venta.correo);
    const pdf = await generarPDFComprobante(venta, ancho);
    await enviarComprobanteVenta({ idVenta, destinatario, nombre: venta.cliente_nombre, pdf });
    return { aceptado: true };
  } finally {
    enviosEnCurso.delete(idVenta);
  }
}
