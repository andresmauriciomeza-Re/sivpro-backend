// Avisos en tiempo real (SSE). Todo vive en memoria: sirve para una sola
// instancia del backend. El evento NUNCA lleva datos del negocio, solo qué
// recurso cambió; el cliente vuelve a consultarlo con sus propios permisos.
import { EventEmitter } from 'node:events';

export const MAX_CONEXIONES_POR_USUARIO = 5;

// Qué otros recursos quedan desactualizados cuando cambia uno. Es de un solo
// nivel: los relacionados no arrastran a sus propios relacionados.
export const RELACIONES = {
  ventas: ['ordenes-produccion', 'productos', 'insumos', 'productos-no-conformes', 'clientes', 'usuarios'],
  'ordenes-produccion': ['ventas', 'productos', 'insumos', 'productos-no-conformes'],
  compras: ['insumos', 'productos', 'ordenes-compra'],
  // La recepción de una orden crea la compra y mueve el inventario.
  'ordenes-compra': ['compras', 'insumos', 'productos'],
  'productos-no-conformes': ['insumos', 'productos'],
  // Crear un producto insumo crea su ficha y puede crear una preparación.
  insumos: ['productos', 'fichas', 'ordenes-produccion'],
  fichas: ['productos', 'insumos'],
  'parametros-costos': ['productos'],
  'categorias-productos': ['productos'],
  clientes: ['usuarios'],
  usuarios: ['clientes', 'empleados'],
  empleados: ['usuarios', 'clientes'],
};

// Lo único que recibe una sesión con rol Cliente.
const RECURSOS_CLIENTE = new Set(['productos', 'categorias-productos', 'ventas']);

const emisor = new EventEmitter();
emisor.setMaxListeners(0);
// idUsuario -> funciones de cierre, de la conexión más vieja a la más nueva.
const conexiones = new Map();

/** Un cambio puede tocar varios recursos: sale un solo mensaje por recurso. */
export function emitirCambios(cambios) {
  const idsDirectos = new Map();
  for (const { recurso, id = null } of cambios) {
    if (!idsDirectos.has(recurso)) idsDirectos.set(recurso, new Set());
    idsDirectos.get(recurso).add(id == null ? null : String(id));
  }
  // El recurso que cambió conserva su id (si fue uno solo); los relacionados, null.
  const mensajes = new Map(
    [...idsDirectos].map(([recurso, ids]) => [recurso, ids.size === 1 ? [...ids][0] : null])
  );
  for (const recurso of idsDirectos.keys()) {
    for (const relacionado of RELACIONES[recurso] ?? []) {
      if (!mensajes.has(relacionado)) mensajes.set(relacionado, null);
    }
  }
  emisor.emit('cambio', mensajes, Date.now());
}

export function emitirCambio(recurso, id = null) {
  emitirCambios([{ recurso, id }]);
}

/**
 * Registra una respuesta SSE ya abierta y devuelve la función que la quita.
 * `sesion.esCliente` se consulta en cada envío, así puede actualizarse.
 */
export function registrarConexion(idUsuario, res, sesion) {
  const clave = String(idUsuario);
  const enviar = (mensajes, ts) => {
    if (res.writableEnded || res.destroyed) return;
    for (const [recurso, id] of mensajes) {
      if (sesion.esCliente && !RECURSOS_CLIENTE.has(recurso)) continue;
      // A un cliente no se le revelan los ids de ventas (pueden ser de otros).
      const datos = { recurso, id: sesion.esCliente && recurso === 'ventas' ? null : id, ts };
      res.write(`event: cambio\ndata: ${JSON.stringify(datos)}\n\n`);
    }
  };
  const propias = conexiones.get(clave) ?? [];
  conexiones.set(clave, propias);

  const quitar = () => {
    emisor.off('cambio', enviar);
    const posicion = propias.indexOf(cerrar);
    if (posicion === -1) return;
    propias.splice(posicion, 1);
    if (!propias.length) conexiones.delete(clave);
  };
  function cerrar() {
    quitar();
    res.end();
  }

  emisor.on('cambio', enviar);
  propias.push(cerrar);
  if (propias.length > MAX_CONEXIONES_POR_USUARIO) propias[0]();
  return quitar;
}

export function contarConexiones() {
  return emisor.listenerCount('cambio');
}
