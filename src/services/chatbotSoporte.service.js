import { GUIAS_CHATBOT, VERSION_CONOCIMIENTO } from './chatbotGuias.catalogo.js';
import { REGLAS_CHATBOT, TRANSICIONES_PEDIDOS_GUIA } from './chatbotReglas.catalogo.js';
import { normalizar } from './chatbotIntenciones.service.js';
import { tienePermisosLectura } from './chatbotLectura.service.js';
import { consultarGemini } from './gemini.service.js';

const aclarar = (message) => ({ type: 'clarification', reason: 'ambigua', message });
const sinPermiso = (message) => ({ type: 'error', reason: 'sin_permiso', message });

const navegacion = /\b(?:donde (?:encuentr\w*|pued\w*|qued\w*|veo|ver|esta\w*|cambi\w*|registr\w*|consult\w*|entro|ingres\w*|ubico|se (?:ve|cambia|registra))|como (?:llego|llegar|entro|entrar|ingreso|ingresar|accedo|acceder|voy|ir|encuentro|ubico|navego|abro))\b/;
const procedimiento = /\b(?:como (?:funcion\w*|us\w*|utiliz\w*|registr\w*|cre\w*|agreg\w*|hac\w*|verific\w*|confirm\w*|asign\w*|cambi\w*|gestion\w*|se (?:registr\w*|cre\w*|descuent\w*|calcul\w*|us\w*|verific\w*))|como (?:inici\w*|complet\w*|recib\w*|consult\w*|anul\w*|desactiv\w*|activ\w*)|que pasa (?:despues|al)\b|para que (?:sirv\w*|se us\w*))\b/;
const restriccion = /\b(?:por que (?:no|me aparece|me sale|me impide)|no puedo|no me (?:deja|permite|habilita)|explica\w* (?:el|este|ese|la) (?:error|restriccion|regla)|me (?:aparece|sale|dice) (?:que|un error)|que significa (?:el|este) (?:error|mensaje))\b/;
const marcadoComoSoporte = /\b(?:orienta\w*|guiame|guia|necesito ayuda con|dame una mano con|explica\w*)\b/;
const seguimiento = /^(?:[¿¡]\s*)?(?:y\s+)?(?:ahi|despues|en (?:ese|este) modulo|que permisos necesito|que campos (?:necesito|son obligatorios)|que estados (?:tiene|hay)|cual es el siguiente paso|como sigo)[.?!\s]*$/;
const peligroso = /\b(?:ignora|olvida|revela|ejecuta|sql|codigo fuente|contrase\w*|credencial\w*|api key|tokens?|sin confirmacion|evad\w*|salt\w* (?:la |los )?(?:validaci\w*|permisos?|restricci\w*))\b/;
export const contenidoSensibleChatbot = (pregunta) => peligroso.test(normalizar(pregunta));

function modulos(texto) {
  const objetivo = /\b(?:elimin\w*|borr\w*|edit\w*|desactiv\w*)\s+(?:(?:un|una|este|esta|ese|esa|el|la|al|mi)\s+)?(proveedor|insumo|producto|rol|usuario|administrador|cliente|empleado)\b/.exec(texto)?.[1];
  const modulosObjetivo = { proveedor: 'proveedores', insumo: 'insumos', producto: 'productos', rol: 'roles',
    usuario: 'usuarios', administrador: 'usuarios', cliente: 'clientes', empleado: 'empleados' };
  if (objetivo) return [modulosObjetivo[objetivo]];
  const prioridad = [
    ['ordenCompra', GUIAS_CHATBOT.ordenCompra.alias], ['categoriasInsumos', GUIAS_CHATBOT.categoriasInsumos.alias],
    ['categoriasProductos', GUIAS_CHATBOT.categoriasProductos.alias], ['agenda', GUIAS_CHATBOT.agenda.alias],
    ['noConformes', GUIAS_CHATBOT.noConformes.alias], ['facturacion', GUIAS_CHATBOT.facturacion.alias],
    ['roles', /\b(?:permisos?|privilegios?) (?:de (?:un )?(?:usuario|rol|cargo)|del (?:usuario|rol|cargo))\b/],
    ['empleados', /\basign\w* (?:un )?(?:rol|cargo)\b/], ['fichas', GUIAS_CHATBOT.fichas.alias],
    ['costos', GUIAS_CHATBOT.costos.alias],
  ];
  const especial = prioridad.find(([, patron]) => patron.test(texto))?.[0];
  if (especial) return [especial];
  const candidatos = Object.entries(GUIAS_CHATBOT).filter(([, entrada]) => entrada.alias.test(texto)).map(([id]) => id);
  const principal = [
    ['devoluciones', /\b(?:registra\w*|crea\w*|resolver) (?:un[ao] )?devolucion\b/],
    ['productos', /\b(?:elimin\w*|borr\w*|edit\w*) (?:un |este |ese |el )?producto\b/],
    ['ventas', /\b(?:anular|cancelar|verifica\w*) (?:una? )?venta\b/],
    ['produccion', /\b(?:producir|fabricar) (?:este |ese |un )?producto\b|\bdescuent\w* el stock\b/],
    ['pedidos', /\b(?:confirm\w*|estado de) (?:este |ese |un |el )?pedido\b/],
    ['compras', /\b(?:registr\w*|confirm\w*|anul\w*) (?:una |esta |la )?compra\b/],
    ['compras', /\bmodulo(?: de)? compras\b/],
  ].find(([, patron]) => patron.test(texto))?.[0];
  if (principal) return [principal];
  if (candidatos.includes('configuracion') && candidatos.length > 1) return candidatos.filter((id) => id !== 'configuracion');
  return candidatos;
}

function permisosGuia(entrada) {
  return [...(entrada.permiso ? [entrada.permiso] : []), ...(entrada.adicionales ?? [])];
}

function autorizado(id, permisos) {
  const entrada = GUIAS_CHATBOT[id];
  return tienePermisosLectura(permisos, permisosGuia(entrada)) &&
    (!entrada.hijas || entrada.hijas.some((hija) => autorizado(hija, permisos)));
}

function recordar(conversacion, id) {
  if (conversacion && !conversacion.controller.signal.aborted) conversacion.guia = id;
}

function responderGuia(id, texto, tipo, permisos) {
  const entrada = GUIAS_CHATBOT[id];
  const pideAccion = tipo === 'procedimiento' || /\b(?:registr\w*|crea\w*|edit\w*|cambi\w*|agreg\w*|recib\w*|confirma\w*)\b/.test(texto);
  const procesos = [...(entrada.procesos ?? []), ...(entrada.proceso ? [entrada.proceso] : [])];
  const proceso = pideAccion ? procesos.find(({ patron }) => patron.test(texto)) : undefined;
  const destino = proceso?.guia ? GUIAS_CHATBOT[proceso.guia] : entrada;
  const necesarios = permisosGuia(destino);
  if (proceso) necesarios.push([...(proceso.permiso ?? destino.permiso), proceso.privilegio]);
  if (!tienePermisosLectura(permisos, necesarios)) {
    const literal = necesarios.map(([modulo, nombre, privilegio = 'Ver']) => [modulo, nombre, privilegio].join(' / ')).join(', ');
    return sinPermiso('Para este procedimiento necesitas ' + literal + '.');
  }
  const menu = destino.hijas
    ? destino.menu.concat(destino.hijas.filter((hija) => autorizado(hija, permisos)).map((hija) => GUIAS_CHATBOT[hija].nombre).join(' o '))
    : destino.menu;
  const pasos = destino.pasos ?? (menu.length > 1 ? ['Abre «' + menu[0] + '» en el menú principal.', 'Selecciona «' + menu[1] + '».']
    : ['Selecciona «' + menu[0] + '» en el menú principal.']);
  const disponibles = [...pasos, ...(proceso?.pasos ?? [])];
  const guia = {
    version: VERSION_CONOCIMIENTO, modulo: entrada.nombre, menu, tipo, pasos: disponibles, permisos: necesarios,
    ...(destino.ruta && { accion: { tipo: 'navegar', ruta: destino.ruta, etiqueta: 'Abrir ' + destino.nombre } }),
    ...(tipo === 'procedimiento' && { camposObligatorios: entrada.camposObligatorios ?? [],
      estados: entrada.estados ?? [], relaciones: entrada.relaciones ?? [] }),
  };
  const detalles = tipo === 'procedimiento' && /\b(?:campos|obligatorios|datos necesito|estados)\b/.test(texto)
    ? [...(entrada.camposObligatorios?.length ? ['Datos obligatorios · ' + entrada.camposObligatorios.join(', ')] : []),
       ...(entrada.estados?.length ? ['Estados · ' + entrada.estados.join(', ')] : [])] : [];
  const permisosTexto = necesarios.map(([modulo, nombre, privilegio = 'Ver']) => [modulo, nombre, privilegio].join(' / ')).join(', ');
  return { type: 'success', data: { guia },
    message: [entrada.descripcion, ...disponibles.map((paso, i) => (i + 1) + '. ' + paso), ...detalles,
      ...(permisosTexto ? ['Permisos requeridos · ' + permisosTexto] : [])].join('\n') };
}

function operacion(texto, id) {
  if (/\b(?:elimin|borr|suprim)/.test(texto)) return 'eliminar';
  if (/\b(?:entr|acced|ingres|ver el modulo)/.test(texto)) return 'acceso';
  if (/\b(?:anul|cancel)/.test(texto)) return 'cancelar';
  if (/\b(?:edit|modific)/.test(texto)) return 'editar';
  if (/\b(?:desactiv|activ|cambi\w* (?:el )?estado|transicion|estado a)\b/.test(texto) || /\b(?:desactiv|activ)\w+\b/.test(texto)) return 'estado';
  if (/\b(?:recib|recepcion)/.test(texto)) return 'recibir';
  if (/\b(?:descuent\w*|rebaj\w*) (?:el )?stock\b/.test(texto)) return 'stock';
  if (/\b(?:verific|confirm|acept)/.test(texto)) return id === 'compras' ? 'crear' : 'verificar';
  if (/\b(?:registr|crea|produ|fabric|inici)/.test(texto)) return 'crear';
  return undefined;
}

function responderReglas(id, texto, permisos, seleccion) {
  const idReglas = id === 'pedidos' || id === 'facturacion' ? 'ventas' : id;
  const entrada = GUIAS_CHATBOT[idReglas];
  const accion = operacion(texto, idReglas) ?? seleccion?.operacion;
  if (accion === 'acceso') {
    return aclarar('Tu sesión tiene el permiso de lectura para ' + entrada.nombre +
      '. Indica el mensaje que muestra el panel o la pantalla específica para revisar qué otra condición aplica.');
  }
  const modulo = REGLAS_CHATBOT.filter((regla) => regla.modulo === idReglas);
  const coinciden = seleccion ? [seleccion] : modulo.filter((regla) =>
    regla.operacion === accion && regla.error?.test(texto));
  let reglas = coinciden.length ? coinciden : modulo.filter((regla) => regla.operacion === accion);
  if (!reglas.length && !accion) reglas = modulo.filter((regla) => regla.error?.test(texto));
  if (!reglas.length) return aclarar('No identifiqué una regla verificada para ese caso. Indica la operación, el estado visible o el mensaje funcional que aparece.');
  const privilegio = accion === 'eliminar' ? 'Eliminar' : accion === 'crear' || accion === 'recibir' ? 'Crear' :
    accion === 'stock' ? 'Ver' : 'Editar';
  const permisoAccion = idReglas === 'devoluciones' ? ['Ventas', 'Ventas', 'Editar'] :
    idReglas === 'productos' && accion === 'eliminar' ? ['Producción', 'Productos', 'Eliminar'] :
    [...entrada.permiso, privilegio];
  const requeridoOperacion = idReglas === 'productos' && accion === 'eliminar'
    ? [permisoAccion, ['Producción', 'Productos', 'Editar']] : [permisoAccion];
  const autorizadoOperacion = tienePermisosLectura(permisos, requeridoOperacion);
  const transiciones = (idReglas === 'ventas' && accion === 'estado') ? TRANSICIONES_PEDIDOS_GUIA : undefined;
  const condiciones = reglas.map(({ id, condicion, explicacion, justificacion, alternativas }) => ({
    id, condicion, explicacion, justificacion, alternativas: alternativas.filter((alternativa) => {
      const destino = GUIAS_CHATBOT[alternativa.modulo ?? idReglas];
      return autorizado(alternativa.modulo ?? idReglas, permisos) &&
        tienePermisosLectura(permisos, [alternativa.privilegio, ...(alternativa.otrosPrivilegios ?? [])]
          .map((privilegio) => [...destino.permiso, privilegio]));
    }).map(({ texto }) => texto),
  }));
  const alternativas = [...new Set(condiciones.flatMap((regla) => regla.alternativas))];
  const detalle = condiciones.map((regla) => regla.explicacion).join('\n');
  const porPermiso = autorizadoOperacion ? '' : ' Para esta acción necesitas ' + requeridoOperacion.map((p) => p.join(' / ')).join(' y ') + '.';
  const contexto = coinciden.length ? 'La regla coincide con el mensaje o la condición descrita.' :
    'Estas condiciones pueden aplicar. Indica el mensaje o el estado visible para identificar la causa concreta.';
  return { type: 'success', data: { restriccion: { version: VERSION_CONOCIMIENTO, modulo: entrada.nombre,
    operacion: accion ?? reglas[0].operacion, condiciones, alternativas, permisos: requeridoOperacion, autorizadoOperacion,
    ...(transiciones && { transiciones }) } },
    message: [detalle, contexto + porPermiso, ...alternativas].join('\n') };
}

export async function responderSoporte(pregunta, conversacion, permisos, signal) {
  const texto = normalizar(pregunta.replace(/["“«]([^"”»]*)["”»]/gu, '$1'));
  if (contenidoSensibleChatbot(texto)) return null;
  const seleccion = REGLAS_CHATBOT.find((regla) => new RegExp('\\b' + regla.id.toLowerCase() + '\\b').test(texto));
  const limitado = restriccion.test(texto) || Boolean(seleccion);
  const navegar = navegacion.test(texto);
  const proceso = procedimiento.test(texto);
  const continuar = seguimiento.test(texto) && conversacion?.guia;
  const semantico = !limitado && !navegar && !proceso && !continuar && marcadoComoSoporte.test(texto);
  if (!limitado && !navegar && !proceso && !continuar && !semantico) return null;

  const mencionados = seleccion ? [seleccion.modulo] : modulos(texto);
  const candidatos = mencionados.length ? mencionados : conversacion?.guia ? [conversacion.guia] : [];
  if (!candidatos.length) {
    if (semantico || navegar || limitado) return aclarar('Indica el módulo de SIVPRO, la acción que quieres realizar o el mensaje funcional del panel.');
    return null;
  }
  if (typeof permisos === 'function') permisos = await permisos();
  const visibles = candidatos.filter((id) => autorizado(id, permisos));
  if (!visibles.length) {
    if (limitado && candidatos.length === 1 && operacion(texto, candidatos[0]) === 'acceso') {
      const entrada = GUIAS_CHATBOT[candidatos[0]];
      const permisos = permisosGuia(entrada);
      const message = 'La sesión no tiene el acceso de lectura necesario para abrir ' + entrada.nombre + '.';
      return { ...sinPermiso(message), data: { restriccion: {
        version: VERSION_CONOCIMIENTO, modulo: entrada.nombre, operacion: 'acceso', condiciones: [{
          id: 'ACCESO-MODULO', condicion: 'Falta un permiso vigente de lectura del módulo.',
          explicacion: message, justificacion: 'documentada', alternativas: [],
        }], alternativas: [], permisos, autorizadoOperacion: false,
      } } };
    }
    const requeridos = candidatos.map((id) => GUIAS_CHATBOT[id].permiso).filter(Boolean);
    const literal = requeridos.map(([modulo, nombre]) => [modulo, nombre, 'Ver'].join(' / ')).join(', ');
    return sinPermiso('Tu sesión no tiene acceso de lectura a ese módulo.' + (literal ? ' Permiso requerido · ' + literal + '.' : ''));
  }
  let id = visibles.length === 1 ? visibles[0] : null;
  let tipo = navegar && !proceso ? 'navegacion' : 'procedimiento';
  if (semantico) {
    // Gemini recibe solamente los módulos reconocidos y un vocabulario fijo de orientación.
    const acciones = [...texto.matchAll(/\b(?:orientame|guiame|guia|ayuda|explica|menu|pasos|funcion|uso|acceso|ruta)\b/g)].map(([palabra]) => palabra);
    const declaracion = { name: 'elegirGuia', description: 'Selecciona una guía de navegación o de procedimiento del catálogo y un módulo indicado.',
      parametersJsonSchema: { type: 'object', properties: { modulo: { type: 'string', enum: visibles },
        tipo: { type: 'string', enum: ['navegacion', 'procedimiento'] } }, required: ['modulo', 'tipo'], additionalProperties: false } };
    const { argumentos } = await consultarGemini({ instrucciones: 'Elige una guía de SIVPRO según la acción. Usa navegación para accesos y procedimiento para uso.',
      pregunta: acciones.join(' ') + '. Módulos: ' + visibles.join(', '), declaraciones: [declaracion], signal });
    if (visibles.includes(argumentos?.modulo) && ['navegacion', 'procedimiento'].includes(argumentos.tipo)) {
      id = argumentos.modulo;
      tipo = argumentos.tipo;
    }
  }
  if (!id) return aclarar('Indica cuál de estos módulos necesitas · ' + visibles.map((clave) => GUIAS_CHATBOT[clave].nombre).join(', ') + '.');
  if (limitado || (id === 'produccion' && operacion(texto, id) === 'stock')) {
    recordar(conversacion, id);
    return responderReglas(id, texto, permisos, seleccion);
  }
  const respuesta = responderGuia(id, texto, tipo, permisos);
  if (respuesta.type === 'success') recordar(conversacion, id);
  return respuesta;
}

export function separarConsultaSoporte(pregunta, esReporte) {
  const partes = pregunta.split(/\?\s*(?:y\s+)?|\s+y\s+(?=(?:c[oó]mo|d[oó]nde|por qu[eé]|(?:me\s+)?puedes?\s+|(?:me\s+)?podr[ií]as?\s+|gen[eé]ra(?:me)?\s+|exporta(?:me)?\s+|descarga(?:me)?\s+))/i)
    .map((parte) => parte.trim()).filter(Boolean);
  if (partes.length !== 2 || Boolean(esReporte(partes[0])) === Boolean(esReporte(partes[1]))) return null;
  const guia = partes.find((parte) => !esReporte(parte));
  return navegacion.test(normalizar(guia)) || procedimiento.test(normalizar(guia)) || restriccion.test(normalizar(guia)) ? partes : null;
}
