import { randomUUID } from 'node:crypto';
import express from 'express';
import cors from 'cors';
import AppError from './errors/AppError.js';
import healthRouter from './routes/health.routes.js';
import authRouter from './routes/auth.routes.js';
import uploadsRouter from './routes/uploads.routes.js';
import recuperacionRouter from './routes/recuperacion.routes.js';
import activacionRouter from './routes/activacion.routes.js';
import usuariosRouter from './routes/usuarios.routes.js';
import empleadosRouter from './routes/empleados.routes.js';
import rolesRouter from './routes/roles.routes.js';
import productosRouter from './routes/productos.routes.js';
import categoriasProductosRouter from './routes/categoriasProductos.routes.js';
import ventasRouter from './routes/ventas.routes.js';
import insumosRouter from './routes/insumos.routes.js';
import fichasRouter from './routes/fichas.routes.js';
import ordenesProduccionRouter from './routes/ordenesProduccion.routes.js';
import productosNoConformesRouter from './routes/productosNoConformes.routes.js';
import proveedoresRouter from './routes/proveedores.routes.js';
import ordenesCompraRouter from './routes/ordenesCompra.routes.js';
import comprasRouter from './routes/compras.routes.js';
import parametrosCostosRouter from './routes/parametrosCostos.routes.js';
import eventosRouter from './routes/eventos.routes.js';
import notificacionesWebRouter from './routes/notificacionesWeb.routes.js';
import chatbotRouter from './routes/chatbot.routes.js';
import { limitarTiempoChatbot } from './controllers/chatbot.controller.js';
import { emitirCambios } from './services/eventos.service.js';
import { notificarInsumosCriticosPush } from './services/notificacionesPush.service.js';
import { notificarInsumosCriticosWeb } from './services/notificacionesWeb.service.js';

const app = express();

function obtenerOrigenesPermitidos(valor) {
  return (valor || '')
    .split(',')
    .map((origen) => origen.trim().replace(/\/$/, ''))
    .filter((origen) => origen.length > 0);
}

const ORIGENES_PERMITIDOS = obtenerOrigenesPermitidos(process.env.FRONTEND_URL);

if (process.env.NODE_ENV === 'production') {
  app.set('trust proxy', 1);
}

app.use(
  cors({
    exposedHeaders: ['X-Request-Id'],
    origin: (origen, callback) => {
      const normalizado =
        typeof origen === 'string' ? origen.trim().replace(/\/$/, '') : '';
      callback(null, !origen || ORIGENES_PERMITIDOS.includes(normalizado));
    },
  })
);
app.post(['/api/chatbot/consulta', '/api/chatbot/pedidos/propuestas'], limitarTiempoChatbot);
app.all('/api/chatbot/conversaciones/:conversationId/propuestas/:id/confirmacion', limitarTiempoChatbot);
app.delete('/api/chatbot/conversaciones/:conversationId/propuestas/:id', limitarTiempoChatbot);
app.get('/api/chatbot/reportes/:id', limitarTiempoChatbot);
app.use((req, res, next) => {
  res.setHeader('X-Request-Id', randomUUID());
  next();
});
app.use(express.json());

// Avisos en tiempo real: primer segmento de la ruta -> recurso anunciado. Lo que
// no está aquí (uploads, eventos, auth...) no emite.
const RECURSOS_CON_AVISO = new Map(
  [
    'ventas', 'ordenes-produccion', 'insumos', 'productos', 'categorias-productos',
    'compras', 'ordenes-compra', 'proveedores', 'clientes', 'usuarios', 'empleados',
    'roles', 'fichas', 'productos-no-conformes', 'parametros-costos',
  ].map((recurso) => [recurso, recurso])
);
RECURSOS_CON_AVISO.set('devoluciones', 'ventas');
const RECURSOS_QUE_PUEDEN_CAMBIAR_STOCK = new Set([
  'insumos',
  'ventas',
  'compras',
  'ordenes-produccion',
  'productos-no-conformes',
]);

function recursoModificado(ruta) {
  const [primero = '', segundo, tercero, cuarto] = ruta.toLowerCase().split('/').filter(Boolean);
  // De /auth solo la edición del propio perfil cambia datos que otros ven.
  if (primero === 'auth') {
    const cambiaPerfil = segundo === 'perfil' && (!tercero || (tercero === 'correo' && cuarto === 'confirmar'));
    return cambiaPerfil ? { recurso: 'usuarios', id: null } : null;
  }
  if (primero === 'ventas' && tercero === 'tirilla') return null;
  const recurso = RECURSOS_CON_AVISO.get(primero);
  if (!recurso) return null;
  // En estas rutas el :id es el documento de la persona (dato personal), y en
  // devoluciones es el de la devolución, no el de la venta: no se envía.
  const omitirId =
    ['usuarios', 'clientes', 'devoluciones'].includes(primero) ||
    tercero === 'reenviar-invitacion';
  return { recurso, id: !omitirId && /^\d+$/.test(segundo ?? '') ? segundo : null };
}

app.use('/api', (req, res, next) => {
  if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
    const cambio = recursoModificado(req.path);
    if (cambio) {
      res.on('finish', () => {
        if (res.statusCode < 200 || res.statusCode >= 300) return;
        if (!res.locals?.omitirEvento) {
          const ventas = res.locals?.ventasParaEventos;
          emitirCambios(ventas?.length ? ventas.map(id => ({ recurso: 'ventas', id })) : [cambio]);
        }
        const recurso = req.path.toLowerCase().split('/').filter(Boolean)[0];
        if (RECURSOS_QUE_PUEDEN_CAMBIAR_STOCK.has(recurso)) {
          void notificarInsumosCriticosPush();
          void notificarInsumosCriticosWeb();
        }
      });
    }
  }
  next();
});

app.use('/api', healthRouter);
app.use('/api', authRouter);
app.use('/api', uploadsRouter);
app.use('/api', recuperacionRouter);
app.use('/api', activacionRouter);
app.use('/api', usuariosRouter);
app.use('/api', empleadosRouter);
app.use('/api', rolesRouter);
app.use('/api', productosRouter);
app.use('/api', categoriasProductosRouter);
app.use('/api', ventasRouter);
app.use('/api', insumosRouter);
app.use('/api', fichasRouter);
app.use('/api', ordenesProduccionRouter);
app.use('/api', productosNoConformesRouter);
app.use('/api', proveedoresRouter);
app.use('/api', ordenesCompraRouter);
app.use('/api', comprasRouter);
app.use('/api', parametrosCostosRouter);
app.use('/api', notificacionesWebRouter);
app.use('/api', eventosRouter);
app.use('/api', chatbotRouter);

app.use((req, res) => {
  res.status(404).json({
    error: {
      message: 'Ruta no encontrada.',
      statusCode: 404,
    },
  });
});

app.use((err, req, res, next) => {
  if (res.destroyed || req.signalChatbot?.aborted) return;
  if (res.headersSent) return next(err);

  if (err instanceof AppError) {
    if (err.statusCode >= 500 && req.path.startsWith('/api/auth/')) {
      console.error('Servicio de autenticación no disponible', {
        requestId: res.getHeader('X-Request-Id'),
        codigo: /^[A-Z][A-Z0-9_]{2,47}$/.test(err.code ?? '') ? err.code : 'AUTENTICACION_NO_DISPONIBLE',
      });
    }
    return res.status(err.statusCode).json({
      error: {
        message: err.message,
        statusCode: err.statusCode,
        ...(err.code ? { code: err.code } : {}),
      },
    });
  }

  if (err.name === 'MulterError') {
    const statusCode = err.code === 'LIMIT_FILE_SIZE' ? 413 : 400;
    const message =
      err.code === 'LIMIT_FILE_SIZE'
        ? 'El archivo supera el máximo permitido de 5 MB.'
        : 'Error al procesar el archivo enviado.';

    return res.status(statusCode).json({
      error: {
        message,
        statusCode,
      },
    });
  }

  if (err.type === 'entity.parse.failed' || err.type === 'entity.too.large') {
    const statusCode = err.type === 'entity.too.large' ? 413 : 400;
    const message = statusCode === 413
      ? 'El cuerpo de la petición supera el tamaño permitido.'
      : 'El cuerpo de la petición no es un JSON válido.';
    return res.status(statusCode).json({
      ...(req.signalChatbot && { type: 'error', message }),
      error: { message, statusCode },
    });
  }

  console.error('Error interno del servidor', {
    requestId: res.getHeader('X-Request-Id'),
    codigo: /^[0-9A-Z]{5}$/.test(err?.code ?? '') ? err.code : 'ERROR_INTERNO',
  });
  res.status(500).json({
    error: {
      message: 'Error interno del servidor.',
      statusCode: 500,
    },
  });
});

export default app;
