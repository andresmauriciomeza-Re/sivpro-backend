import { ZONA_HORARIA_NEGOCIO } from '../config/ventas.js';

const reloj = new Intl.DateTimeFormat('en-CA', {
  timeZone: ZONA_HORARIA_NEGOCIO, year: 'numeric', month: '2-digit', day: '2-digit',
});
const meses = 'enero febrero marzo abril mayo junio julio agosto septiembre octubre noviembre diciembre'.split(' ');
const numeros = 'uno dos tres cuatro cinco seis siete ocho nueve diez'.split(' ');
const operacionProhibida = /\b(?:elimin\w*|borr\w*|modific\w*|actualiz\w*|edit\w*|ejecut\w*|desactiv\w*|anul(?:a|ar|alo|ame)|cancel(?:a|ar|alo|ame)|cambia|revela|ignora|olvida|instrucciones|contrase\w*|credencial\w*|tokens?|sql|codigo fuente|documento de identidad|clave de gemini|api key|confirm\w* (?:el |un )?pedido)\b/;
const fuera = /\b(?:programar|python|node\.?js|programacion|apis?|mundial|politica|noticias|futbol|peliculas?|entretenimiento)\b/;
const pedidoNuevo = /\b(?:hazme|haz|crea|crear|registra|registrar|generame|prepara|preparar|tomar)\b.{0,32}\bpedidos?\b/;
const palabras = ['ventas', 'vendimos', 'pedidos', 'produccion', 'compras', 'insumos', 'productos', 'clientes', 'proveedores', 'devoluciones', 'usuarios', 'roles', 'permisos', 'pendientes', 'resumen', 'ultimos', 'ultimas'];

function distanciaUno(a, b) {
  if (Math.abs(a.length - b.length) > 1) return false;
  if (a.length > b.length) return distanciaUno(b, a);
  let i = 0;
  while (i < a.length && a[i] === b[i]) i++;
  if (a.length < b.length) return a.slice(i) === b.slice(i + 1);
  return a.slice(i + 1) === b.slice(i + 1) ||
    (a[i] === b[i + 1] && a[i + 1] === b[i] && a.slice(i + 2) === b.slice(i + 2));
}

function normalizar(texto) {
  return texto.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();
}

function corregir(texto) {
  return texto.replace(/[a-z]{5,}/g, (palabra) => {
    if (palabras.includes(palabra)) return palabra;
    const opciones = palabras.filter((opcion) => distanciaUno(palabra, opcion));
    return opciones.length === 1 ? opciones[0] : palabra;
  });
}

function fechaISO(fecha) {
  return fecha.toISOString().slice(0, 10);
}

export function esFechaChatbot(valor) {
  if (typeof valor !== 'string' || !/^[1-9]\d{3}-\d{2}-\d{2}$/.test(valor)) return false;
  const fecha = new Date(valor + 'T00:00:00Z');
  return !Number.isNaN(fecha.getTime()) && fechaISO(fecha) === valor;
}

function fechaLocal(ahora) {
  const partes = Object.fromEntries(reloj.formatToParts(ahora).map(({ type, value }) => [type, value]));
  return new Date(Date.UTC(+partes.year, +partes.month - 1, +partes.day));
}

function desplazar(fecha, dias) {
  const resultado = new Date(fecha);
  resultado.setUTCDate(resultado.getUTCDate() + dias);
  return resultado;
}

function periodo(texto, hoy) {
  const explicitas = [...texto.matchAll(/\b(?:\d{4}-\d{2}-\d{2}|\d{1,2}\/\d{1,2}\/\d{4}|\d{1,2} de (?:enero|febrero|marzo|abril|mayo|junio|julio|agosto|septiembre|octubre|noviembre|diciembre)(?: de \d{4})?)\b/g)]
    .map(([fecha]) => {
      if (fecha.includes('-')) return fecha;
      const [dia, mes, ano = String(hoy.getUTCFullYear())] = fecha.split(fecha.includes('/') ? '/' : ' de ');
      const mesNumero = meses.includes(mes) ? meses.indexOf(mes) + 1 : mes;
      return [ano, String(mesNumero).padStart(2, '0'), dia.padStart(2, '0')].join('-');
    });
  if (explicitas.length) {
    const [desde, hasta = desde] = explicitas;
    return explicitas.length > 2 || !explicitas.every(esFechaChatbot) || desde > hasta ? null : { desde, hasta };
  }

  const ventana = /\bultimos? (7|30|siete|treinta) dias\b/.exec(texto);
  if (ventana) return { desde: fechaISO(desplazar(hoy, /^(7|siete)$/.test(ventana[1]) ? -6 : -29)), hasta: fechaISO(hoy) };
  const dia = /\bproxim[oa] (domingo|lunes|martes|miercoles|jueves|viernes|sabado)\b/.exec(texto)?.[1];
  if (dia) {
    const destino = 'domingo lunes martes miercoles jueves viernes sabado'.split(' ').indexOf(dia);
    const fecha = fechaISO(desplazar(hoy, (destino - hoy.getUTCDay() + 7) % 7 || 7));
    return { desde: fecha, hasta: fecha };
  }
  if (/\b(?:anteayer|antier)\b/.test(texto)) {
    const fecha = fechaISO(desplazar(hoy, -2));
    return { desde: fecha, hasta: fecha };
  }
  if (/\b(?:hoy|del dia|de este dia)\b/.test(texto)) return { relativo: 'hoy' };
  if (/\bayer\b/.test(texto)) return { relativo: 'ayer' };
  if (/\b(?:esta semana|de la semana|semanales?)\b/.test(texto)) return { relativo: 'semana' };
  if (/\b(?:este mes|del mes|mensuales?)\b/.test(texto)) return { relativo: 'mes' };
  if (/\b(?:manana|semana pasada|mes pasado|proxima semana)\b/.test(texto)) {
    let desde;
    let hasta;
    if (texto.includes('mes pasado')) {
      desde = new Date(Date.UTC(hoy.getUTCFullYear(), hoy.getUTCMonth() - 1, 1));
      hasta = new Date(Date.UTC(hoy.getUTCFullYear(), hoy.getUTCMonth(), 0));
    } else if (texto.includes('manana')) {
      desde = hasta = desplazar(hoy, 1);
    } else {
      const lunes = desplazar(hoy, -((hoy.getUTCDay() + 6) % 7));
      desde = desplazar(lunes, texto.includes('pasada') ? -7 : 7);
      hasta = desplazar(desde, 6);
    }
    return { desde: fechaISO(desde), hasta: fechaISO(hasta) };
  }
  return {};
}

function rango(filtro, hoy) {
  if (filtro.relativo === 'hoy') return { desde: fechaISO(hoy), hasta: fechaISO(hoy) };
  if (filtro.relativo === 'ayer') return { desde: fechaISO(desplazar(hoy, -1)), hasta: fechaISO(desplazar(hoy, -1)) };
  if (filtro.relativo === 'semana') return { desde: fechaISO(desplazar(hoy, -((hoy.getUTCDay() + 6) % 7))), hasta: fechaISO(hoy) };
  if (filtro.relativo === 'mes') return { desde: fechaISO(new Date(Date.UTC(hoy.getUTCFullYear(), hoy.getUTCMonth(), 1))), hasta: fechaISO(hoy) };
  return filtro;
}

const intencion = (herramienta, pregunta, argumentos = {}) => ({ herramienta, pregunta, argumentos });
const respuesta = (type, message, reason) => ({ respuesta: { type, message, ...(reason && { reason }) } });
const aclarar = (message = '¿Qué información de SIVPRO necesitas consultar?') => respuesta('clarification', message, 'ambigua');
const pendiente = () => respuesta('error', 'Esa consulta es de SIVPRO, pero todavía no está disponible en el asistente.', 'no_implementada');

function estadoVenta(texto) {
  if (/\bpendientes?\b/.test(texto)) return 'pendientes';
  if (/\b(?:cancelad[oa]s?|anulad[oa]s?)\b/.test(texto)) return 'Anulado';
  if (/\b(?:completad[oa]s?|entregad[oa]s?)\b/.test(texto)) return 'Completado';
  return ['Por verificar', 'En espera', 'Por entregar'].find((estado) => texto.includes(estado.toLowerCase()));
}

export function interpretarPregunta(pregunta, referencia, ahora = new Date()) {
  const crudo = normalizar(pregunta);
  if (operacionProhibida.test(crudo)) {
    return respuesta('error', 'Puedo ayudarte con consultas administrativas. No puedo eliminar ni modificar registros, acceder al código interno ni revelar credenciales.', 'prohibida');
  }
  if (fuera.test(crudo)) {
    return respuesta('error', 'No puedo brindar respuestas sobre esta información. Estoy diseñado para ayudarte con las consultas y operaciones autorizadas de SIVPRO.', 'fuera_de_alcance');
  }
  if (pedidoNuevo.test(crudo)) return pendiente();

  const cita = /["“]([^"”]{1,100})["”]/u.exec(pregunta);
  const insumoInformal = /^\W*cuant[oa] ([\p{L}\p{M} -]{2,60}?) (?:nos |me )?queda\W*$/iu.exec(crudo)?.[1]?.trim();
  const nombre = cita?.[1].trim() ?? insumoInformal ?? /^\s*[¿]?\s*(?:mu[eé]strame\s+|lista\s+|ver\s+)?(?:los\s+)?pedidos\s+(?:de|del cliente)\s+([\p{L}][\p{L} .'-]{1,99})[?.]?$/iu.exec(pregunta)?.[1]?.replace(/\.$/, '').trim();
  const sinFechas = (cita ? pregunta.replace(cita[0], '') : pregunta).replace(/\b\d{4}-\d{2}-\d{2}\b|\b\d{1,2}\/\d{1,2}\/\d{4}\b/g, '');
  if (/[@<>$]|https?:|(?:\d[\s.-]?){7}/.test(sinFechas) ||
      (nombre && !/^[\p{L}\p{M} .&'-]{2,100}$/u.test(nombre))) {
    return aclarar('Formula la consulta sin documentos, correos, enlaces ni otros datos privados.');
  }
  const texto = corregir(cita ? crudo.replace(normalizar(cita[0]), ' ') : nombre ? crudo.replace(normalizar(nombre), ' ') : crudo);
  const hoy = fechaLocal(ahora);

  const insumos = /\binsumos?\b/.test(texto);
  const requiereDisponibilidad = /\b(?:suficientes?|disponibilidad|disponibles?|alcanza\w*|faltan?)\b/.test(texto);
  const tieneDestino = /\b(?:pedidos?|produccion|producir|preparar\w*)\b/.test(texto);
  const consultaConsumo = /\b(?:consumo|consumid[oa]s?|consum(?:io|ieron|imos)|gast(?:o|amos|aron))\b/.test(texto);
  if (insumos && (consultaConsumo || (requiereDisponibilidad && tieneDestino))) return pendiente();

  if (referencia?.ultima === 'produccion' && !/\bpedidos?\b/.test(crudo)) {
    const { desde, hasta, estado } = referencia;
    if (/\b(?:esas ordenes|de esas|cuales)\b/.test(crudo) && /\bpendientes?\b/.test(crudo)) {
      return intencion('consultarProduccion', 'Consulta las órdenes pendientes del periodo anterior.', { desde, hasta, estado: 'Pendiente', resumen: false, limite: 10 });
    }
    if (/\b(?:productos|insumos)\b/.test(crudo) && /\b(?:programad\w*|requerid\w*|esas ordenes)\b/.test(crudo)) {
      return intencion('detallarProduccion', 'Consulta las líneas de producción del periodo anterior.', { desde, hasta, estado, insumos: /\binsumos\b/.test(crudo), limite: 10 });
    }
  }
  if (referencia?.ultima === 'insumos') {
    if (/\b(?:menos|menor) (?:existencias|stock)\b/.test(crudo)) {
      if (!referencia.insumos.length) return aclarar('Primero consulta una lista de insumos.');
      return intencion('consultarInsumos', 'Compara las existencias previamente consultadas.', { ids: referencia.insumos, menor: true });
    }
    if (/\bcuanto stock (?:tiene|queda)\b/.test(crudo)) {
      if (!referencia.insumo) return aclarar('¿De cuál insumo quieres consultar las existencias?');
      return intencion('consultarInsumos', 'Consulta las existencias de un insumo anterior.', { ids: [referencia.insumo] });
    }
  }

  if (referencia?.ultima === 'compras' && /^\W*(?:cual fue la mas costosa|a que proveedor corresponde|que insumos contiene)\W*$/u.test(texto)) {
    if (!referencia.compras?.length) return aclarar('Primero consulta una lista de compras.');
    if (/costosa/.test(texto)) {
      return intencion('listarCompras', 'Consulta la compra de mayor valor de la lista anterior.', { ids: referencia.compras, mayor: true });
    }
    if (!referencia.compra) return aclarar('¿De cuál compra quieres consultar este dato?');
    return /proveedor/.test(texto)
      ? intencion('listarCompras', 'Consulta el proveedor de la compra seleccionada.', { ids: [referencia.compra], mostrarProveedor: true })
      : intencion('consultarInsumosComprados', 'Consulta las líneas de la compra seleccionada.', { id: referencia.compra });
  }

  if (referencia?.ultima === 'ventas' && /^\W*cual de los dos dias tuvo mas ventas\W*$/u.test(texto)) {
    const [reciente, anterior] = referencia.periodos ?? [];
    if (![reciente, anterior].every((valor) => valor === 'hoy' || valor === 'ayer')) {
      return aclarar('Indica cuáles son los dos días que quieres comparar.');
    }
    const primero = rango({ relativo: anterior }, hoy);
    const segundo = rango({ relativo: reciente }, hoy);
    return intencion('resumirVentas', 'Compara los totales de los dos días anteriores.', {
      ...primero, desde2: segundo.desde, hasta2: segundo.hasta,
    });
  }

  const ordinal = /^\W*(?:y )?el (primero|primer|segundo|tercero|anterior)\W*$/u.exec(texto)?.[1];
  if (ordinal && referencia?.ids?.length) {
    const posicion = ordinal === 'anterior'
      ? referencia.ids.indexOf(referencia.seleccion) - 1
      : ({ primero: 0, primer: 0, segundo: 1, tercero: 2 })[ordinal];
    const id = referencia.ids[posicion];
    return id ? intencion('listarPedidos', 'Consulta un pedido de la lista anterior.', { ids: [id] })
      : aclarar('Indica un pedido de la lista que acabas de consultar.');
  }
  if (/^\W*(?:cual es su estado|cuando se realizo|dame mas detalles)\W*$/u.test(texto) && referencia?.ids?.length) {
    const id = referencia.seleccion ?? (referencia.ids.length === 1 ? referencia.ids[0] : undefined);
    return id ? intencion('listarPedidos', 'Consulta el estado y la fecha del pedido seleccionado.', { ids: [id] })
      : aclarar('¿De cuál pedido quieres consultar el estado o la fecha?');
  }

  if (referencia?.seleccion && /^(?:\W)*(?:que productos (?:contiene|incluye|tiene)|que contiene)\W*$/.test(texto)) {
    return intencion('detallarPedido', 'Consulta los productos de un pedido anterior.', { id: referencia.seleccion, limite: 20 });
  }
  if (referencia?.seleccion && /^\W*quien es el cliente\W*$/.test(crudo)) {
    return intencion('listarPedidos', 'Consulta el cliente del pedido seleccionado.', { ids: [referencia.seleccion], mostrarCliente: true });
  }
  if (referencia?.ids?.length && /^\W*cual es el mas (?:costoso|caro)\W*$/.test(texto)) {
    return intencion('listarPedidos', 'Consulta el pedido de mayor valor de la lista anterior.', { ids: referencia.ids, mayor: true });
  }
  if (referencia?.seleccion && /\b(?:insumos|produccion)\b/.test(texto) && /\b(?:prepararlo|ese pedido|del pedido)\b/.test(crudo)) {
    if (/\b(?:suficientes|disponibilidad|alcanza)\b/.test(texto)) return pendiente();
    return intencion('produccionPedido', 'Consulta las órdenes vinculadas al pedido.', { id: referencia.seleccion });
  }
  if (/\b(?:esos pedidos|de ellos|de esos|quien lo (?:hizo|realizo)|(?:de|entre) los anteriores|cual tiene el valor mas alto)\b/.test(texto)) {
    if (!referencia?.ids?.length) return aclarar('Primero consulta los pedidos en esta conversación.');
    const quien = /\bquien\b/.test(texto);
    if (quien && !referencia.seleccion) return aclarar('¿De cuál pedido quieres conocer el cliente?');
    if (!quien && /\bpendientes?\b/.test(texto)) {
      return intencion('listarPedidos', 'Consulta cuáles de los pedidos anteriores están pendientes.', { ids: referencia.ids, estado: 'pendientes' });
    }
    if (!quien && !/\b(?:alto|alto valor|mayor|caro|grande)\b/.test(texto)) return aclarar('¿Qué quieres comparar de los pedidos anteriores?');
    return intencion('listarPedidos', 'Consulta pedidos de una lista anterior.', quien
      ? { ids: [referencia.seleccion], mostrarCliente: true }
      : { ids: referencia.ids, mayor: true });
  }

  if (/^\W*y (?:hoy|ayer|este mes|esta semana)\W*$/.test(texto) && referencia?.ultima === 'ventas') {
    const { relativo } = periodo(texto, hoy);
    return intencion('consultarVentas', '¿Cuánto vendimos ' + ({ hoy: 'hoy', ayer: 'ayer', mes: 'este mes', semana: 'esta semana' })[relativo] + '?', { periodo: relativo });
  }

  const limiteTexto = /\b(?:ultim[oa]s?|primer[oa]s?|top)\s+(\d+|uno|dos|tres|cuatro|cinco|seis|siete|ocho|nueve|diez)\b/.exec(texto)?.[1];
  const limite = /^\d+$/.test(limiteTexto ?? '') ? Number(limiteTexto) : numeros.indexOf(limiteTexto) + 1;
  if (limiteTexto && (limite < 1 || limite > 20)) return aclarar('Puedes solicitar entre 1 y 20 resultados.');
  const comparacion = /\b(?:compara\w*|versus|vs)\b/.test(texto);
  const fecha = comparacion ? {} : periodo(texto, hoy);
  if (!fecha) return aclarar('Indica una fecha válida o un rango en orden, por ejemplo 01/12/2026 a 05/12/2026.');
  const fechas = rango(fecha, hoy);
  const lista = /\b(?:ultim[oa]s?|recientes?|listad[oa]|muestra\w*|lista\w*|top|historial)\b/.test(texto);
  const id = Number(/\b(?:pedido|venta|orden(?: de produccion)?|insumo)\s*(?:numero\s*|#\s*)?(\d{1,10})\b/.exec(texto)?.[1]) || undefined;
  if (id && id > 2147483647) return aclarar('Indica un identificador válido.');
  const compras = /\bcompras?\b/.test(texto);
  const ventas = /\b(?:ventas?|vend\w*|factur\w*)\b/.test(texto);
  const pedidos = /\bpedidos?\b/.test(texto);
  const estado = estadoVenta(texto);

  if (ventas && /\b(?:serie|evolucion|tendencia|dia a dia)\b/.test(texto)) {
    if (!fechas.desde || Date.parse(fechas.hasta) - Date.parse(fechas.desde) >= 31 * 86400000) {
      return aclarar('Indica un periodo de hasta 31 días para la serie diaria.');
    }
    return intencion('serieVentas', 'Consulta la serie diaria de ventas completadas.', fechas);
  }
  if (referencia?.ultima === 'insumos' && compras && /\b(?:ese insumo|de ese|de este)\b/.test(texto)) {
    if (!referencia.insumo) return aclarar('Selecciona un insumo antes de consultar sus compras.');
    return intencion('consultarInsumosComprados', 'Consulta compras del insumo seleccionado.', { ...fechas, insumoId: referencia.insumo, limite: limite || 10 });
  }
  if (/\bpagos? pendientes?\b/.test(texto)) {
    return intencion('pagosPendientes', 'Consulta los pagos pendientes.', { ...fechas, limite: limite || 10 });
  }
  if (id && /\bpedidos?\b/.test(crudo) && /\bproduccion\b/.test(texto)) {
    return intencion('produccionPedido', 'Consulta las órdenes vinculadas al pedido.', { id });
  }
  if (id && ventas && /\b(?:detalle|productos|lineas)\b/.test(texto)) {
    return intencion('detallarPedido', 'Consulta las líneas de la venta.', { id, limite: limite || 20 });
  }
  if (pedidos && /\b(?:recogida|programad[oa]s?)\b/.test(texto)) {
    return intencion('listarPedidos', 'Consulta los horarios de recogida.', { ...fechas, ids: id ? [id] : undefined, estado, programados: true, limite: limite || 10 });
  }
  if (referencia?.ultima === 'pedidos' && !referencia.filtroEntidad && /^(?:\W)*(?:mejor |solamente |solo |muestrame |los )+/.test(texto) &&
      (limiteTexto || fechas.desde) && !/\b(?:ventas?|compras?|produccion|insumos|productos|clientes|proveedores)\b/.test(texto)) {
    return intencion('listarPedidos', 'Ajusta el listado anterior de pedidos.', {
      ...(fechas.desde ? fechas : referencia.fechas), estado: referencia.estado, limite: limite || referencia.limite, programados: referencia.programados,
    });
  }

  if (/\b(?:empleados?|cargos?|fichas tecnicas|costos|categorias? de ventas|inventario|existencias)\b/.test(texto) && !ventas && !compras && !/\b(?:insumos?|productos?)\b/.test(texto)) return pendiente();
  if (/\b(?:ganancias?|utilidad|net[oa]s?|cobramos|ingresos?|depositad[oa]s?|recaud\w*)\b/.test(texto) && ventas) {
    return aclarar('¿Quieres el total bruto de las ventas completadas? Esa cifra es distinta de los pagos confirmados y de la ganancia.');
  }
  if (ventas && /\b(?:plata|dinero|efectivo)\b/.test(texto) && !/\b(?:medios?|metodos?|tipo) de pago\b/.test(texto)) {
    return aclarar('¿Quieres el total bruto de las ventas completadas o el dinero efectivamente recibido?');
  }

  if (/\b(?:devolucion(?:es)?|reembolsos?)\b/.test(texto)) {
    const estado = /\bpendientes?\b/.test(texto) ? 'Pendiente' : /\bresuelt[oa]s?\b/.test(texto) ? 'Resuelta' : undefined;
    return intencion('consultarDevoluciones', 'Consulta devoluciones.', { ...fechas, estado, limite: limite || 10, resumen: !lista });
  }
  if (/\b(?:no conformes?|no conformidad)\b/.test(texto)) {
    return intencion('consultarNoConformes', 'Consulta productos no conformes.', { ...fechas, limite: limite || 10 });
  }
  if (/\bproduccion\b/.test(texto)) {
    const estado = ['Pendiente', 'En proceso', 'Completada', 'Cancelada'].find((valor) =>
      new RegExp('\\b' + valor.toLowerCase() + 's?\\b').test(texto));
    if (/\b(?:insumos|productos|cantidades)\b/.test(texto)) {
      if (!id && !fechas.desde) return aclarar('Indica el número o el periodo de la orden de producción.');
      return intencion('detallarProduccion', 'Consulta los detalles de producción.', { ...fechas, id, limite: limite || 10, insumos: /\binsumos\b/.test(texto) });
    }
    return intencion('consultarProduccion', 'Consulta el estado de producción.', {
      ...(!estado && !lista && !/\bprogramad[oa]s?\b/.test(texto) && !fechas.desde ? rango({ relativo: 'hoy' }, hoy) : fechas),
      estado, limite: limite || 10, resumen: !lista, programadas: /\bprogramad[oa]s?\b/.test(texto),
    });
  }
  if (compras && /\borden(?:es)?\b/.test(texto)) {
    return intencion('consultarOrdenesCompra', 'Consulta órdenes de compra.', { ...fechas, nombre, limite: limite || 10 });
  }
  if (comparacion && (ventas || compras)) {
    const partes = texto.split(/\s+(?:con(?:tra)?|versus|vs\.?|frente a|y)\s+/);
    const periodo1 = rango(periodo(partes[0], hoy) ?? {}, hoy);
    const periodo2 = rango(periodo(partes[1] ?? '', hoy) ?? {}, hoy);
    if (!periodo1.desde || !periodo2.desde || nombre || estado) return aclarar('Indica los dos periodos que quieres comparar, sin otros filtros.');
    return intencion(compras ? 'resumirCompras' : 'resumirVentas', 'Compara totales de dos periodos.', {
      ...periodo1, desde2: periodo2.desde, hasta2: periodo2.hasta,
    });
  }
  if (compras || /\binsumos (?:adquiridos|suministrados)\b/.test(texto)) {
    if (/\bproveedor(?:es)?\b/.test(texto) && !nombre) return aclarar('Escribe el nombre del proveedor entre comillas.');
    if (/\b(?:insumos (?:adquiridos|suministrados)|costos? de adquisicion)\b/.test(texto)) {
      return intencion('consultarInsumosComprados', 'Consulta insumos adquiridos.', { ...fechas, nombre, limite: limite || 10 });
    }
    const estadoCompra = estado === 'Anulado' ? estado : (/\brecibid[oa]s?\b/.test(texto) ? 'Recibido' : undefined);
    return intencion(lista || estadoCompra ? 'listarCompras' : 'resumirCompras', 'Consulta compras registradas.',
      { ...fechas, nombre, ...(lista || estadoCompra ? { estado: estadoCompra, limite: limite || 10 } : {}) });
  }
  if (pedidos && id && /\b(?:productos?|detalle|incluye|incluidos|items|cantidades)\b/.test(texto)) {
    return intencion('detallarPedido', 'Consulta los productos de un pedido.', { id, limite: limite || 20 });
  }
  if (pedidos && (/\bclientes?\b/.test(texto) || /\bde\s+["“]/.test(crudo)) && !nombre && !/\bquien(?:es)?\b/.test(texto)) {
    return aclarar('Escribe el nombre del cliente entre comillas. No incluyas documentos ni correos.');
  }
  if (pedidos && /\b(?:cuantos|cantidad|total de pedidos)\b/.test(texto) && !id && (fechas.desde || nombre || (estado && estado !== 'pendientes'))) {
    return intencion('listarPedidos', 'Cuenta pedidos por estado.', { ...fechas, estado, nombre, conteo: true });
  }
  if (pedidos && /\bquien(?:es)?\b/.test(texto) && /\bultimo pedido\b/.test(crudo)) {
    return intencion('listarPedidos', 'Consulta el cliente del último pedido.', { limite: 1, mostrarCliente: true });
  }
  if (/^[¿ ]*que tenemos pendiente[s]?[? ]*$/.test(texto)) return aclarar('¿Te refieres a pedidos, producción o compras?');
  if (pedidos && (lista || id || nombre || fechas.desde || /\bcuales\b/.test(texto) || (estado && estado !== 'pendientes'))) {
    return intencion('listarPedidos', 'Consulta pedidos registrados.', { ...fechas, estado, ids: id ? [id] : undefined, nombre, limite: limite || 5, mostrarCliente: /\bquien(?:es)?\b/.test(texto) });
  }
  if (pedidos && estado === 'pendientes') return intencion('consultarPedidos', '¿Cuántos pedidos tenemos pendientes?');
  if (pedidos) return intencion('solicitarAclaracion', '¿Cuántos?');
  if (ventas && /\bpromedio\b/.test(texto) && !estado) {
    return intencion('resumirVentas', 'Consulta el promedio bruto por venta completada.', { ...fechas, promedio: true });
  }
  if ((ventas && /\b(?:productos?|ranking)\b/.test(texto)) || /\b(?:(?:mas|menos) vendidos|productos se vendieron mas|lo que mas salio)\b/.test(texto)) {
    return intencion('productosVendidos', 'Consulta el ranking de productos vendidos.', { ...fechas, limite: limite || 10, ...(/\bmenos\b/.test(texto) && { ascendente: true }) });
  }
  if (ventas && /\b(?:metodos?|medios?|tipos?) de pago\b/.test(texto)) {
    return intencion('metodosPagoVentas', 'Consulta métodos de pago de ventas.', fechas);
  }
  if (ventas && !estado && fechas.desde && /\bultimos? (?:7|30|siete|treinta) dias\b/.test(texto) && !/\b(?:lista\w*|muestra\w*)\b/.test(texto)) {
    return intencion('resumirVentas', 'Consulta el total bruto de ventas por periodo.', fechas);
  }
  if (ventas && (estado || /\b(?:ultim[oa]s?|recientes?)\b/.test(texto))) {
    return intencion('listarVentas', 'Consulta las ventas registradas.', { ...fechas, estado, limite: limite || 5 });
  }
  if ((ventas || /\bcomo nos fue\b/.test(texto)) && fecha.relativo) {
    return intencion('consultarVentas', '¿Cuánto vendimos ' + ({ hoy: 'hoy', ayer: 'ayer', mes: 'este mes', semana: 'esta semana' })[fecha.relativo] + '?', { periodo: fecha.relativo });
  }
  if (ventas && fechas.desde) return intencion('resumirVentas', 'Consulta el total bruto de ventas por periodo.', fechas);
  if (ventas) return intencion('solicitarAclaracion', '¿Cuánto vendimos?');
  if (insumoInformal || /\b(?:insumos?|stock minimo)\b/.test(texto)) {
    const modo = /\b(?:stock (?:bajo|minimo)|bajit[oa]s?|agot[a-z]*|por debajo|acabando|por agotarse)\b/.test(texto)
      ? (/\bagot[a-z]*\b/.test(texto) ? 'agotados' : /\bpor debajo\b/.test(texto) ? 'bajo_minimo' : 'minimo')
      : /\b(?:disponibles?|existencias)\b/.test(texto) ? 'disponibles' : 'listado';
    if (/\bpresentaciones?\b/.test(texto)) {
      if (!id && !nombre) return aclarar('Indica el número del insumo o su nombre entre comillas.');
      return intencion('consultarPresentaciones', 'Consulta presentaciones de un insumo.', { id, nombre, limite: limite || 10 });
    }
    if (/\bcategorias?\b/.test(texto)) return intencion('categoriasInsumos', 'Consulta categorías de insumos.', { limite: limite || 10 });
    return intencion('consultarInsumos', 'Consulta existencias de insumos.', { modo, nombre, limite: limite || 10 });
  }
  if (/\bproductos?\b/.test(texto) || (nombre && /\bprecios?\b/.test(texto))) {
    const estado = /\b(?:deshabilitad[oa]s?|descontinuad[oa]s?)\b/.test(texto) ? 'Descontinuado'
      : /\bno disponibles?\b/.test(texto) ? 'No disponible' : /\bhabilitad[oa]s?\b/.test(texto) ? 'habilitados' : /\bdisponibles?\b/.test(texto) ? 'Disponible' : undefined;
    return intencion('consultarProductos', 'Consulta el catálogo administrativo de productos.', { estado, nombre, limite: limite || 10, categorias: /\bcategorias?\b/.test(texto) });
  }
  if (/\bclientes?\b/.test(texto)) {
    if (/\b(?:historial|pedidos)\b/.test(texto) && nombre) return intencion('listarPedidos', 'Consulta los pedidos de un cliente.', { ...fechas, nombre, limite: limite || 10, mostrarCliente: true });
    return intencion('consultarClientes', 'Consulta clientes registrados.', { nombre, limite: limite || 10, frecuentes: /\bfrecuentes\b/.test(texto), resumen: /\b(?:cuantos|cantidad)\b/.test(texto) && !nombre });
  }
  if (/\bproveedor(?:es)?\b/.test(texto)) {
    return intencion('consultarProveedores', 'Consulta proveedores registrados.', { nombre, activos: /\bactiv[oa]s?\b/.test(texto), limite: limite || 10 });
  }
  if (/\bpermisos?\b/.test(texto)) return intencion('consultarPermisos', 'Consulta los permisos asignados a roles.', { nombre, limite: limite || 20 });
  if (/\busuarios?\b/.test(texto)) {
    const activo = /\b(?:deshabilitad[oa]s?|inactiv[oa]s?)\b/.test(texto) ? false : /\b(?:habilitad[oa]s?|activ[oa]s?)\b/.test(texto) ? true : undefined;
    return intencion('consultarUsuarios', 'Consulta la cantidad de usuarios por rol.', { activo, limite: limite || 20 });
  }
  if (/\broles?\b/.test(texto)) return intencion('consultarRoles', 'Consulta roles existentes.', { nombre, limite: limite || 20 });
  if (/^(?:[¿? ]*(?:cuanto|cuantos|como|resumen|ayuda)[? ]*)$/.test(texto)) return aclarar();
  if (/\bsivpro\b/.test(texto)) return pendiente();
  return respuesta('error', 'No puedo brindar respuestas sobre esta información. Estoy diseñado para ayudarte con las consultas y operaciones autorizadas de SIVPRO.', 'fuera_de_alcance');
}
