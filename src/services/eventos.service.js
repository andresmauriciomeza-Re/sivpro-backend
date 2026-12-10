import { query } from '../config/db.js';
import { accesoEfectivoSql } from './auth.service.js';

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

const LECTURAS = {
  ventas: [['Ventas', 'Ventas']],
  compras: [['Compras', 'Compra']],
  'ordenes-compra': [['Compras', 'Orden de Compra'], ['Compras', 'Compra']],
  proveedores: [['Compras', 'Proveedores'], ['Compras', 'Orden de Compra'], ['Compras', 'Compra']],
  insumos: [['Compras', 'Insumos'], ['Producción', 'Productos'], ['Producción', 'Orden de Producción']],
  fichas: [['Compras', 'Insumos'], ['Producción', 'Productos'], ['Producción', 'Orden de Producción']],
  productos: [['Producción', 'Productos']],
  'categorias-productos': [['Producción', 'Categoría de Producto']],
  'ordenes-produccion': [['Producción', 'Orden de Producción']],
  'productos-no-conformes': [['Producción', 'Producto No Conforme']],
  'parametros-costos': [['Producción', 'Productos']],
  empleados: [['Producción', 'Empleados']],
  clientes: [['Ventas', 'Clientes']],
  usuarios: [['Configuración', 'Usuarios']],
  roles: [['Configuración', 'Roles']],
};
const CATALOGO_PUBLICO = new Set(['productos', 'categorias-productos']);
export const MAX_CONEXIONES_GLOBALES = 150;
const LATIDO_MS = 25_000;
const MAX_IDS_POR_RECURSO = 256;
const ESPERA_LOTE_MS = 200;

// Map<idUsuario, Set<conexion>>. Una única consulta en vuelo para todo el proceso.
const conexiones = new Map();
let total = 0;
let latido;
let despacho;
let enCurso = false;
let pendientes = new Map();
let requiereLatido = false;

export function admiteConexion(idUsuario) {
  return total < MAX_CONEXIONES_GLOBALES &&
    (conexiones.get(String(idUsuario))?.size ?? 0) < MAX_CONEXIONES_POR_USUARIO;
}

export function emitirCambios(cambios) {
  if (!total) return;
  for (const { recurso, id = null } of cambios) {
    if (!Object.hasOwn(LECTURAS, recurso)) continue;
    const ids = pendientes.get(recurso) ?? new Set();
    const numero = Number(id);
    const identificador = Number.isInteger(numero) && numero > 0 && numero <= 2147483647 ? String(numero) : null;
    if (ids.size < MAX_IDS_POR_RECURSO) ids.add(identificador);
    pendientes.set(recurso, ids);
  }
  programarDespacho();
}

export function emitirCambio(recurso, id = null) {
  emitirCambios([{ recurso, id }]);
}

export function emitirNotificacion(idUsuario) {
  const propias = conexiones.get(String(idUsuario));
  if (!propias) return;
  const ts = Date.now();
  for (const conexion of propias) {
    if (!conexion.cerrada) conexion.enviar('cambio', { recurso: 'notificaciones', id: null, ts });
  }
}

function programarDespacho() {
  if (!total || enCurso || despacho || (!pendientes.size && !requiereLatido)) return;
  despacho = setTimeout(() => {
    despacho = undefined;
    void despachar();
  }, ESPERA_LOTE_MS);
  despacho.unref();
}

async function estadosActuales(ids, cambios) {
  const idsDe = recurso => [...(cambios.get(recurso) ?? [])].filter(id => id != null);
  const { rows } = await query(`
    WITH ${accesoEfectivoSql({ filtroCuentas: 'AND u.id_usuario = ANY($1)', parametroSuper: '$4' })},
    lecturas AS (
      SELECT a.id_usuario, jsonb_agg(DISTINCT jsonb_build_array(p.modulo, p.nombre)) AS permisos
      FROM asignaciones a
      JOIN tb_roles_permiso rp ON rp.id_rol = a.id_rol
      JOIN tb_permisos p ON p.id_permiso = rp.id_permiso AND p.estado
      JOIN tb_privilegio pr ON pr.id_privilegio = rp.id_privilegio AND pr.nombre = 'Ver'
      GROUP BY a.id_usuario
    ), propietarios AS (
      SELECT c.id_usuario
      FROM tb_venta v
      JOIN tb_cliente c ON c.id_cliente = v.id_cliente AND c.estado
      WHERE c.id_usuario = ANY($1) AND (
        v.id_venta = ANY($2::int[]) OR v.id_venta IN (
          SELECT id_venta FROM tb_orden_produccion WHERE id_orden_produccion = ANY($3::int[])
        )
      )
      GROUP BY c.id_usuario
    )
    SELECT c.id_usuario, c.token_version, r.nombre AS rol, l.permisos,
           (p.id_usuario IS NOT NULL) AS pedido_propio
    FROM cuentas c
    LEFT JOIN tb_roles r ON r.id_rol = c.id_rol_efectivo
    LEFT JOIN lecturas l ON l.id_usuario = c.id_usuario
    LEFT JOIN propietarios p ON p.id_usuario = c.id_usuario
  `, [ids, idsDe('ventas'), idsDe('ordenes-produccion'), String(process.env.SUPER_ADMIN_ID || '').trim()]);
  return new Map(rows.map(cuenta => [String(cuenta.id_usuario), cuenta]));
}

function distribuir(conexion, cuenta, cambios, mensajes, ts, enviarLatido) {
  if (conexion.cerrada) return;
  if (!cuenta || Number(cuenta.token_version) !== conexion.version || Date.now() >= conexion.expira) {
    conexion.cerrar(true);
    return;
  }

  if (['roles', 'empleados', 'usuarios'].some(recurso => cambios.has(recurso))) {
    conexion.enviar('cambio', { recurso: 'permisos', id: null, ts });
  }

  const esCliente = [cuenta.rol, conexion.rolInicial]
    .some(rol => String(rol ?? '').trim().toLowerCase() === 'cliente');
  const permisos = new Set((cuenta.permisos ?? []).map(permiso => JSON.stringify(permiso)));
  if (cuenta.pedido_propio && !mensajes.has('ventas')) {
    conexion.enviar('cambio', { recurso: 'ventas', id: null, ts });
  }
  for (const [recurso, id] of mensajes) {
    const lectura = !esCliente && LECTURAS[recurso].some(permiso => permisos.has(JSON.stringify(permiso)));
    const publico = CATALOGO_PUBLICO.has(recurso) && cambios.has(recurso);
    if (lectura || publico || (recurso === 'ventas' && cuenta.pedido_propio)) {
      conexion.enviar('cambio', { recurso, id: lectura ? id : null, ts });
    }
  }
  if (enviarLatido) conexion.escribir(': ping\n\n');
}

async function despachar() {
  enCurso = true;
  const cambios = pendientes;
  pendientes = new Map();
  const enviarLatido = requiereLatido;
  requiereLatido = false;
  const destinos = [...conexiones].map(([id, propias]) => [id, [...propias]]);
  try {
    const cuentas = await estadosActuales(destinos.map(([id]) => id), cambios);
    const mensajes = new Map([...cambios].map(([r, ids]) => [r, ids.size === 1 ? [...ids][0] : null]));
    for (const recurso of cambios.keys()) {
      for (const relacionado of RELACIONES[recurso] ?? []) {
        if (!mensajes.has(relacionado)) mensajes.set(relacionado, null);
      }
    }
    const ts = Date.now();
    for (const [id, propias] of destinos) {
      for (const conexion of propias) distribuir(conexion, cuentas.get(id), cambios, mensajes, ts, enviarLatido);
    }
  } catch {
    // Si PostgreSQL falla no se usa una autorización anterior.
  } finally {
    enCurso = false;
    programarDespacho();
  }
}

export function registrarConexion(idUsuario, res, { version, expira, rolInicial }) {
  const clave = String(idUsuario);
  const propias = conexiones.get(clave) ?? new Set();
  const conexion = { version, expira, rolInicial, cerrada: false };
  let plazo;
  function quitar() {
    if (conexion.cerrada) return;
    conexion.cerrada = true;
    clearTimeout(plazo);
    propias.delete(conexion);
    if (!propias.size) conexiones.delete(clave);
    total -= 1;
    if (!total) {
      clearInterval(latido);
      clearTimeout(despacho);
      latido = despacho = undefined;
      pendientes.clear();
      requiereLatido = false;
    }
  }
  conexion.cerrar = (sesionCerrada = false) => {
    if (conexion.cerrada) return;
    quitar();
    if (!res.destroyed && !res.writableEnded) {
      res.end(sesionCerrada ? 'event: sesion-cerrada\ndata: {}\n\n' : undefined);
    }
  };
  conexion.escribir = (texto) => {
    if (conexion.cerrada || res.destroyed || res.writableEnded) return;
    if (res.write(texto) === false) {
      quitar();
      res.destroy();
    }
  };
  conexion.enviar = (evento, datos) => conexion.escribir(`event: ${evento}\ndata: ${JSON.stringify(datos)}\n\n`);

  function programarExpiracion() {
    const restante = expira - Date.now();
    if (restante <= 0) return conexion.cerrar(true);
    plazo = setTimeout(programarExpiracion, Math.min(restante, 2_147_483_647));
    plazo.unref();
  }

  propias.add(conexion);
  conexiones.set(clave, propias);
  total += 1;
  if (propias.size > MAX_CONEXIONES_POR_USUARIO) propias.values().next().value.cerrar();
  res.once('close', quitar);
  programarExpiracion();
  if (!latido && total) {
    latido = setInterval(() => {
      requiereLatido = true;
      programarDespacho();
    }, LATIDO_MS);
    latido.unref();
  }
  conexion.enviar('conectado', { ts: Date.now() });
  return quitar;
}

export function contarConexiones() {
  return total;
}
