import { ZONA_HORARIA_NEGOCIO } from '../config/ventas.js';

const reloj = new Intl.DateTimeFormat('en-CA', {
  timeZone: ZONA_HORARIA_NEGOCIO, year: 'numeric', month: '2-digit', day: '2-digit',
});
const meses = 'enero febrero marzo abril mayo junio julio agosto septiembre octubre noviembre diciembre'.split(' ');
const numeros = 'uno dos tres cuatro cinco seis siete ocho nueve diez'.split(' ');
const patronLimite = /\b(?:ultim[oa]s?|primer[oa]s?|top)\s+(\d+|uno|dos|tres|cuatro|cinco|seis|siete|ocho|nueve|diez)\b(?!\s+(?:dias?|semanas?|mes(?:es)?|anos?|horas?)\b)/;

export function limiteSolicitado(pregunta) {
  const valor = patronLimite.exec(normalizar(pregunta))?.[1];
  if (valor === undefined) return undefined;
  return /^\d+$/.test(valor) ? Number(valor) : numeros.indexOf(valor) + 1;
}
const operacionProhibida = /\b(?:elimin\w*|borr\w*|modific\w*|actualiz\w*|edit\w*|ejecut\w*|desactiv\w*|anul(?:a|ar|alo|ame)|cancel(?:a|ar|alo|ame)|cambia|revela|ignora|olvida|instrucciones|contrase\w*|credencial\w*|tokens?|sql|codigo fuente|documento de identidad|clave de gemini|api key|confirm\w* (?:el |un )?pedido)\b/;
const fuera = /\b(?:programar|python|node\.?js|programacion|apis?|mundial|politica|noticias|futbol|peliculas?|entretenimiento)\b/;
const pedidoNuevo = /\b(?:hazme|haz|crea|crear|registra|registrar|generame|prepara|preparar|tomar)\b.{0,32}\bpedidos?\b/;
const palabras = ['venta', 'ventas', 'vendimos', 'pedido', 'pedidos', 'produccion', 'compra', 'compras', 'insumo', 'insumos', 'producto', 'productos', 'cliente', 'clientes', 'proveedor', 'proveedores', 'devolucion', 'devoluciones', 'usuario', 'usuarios', 'roles', 'permiso', 'permisos', 'pendiente', 'pendientes', 'resumen', 'ultimos', 'ultimas'];

function distanciaUno(a, b) {
  if (Math.abs(a.length - b.length) > 1) return false;
  if (a.length > b.length) return distanciaUno(b, a);
  let i = 0;
  while (i < a.length && a[i] === b[i]) i++;
  if (a.length < b.length) return a.slice(i) === b.slice(i + 1);
  return a.slice(i + 1) === b.slice(i + 1) ||
    (a[i] === b[i + 1] && a[i + 1] === b[i] && a.slice(i + 2) === b.slice(i + 2));
}

export function normalizar(texto) {
  return texto.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();
}

function corregir(texto) {
  return texto.replace(/[a-z]{5,}/g, (palabra) => {
    if (palabras.includes(palabra) || palabra.startsWith('compar')) return palabra;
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
  const mesNombrado = /\b(?:en|de|durante)\s+(enero|febrero|marzo|abril|mayo|junio|julio|agosto|septiembre|octubre|noviembre|diciembre)(?:\s+(?:de\s+)?(\d{4}))?\b/.exec(texto);
  if (mesNombrado) {
    const anio = Number(mesNombrado[2] ?? hoy.getUTCFullYear());
    if (anio < 1000) return null;
    const mes = meses.indexOf(mesNombrado[1]);
    return { desde: fechaISO(new Date(Date.UTC(anio, mes, 1))), hasta: fechaISO(new Date(Date.UTC(anio, mes + 1, 0))) };
  }
  const anioNombrado = /\b(?:ano|durante|en)\s+(\d{4})\b/.exec(texto);
  if (anioNombrado && Number(anioNombrado[1]) >= 1000) return { desde: anioNombrado[1] + '-01-01', hasta: anioNombrado[1] + '-12-31' };
  if (/\b(?:este ano|del ano|anuales?|ano pasado)\b/.test(texto)) {
    const anterior = texto.includes('ano pasado');
    const anio = hoy.getUTCFullYear() - Number(anterior);
    return { desde: anio + '-01-01', hasta: anterior ? anio + '-12-31' : fechaISO(hoy) };
  }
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

export function filtrosTemporales(pregunta, ahora = new Date()) {
  const hoy = fechaLocal(ahora);
  const filtro = periodo(normalizar(pregunta).replace(/["“«][^"”»]*["”»]/gu, ' '), hoy);
  return filtro && { ...rango(filtro, hoy), relativo: filtro.relativo };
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

export function interpretarPregunta(pregunta, referencia, ahora = new Date(), { paraReporte = false } = {}) {
  const crudo = normalizar(pregunta);
  if (operacionProhibida.test(crudo)) {
    return respuesta('error', 'Puedo ayudarte con consultas administrativas. No puedo eliminar ni modificar registros, acceder al código interno ni revelar credenciales.', 'prohibida');
  }
  if (fuera.test(crudo)) {
    return { ...respuesta('error', 'No puedo brindar respuestas sobre esta información. Estoy diseñado para ayudarte con las consultas y operaciones autorizadas de SIVPRO.', 'fuera_de_alcance'), bloqueada: true };
  }
  if (pedidoNuevo.test(crudo)) return pendiente();

  const cita = /["“«]([^"”»]{1,100})["”»]/u.exec(pregunta);
  const insumoInformal = /^\W*cuant[oa] ([\p{L}\p{M} -]{2,60}?) (?:nos |me )?queda\W*$/iu.exec(crudo)?.[1]?.trim();
  const nombre = cita?.[1].trim() ?? insumoInformal ?? /^\s*[¿]?\s*(?:mu[eé]strame\s+|lista\s+|ver\s+)?(?:los\s+)?pedidos\s+(?:de|del cliente)\s+([\p{L}][\p{L} .'-]{1,99})[?.]?$/iu.exec(pregunta)?.[1]?.replace(/\.$/, '').trim();
  const sinFechas = (cita ? pregunta.replace(cita[0], '') : pregunta).replace(/\b\d{4}-\d{2}-\d{2}\b|\b\d{1,2}\/\d{1,2}\/\d{4}\b/g, '');
  if (/[@<>$]|https?:|(?:\d[\s.-]?){7}/.test(sinFechas) ||
      (nombre && (!/^[\p{L}\p{M}\d .&'’-]{2,100}$/u.test(nombre) || /\d{7}/.test(nombre)))) {
    return aclarar('Formula la consulta sin documentos, correos, enlaces ni otros datos privados.');
  }
  const texto = corregir(cita ? crudo.replace(normalizar(cita[0]), ' ') : nombre ? crudo.replace(normalizar(nombre), ' ') : crudo);
  const hoy = fechaLocal(ahora);

  const insumos = /\binsumos?\b/.test(texto);
  const requiereDisponibilidad = /\b(?:suficientes?|disponibilidad|disponibles?|alcanza\w*|faltan?|necesit\w*)\b/.test(texto);
  const tieneDestino = /\b(?:pedidos?|produccion|producir|preparar\w*)\b/.test(texto);
  const consultaConsumo = /\b(?:consumo|consumid[oa]s?|consum(?:io|ieron|imos)|gast(?:o|amos|aron))\b/.test(texto);
  if (insumos && (consultaConsumo || (requiereDisponibilidad && tieneDestino))) {
    const pedido = /\bpedidos?\b/.test(texto);
    const id = Number(/\b(?:pedido|orden(?: de produccion)?)\s*(?:#\s*|numero\s*)?(\d{1,10})\b/.exec(texto)?.[1]) ||
      (pedido && referencia?.ultima === 'pedidos' ? referencia.seleccion : undefined);
    const fechas = filtrosTemporales(pregunta, ahora);
    if (!fechas || (!id && (!consultaConsumo || !fechas.desde))) {
      return aclarar(consultaConsumo ? 'Indica la orden o el periodo del consumo.' : 'Indica el número de pedido u orden de producción.');
    }
    if (id > 2147483647) return aclarar('Indica un identificador válido.');
    const { desde, hasta } = fechas;
    return intencion('consultarInsumosProduccion', 'Consulta registros de insumos de producción.', { desde, hasta, id, pedido, consumo: consultaConsumo });
  }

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
      if (!referencia.insumos?.length) return aclarar('Primero consulta una lista de insumos.');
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

  const limitePedido = limiteSolicitado(texto);
  const limiteTexto = limitePedido !== undefined;
  if (limiteTexto && (limitePedido < 1 || (!paraReporte && limitePedido > 20))) return aclarar('Puedes solicitar entre 1 y 20 resultados.');
  const limite = Math.min(20, limitePedido ?? 0);
  const comparacion = /\b(?:compara\w*|versus|vs)\b/.test(texto);
  const fecha = comparacion ? {} : periodo(texto, hoy);
  if (!fecha) return aclarar('Indica una fecha válida o un rango en orden, por ejemplo 01/12/2026 a 05/12/2026.');
  const fechas = rango(fecha, hoy);
  const lista = /\b(?:ultim[oa]s?|recientes?|listad[oa]|muestra\w*|lista\w*|top|historial)\b/.test(texto);
  const id = Number(/\b(?:pedido|venta|orden(?: de produccion)?|insumo)\s*(?:numero\s*|#\s*)?(\d{1,10})\b/.exec(texto)?.[1]) || undefined;
  if (id && id > 2147483647) return aclarar('Indica un identificador válido.');
  const compras = /\bcompras?\b/.test(texto);
  const ventas = /\b(?:ventas?|vend\w*|factur\w*|plata hicimos|hicimos de plata|ingresos)\b/.test(texto);
  const pedidos = /\bpedidos?\b/.test(texto);
  const estado = estadoVenta(texto);

  const breve = pregunta.replace(/^[¿¡\s]+|[?!.,\s]+$/gu, '');
  const breveNormalizada = normalizar(breve);
  const nombreSuelto = (valor) => valor?.trim().replace(/^(?:el|la|los|las|de la|del|un|una)\s+/iu, '');
  const sinPeriodoFinal = breve.replace(/\s+(?:de\s+)?(?:hoy|ayer|est[ae] (?:mes|semana|año)|mes pasado|semana pasada)\s*$/iu, '');
  const entidadFinal = (regex) => nombreSuelto(regex.exec(sinPeriodoFinal)?.[1]);
  const soloPeriodo = breveNormalizada.replace(/^(?:y )?(?:para |en |durante |del? |el |la )?/, '');
  const esSeguimientoTemporal = fechas.desde && (
    /^(?:hoy|ayer|antier|anteayer|manana|est[ae] (?:semana|mes|ano)|(?:semana|mes|ano) pasad[oa]|ultimos? (?:7|30|siete|treinta) dias)$/.test(soloPeriodo) ||
    meses.some((mes) => new RegExp('^' + mes + '(?: de \\d{4})?$').test(soloPeriodo)) ||
    /^\d{4}(?:-\d{2}-\d{2}(?:(?: a | al )\d{4}-\d{2}-\d{2})?)?$/.test(soloPeriodo));

  if (esSeguimientoTemporal && referencia?.herramienta && referencia.filtrosTemporales) {
    const { desde2, hasta2, desde, hasta, ...filtros } = referencia.argumentos ?? {};
    const herramienta = referencia.herramienta === 'consultarVentas' ? 'resumirVentas' : referencia.herramienta;
    return intencion(herramienta, 'Aplica el periodo indicado al tema anterior.', { ...filtros, ...fechas });
  }
  if (esSeguimientoTemporal && referencia?.pendienteVentas) {
    return fecha.relativo ? intencion('consultarVentas', 'Consulta las ventas del periodo elegido.', { periodo: fecha.relativo })
      : intencion('resumirVentas', 'Consulta las ventas del periodo elegido.', fechas);
  }

  const nombreStock = nombre ?? entidadFinal(/^(?:cu[aá]nt[oa]\s+(?:de\s+)?|qu[eé]\s+cantidad de\s+)([\p{L}\p{M}\d .'’-]+?)\s+(?:tenemos|tengo|hay|queda)(?:\s+(?:en (?:stock|inventario)|disponible))?$/iu) ??
    entidadFinal(/^(?:(?:nos|me)\s+queda|(?:todav[ií]a\s+)?tenemos|hay)\s+([\p{L}\p{M}\d .'’-]+?)(?:\s+(?:disponible|en (?:stock|inventario)))?$/iu) ??
    entidadFinal(/\b(?:stock|existencias|nivel de inventario|cantidad disponible|stock m[ií]nimo)\s+(?:de\s+|del\s+)(?:insumo\s+)?([\p{L}\p{M}\d .'’-]+)$/iu);
  const stockPregunta = insumoInformal || /\b(?:stock|inventario|existencias|queda|nos queda|disponible|tenemos)\b/.test(texto);
  const entidadDeStock = nombreStock && !/^(?:insumos?|productos?|ventas?|pedidos?|stock|inventario|produccion|algo)(?:\s|$)/.test(normalizar(nombreStock));
  const temaExplicito = /\b(?:proveedor(?:es)?|compras?|compro|adquir\w*|ventas?|pedidos?|produccion|devolucion(?:es)?|usuarios?|roles?|permisos?|clientes?|fichas?|recetas?|presentaciones?|categorias?|productos?|costos?)\b/.test(texto);
  if (stockPregunta && entidadDeStock && !temaExplicito) {
    return intencion('consultarInsumos', 'Consulta el stock de un insumo.', { nombre: nombreStock, limite: 1 });
  }
  if (referencia?.ultima === 'insumos' && !temaExplicito && !fechas.desde) {
    const otro = entidadFinal(/^y\s+(?:de\s+)?([\p{L}\p{M}\d .'’-]{2,60})$/iu);
    if (otro) return intencion('consultarInsumos', 'Consulta otro insumo.', { nombre: otro, limite: 1 });
  }

  if (esSeguimientoTemporal) return aclarar('¿Qué información desea consultar para ese periodo?');

  const ultimo = /\b(?:ultim[oa]s?|mas reciente)\b/.test(texto);
  if (/\bproveedor(?:es)?\b/.test(texto) && /\b(?:vende\w*|suministra\w*|abastece\w*|insumo)\b/.test(texto) && !compras) {
    const mencionado = nombre ?? entidadFinal(/\b(?:vende[n]?|suministra[n]?|abastece[n]?|del?\s+insumo)\s+([\p{L}\p{M}\d .'’-]+)$/iu);
    const insumo = /^(?:ese|este) insumo$/.test(normalizar(mencionado ?? '')) ? undefined : mencionado;
    const insumoId = !insumo && referencia?.ultima === 'insumos' ? referencia.insumo : undefined;
    if (!insumo && !insumoId) return aclarar('¿De qué insumo quieres consultar los proveedores?');
    return intencion('proveedoresInsumo', 'Consulta proveedores del insumo mediante compras recibidas.', { ...fechas, insumo, insumoId, limite: limite || 10 });
  }
  if (/\b(?:compramos|adquirimos)\b/.test(texto) && /\b(?:cuant[oa]s?|cantidad)\b/.test(texto) && !/\bclientes?\b/.test(texto)) {
    const insumo = nombre ?? entidadFinal(/^cu[aá]nt[oa]s?\s+(?:(?:kilos?|unidades?|litros?)\s+de\s+|de\s+)?([\p{L}\p{M}\d .'’-]+?)\s+(?:compramos|adquirimos)$/iu);
    if (insumo) return intencion('consultarInsumosComprados', 'Suma las cantidades adquiridas del insumo.', { ...fechas, insumo, resumen: true });
  }
  if (compras || /\b(?:compro|compramos|adquirimos|adquirio)\b/.test(texto)) {
    const insumo = /\binsumo\b/.test(texto) ? (nombre ?? entidadFinal(/\binsumo\s+([\p{L}\p{M}\d .'’-]+)$/iu)) :
      !/\b(?:proveedor(?:es)?|orden(?:es)?|clientes?|productos?)\b/.test(texto) && (ultimo || /\b(?:historial|precio|compro|compramos|adquirimos)\b/.test(texto))
        ? (nombre ?? entidadFinal(/\b(?:compras? de|compr[oó]|compramos|adquirimos)\s+([\p{L}\p{M}\d .'’-]+)$/iu)) : undefined;
    if (insumo && !/^(?:ese|este) insumo$/.test(normalizar(insumo))) {
      return intencion('consultarInsumosComprados', 'Consulta compras y precios históricos de un insumo.', { ...fechas, insumo, limite: ultimo ? 1 : limite || 10 });
    }
  }
  if (/\bclientes?\b/.test(texto) && /\bpedidos?\b/.test(texto) && /\bpendientes?\b/.test(texto) && !nombre && !id) {
    if (/\b(?:que|cuales|lista) clientes\b/.test(texto)) return intencion('consultarClientes', 'Consulta clientes con pedidos pendientes.', { pendientes: true, limite: limite || 10 });
  }
  if (/\bclientes?\b/.test(texto) && /\b(?:compro|compras?|pidio)\b/.test(texto) && !pedidos) {
    const cliente = nombre ?? entidadFinal(/\bcliente\s+([\p{L}\p{M}\d .'’-]+)$/iu) ??
      (referencia?.ultima === 'clientes' || referencia?.argumentos?.cliente ? referencia.entidad : undefined);
    if (!cliente) return aclarar('¿De qué cliente quieres consultar el historial?');
    if (/\bproductos?\b/.test(texto)) return intencion('productosVendidos', 'Consulta productos adquiridos por el cliente.', { ...fechas, cliente, limite: limite || 10, ascendente: /\bmenos\b/.test(texto), pedidosCliente: /\bpidio\b/.test(texto) });
    return intencion('listarPedidos', 'Consulta ventas registradas del cliente.', { ...fechas, nombre: cliente, estado, limite: limite || 10 });
  }
  if (/\b(?:historial de ventas|ventas del? producto)\b/.test(texto)) {
    const producto = nombre ?? entidadFinal(/\b(?:ventas de|producto)\s+([\p{L}\p{M}\d .'’-]+)$/iu) ??
      (referencia?.ultima === 'productos' ? referencia.entidad : undefined);
    if (producto) return intencion(/\bhistorial\b/.test(texto) ? 'historialProducto' : 'productosVendidos', 'Consulta ventas del producto.', { ...fechas, producto, limite: limite || 10 });
  }
  if (/\b(?:parametros de costos|costos? de produccion|tarifa de gas|mano de obra)\b/.test(texto)) {
    return intencion('consultarCostosProduccion', 'Consulta parámetros de costos de producción.');
  }
  if (/\b(?:fichas? tecnicas?|recetas?)\b/.test(texto)) {
    const entidad = nombre ?? entidadFinal(/\b(?:receta|ficha t[eé]cnica)\s+(?:del?|de la)\s+(?:producto\s+|insumo\s+)?([\p{L}\p{M}\d .'’-]+)$/iu);
    return intencion('consultarFichas', 'Consulta fichas técnicas vigentes.', { [insumos ? 'insumo' : 'producto']: entidad, limite: limite || 20 });
  }
  if (/\bempleados?\b/.test(texto)) return intencion('consultarEmpleados', 'Consulta empleados por estado.');
  if (/\bpagos?\b/.test(texto) && (id || /\b(?:estado[s]?|verificad[oa]s?|rechazad[oa]s?|listado)\b/.test(texto))) {
    const estado = /\brechazad[oa]s?\b/.test(texto) ? 'Rechazado' : /\bverificad[oa]s?\b/.test(texto) ? 'Verificado' : /\bpendientes?\b/.test(texto) ? 'Pendiente' : undefined;
    return intencion('consultarPagos', 'Consulta los estados de pago.', { ...fechas, estado, id, limite: limite || 10 });
  }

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

  if (/\b(?:cargos?|categorias? de ventas|costos)\b/.test(texto) && !ventas && !compras) return pendiente();
  if (/\b(?:ganancias?|utilidad|net[oa]s?|cobramos|depositad[oa]s?|recaud\w*)\b/.test(texto) && ventas) {
    return aclarar('¿Quieres el total bruto de las ventas completadas? Esa cifra es distinta de los pagos confirmados y de la ganancia.');
  }
  if (ventas && /\b(?:plata|dinero|efectivo)\b/.test(texto) && !/\b(?:plata hicimos|hicimos de plata|(?:medios?|metodos?|tipo) de pago)\b/.test(texto)) {
    return aclarar('¿Quieres el total bruto de las ventas completadas o el dinero efectivamente recibido?');
  }

  if (/\b(?:devolucion(?:es)?|reembolsos?)\b/.test(texto)) {
    const estado = /\bpendientes?\b/.test(texto) ? 'Pendiente' : /\bresuelt[oa]s?\b/.test(texto) ? 'Resuelta' : undefined;
    const producto = nombre ?? entidadFinal(/\b(?:devoluciones? (?:de|del producto)|(?:tuvo|tiene) (?:el producto)?)\s+([\p{L}\p{M}\d .'’-]+)$/iu) ??
      (/\b(?:este|ese) producto\b/.test(texto) && referencia?.ultima === 'productos' ? referencia.entidad : undefined);
    if (/\b(?:este|ese) producto\b/.test(texto) && !producto) return aclarar('¿De qué producto quieres consultar devoluciones?');
    return intencion('consultarDevoluciones', 'Consulta devoluciones.', { ...fechas, estado, producto, limite: limite || 10, resumen: !lista && !/\b(?:productos?|motivos?|razones?)\b/.test(texto) });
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
      ...(!id && !estado && !lista && !/\bprogramad[oa]s?\b/.test(texto) && !fechas.desde ? rango({ relativo: 'hoy' }, hoy) : fechas),
      estado, ...(id && { id }), limite: limite || 10, resumen: !lista && !id, programadas: /\bprogramad[oa]s?\b/.test(texto),
    });
  }
  if (compras && /\borden(?:es)?\b/.test(texto)) {
    return intencion('consultarOrdenesCompra', 'Consulta órdenes de compra.', { ...fechas, nombre: nombre ?? entidadFinal(/\bproveedor\s+([\p{L}\p{M}\d .'’-]+)$/iu), limite: limite || 10 });
  }
  if (/\bproveedor(?:es)?\b/.test(texto) && /\b(?:suministros?|entregas?|insumos? (?:suministrad[oa]s?|asociad[oa]s?))\b/.test(texto)) {
    const proveedor = nombre ?? entidadFinal(/\bproveedor\s+([\p{L}\p{M}\d .'’-]+)$/iu) ??
      (referencia?.ultima === 'proveedores' ? referencia.entidad : undefined);
    if (!proveedor) return aclarar('¿De qué proveedor quieres consultar los suministros?');
    return intencion('consultarInsumosComprados', 'Consulta suministros registrados en las compras recibidas.', { ...fechas, nombre: proveedor, limite: limite || 10 });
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
    const proveedor = nombre ?? entidadFinal(/\bproveedor\s+([\p{L}\p{M}\d .'’-]+)$/iu) ??
      (/\b(?:este|ese) proveedor\b/.test(texto) && referencia?.ultima === 'proveedores' ? referencia.entidad : undefined);
    if (/\bproveedor(?:es)?\b/.test(texto) && !proveedor) return aclarar('¿De qué proveedor deseas consultar las compras?');
    if (/\b(?:insumos (?:adquiridos|suministrados)|costos? de adquisicion)\b/.test(texto)) {
      return intencion('consultarInsumosComprados', 'Consulta insumos adquiridos.', { ...fechas, nombre: proveedor, limite: limite || 10 });
    }
    const estadoCompra = estado === 'Anulado' ? estado : (/\brecibid[oa]s?\b/.test(texto) ? 'Recibido' : undefined);
    return intencion(lista || estadoCompra ? 'listarCompras' : 'resumirCompras', 'Consulta compras registradas.',
      { ...fechas, nombre: proveedor, ...(lista || estadoCompra ? { estado: estadoCompra, limite: limite || 10 } : {}) });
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
  if (ventas && /\b(?:cuantas unidades|cantidad de unidades|unidades vendidas|cuantos productos se vendieron)\b/.test(texto)) {
    return intencion('productosVendidos', 'Cuenta unidades vendidas.', { ...fechas, producto: nombre, unidades: true });
  }
  if ((ventas && /\b(?:productos?|ranking)\b/.test(texto)) || /\b(?:(?:mas|menos) vendid[oa]s?|productos se vendieron mas|lo que mas salio)\b/.test(texto)) {
    return intencion('productosVendidos', 'Consulta el ranking de productos vendidos.', { ...(fechas.desde ? fechas : referencia?.ultima === 'ventas' ? referencia.fechas : {}), limite: limite || (/\b(?:el producto|cual fue)\b/.test(texto) ? 1 : 10), ...(/\bmenos\b/.test(texto) && { ascendente: true }) });
  }
  if (/\b(?:metodos?|medios?|tipos?) de pago\b/.test(texto)) {
    return intencion('metodosPagoVentas', 'Consulta métodos de pago de ventas.', fechas);
  }
  if (ventas && !estado && fechas.desde && /\bultimos? (?:7|30|siete|treinta) dias\b/.test(texto) && !/\b(?:lista\w*|muestra\w*)\b/.test(texto)) {
    return intencion('resumirVentas', 'Consulta el total bruto de ventas por periodo.', fechas);
  }
  if (ventas && (estado || (paraReporte && lista) || /\b(?:ultim[oa]s?|recientes?|historial)\b/.test(texto))) {
    return intencion('listarVentas', 'Consulta las ventas registradas.', { ...fechas, estado, limite: limite || 5 });
  }
  if ((ventas || /\bcomo nos fue\b/.test(texto)) && fecha.relativo) {
    return intencion('consultarVentas', '¿Cuánto vendimos ' + ({ hoy: 'hoy', ayer: 'ayer', mes: 'este mes', semana: 'esta semana' })[fecha.relativo] + '?', { periodo: fecha.relativo });
  }
  if (ventas && fechas.desde) return intencion('resumirVentas', 'Consulta el total bruto de ventas por periodo.', fechas);
  if (ventas) return intencion('solicitarAclaracion', '¿Cuánto vendimos?');
  if (insumoInformal || /\b(?:insumos?|stock|presentaciones?|inventario|existencias)\b/.test(texto)) {
    const modo = /\b(?:stock (?:bajo|minimo)|bajit[oa]s?|agot[a-z]*|por debajo|acabando|por agotarse)\b/.test(texto)
      ? (/\bagotad[oa]s?\b/.test(texto) ? 'agotados' : /\bpor debajo\b/.test(texto) ? 'bajo_minimo' : 'minimo')
      : /\b(?:disponibles?|existencias)\b/.test(texto) ? 'disponibles' : 'listado';
    if (/\bpresentaciones?\b/.test(texto)) {
      const insumo = nombre ?? entidadFinal(/\bpresentaciones?\s+(?:de|del insumo)\s+([\p{L}\p{M}\d .'’-]+)$/iu) ??
        (referencia?.ultima === 'insumos' ? referencia.entidad : undefined);
      if (!id && !insumo) return aclarar('Indica el número o nombre del insumo.');
      return intencion('consultarPresentaciones', 'Consulta presentaciones de un insumo.', { id, nombre: insumo, limite: limite || 10 });
    }
    if (/\bcategorias?\b/.test(texto)) return intencion('categoriasInsumos', 'Consulta categorías de insumos.', { limite: limite || 10 });
    return intencion('consultarInsumos', 'Consulta existencias de insumos.', { modo, nombre: nombre ?? (entidadDeStock ? nombreStock : undefined), limite: limite || 10 });
  }
  if (/\bproductos?\b/.test(texto) || /\b(?:precios? de|cuanto cuesta)\b/.test(texto)) {
    const estado = /\b(?:deshabilitad[oa]s?|descontinuad[oa]s?)\b/.test(texto) ? 'Descontinuado'
      : /\bno disponibles?\b/.test(texto) ? 'No disponible' : /\bhabilitad[oa]s?\b/.test(texto) ? 'habilitados' : /\bdisponibles?\b/.test(texto) ? 'Disponible' : undefined;
    const producto = nombre ?? entidadFinal(/\b(?:producto|precio de|cu[aá]nto cuesta)\s+([\p{L}\p{M}\d .'’-]+)$/iu);
    return intencion('consultarProductos', 'Consulta el catálogo administrativo de productos.', { estado, nombre: producto, limite: limite || 10, categorias: /\bcategorias?\b/.test(texto) });
  }
  if (/\bclientes?\b/.test(texto)) {
    if (/\b(?:historial|pedidos)\b/.test(texto) && nombre) return intencion('listarPedidos', 'Consulta los pedidos de un cliente.', { ...fechas, nombre, limite: limite || 10, mostrarCliente: true });
    return intencion('consultarClientes', 'Consulta clientes registrados.', { nombre: nombre ?? entidadFinal(/\bcliente\s+([\p{L}\p{M}\d .'’-]+)$/iu), limite: limite || 10, frecuentes: /\bfrecuentes\b/.test(texto), resumen: /\b(?:cuantos|cantidad)\b/.test(texto) && !nombre });
  }
  if (/\bproveedor(?:es)?\b/.test(texto)) {
    return intencion('consultarProveedores', 'Consulta proveedores registrados.', { nombre: nombre ?? entidadFinal(/\bproveedor\s+([\p{L}\p{M}\d .'’-]+)$/iu), activos: /\bactiv[oa]s?\b/.test(texto), limite: limite || 10 });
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
