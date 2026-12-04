# Cobertura de consultas del asistente

El acceso a cada herramienta exige JWT activo, rol Administrador y Ventas / Ventas / Ver. La columna de permisos enumera los permisos Ver relevantes de cada lectura. Una herramienta compuesta verifica todos los permisos de la proyección solicitada. Los filtros internos se derivan de la pregunta y del contexto de sesión. Las aplicaciones cliente siguen enviando `question` y `conversationId`.

| Área | Herramientas | Filtros y resultados | Permisos |
| --- | --- | --- | --- |
| Ventas | `consultarVentas`, `resumirVentas`, `listarVentas`, `serieVentas` | Periodos relativos, intervalos inclusivos, dos intervalos para comparar, promedio opcional, estados, recuentos e indicador bruto COP. Serie diaria de hasta 31 días. | Ventas / Ventas |
| Ventas y productos | `productosVendidos`, `historialProducto` | Ventas completadas, unidades, ranking por producto y tamaño, orden ascendente opcional, historial de líneas, producto y cliente opcionales según herramienta. Los productos que pidió un cliente incluyen sus pedidos vigentes sin anular. El ranking ascendente usa productos con ventas. | Ventas / Ventas y Producción / Productos. Añade Ventas / Clientes al filtrar por cliente. |
| Pagos | `metodosPagoVentas`, `pagosPendientes`, `consultarPagos` | Método, estado, importe confirmado o faltante registrado, periodo y número de venta. La agrupación por método usa la fecha del pago registrado; los listados usan la fecha de venta. | Ventas / Ventas |
| Pedidos | `consultarPedidos`, `listarPedidos`, `detallarPedido` | Conteos de pendientes, fecha, estado, número, valor, recogida, selección previa y líneas de productos con cantidad. | Ventas / Ventas; Ventas / Clientes para nombre o filtro de cliente; Producción / Productos para las líneas. |
| Clientes | `consultarClientes`, `listarPedidos`, `productosVendidos` | Nombre, estado, frecuencia de pedidos sin anular, pedidos pendientes, historial y productos comprados. | Ventas / Clientes y permisos de Ventas / Ventas y Producción / Productos según consulta. |
| Compras | `resumirCompras`, `listarCompras`, `consultarInsumosComprados` | Periodo, estado, compra específica, historial por proveedor o por insumo, última compra, costos, detalle y suma de cantidades agrupadas por medida de compra y unidad base cuando conste. Los totales usan compras recibidas. | Compras / Compra; Compras / Insumos para líneas de insumos; Compras / Proveedores para filtrar o proyectar proveedor. |
| Órdenes de compra | `consultarOrdenesCompra` | Periodo, proveedor, total y estado actual de la vista de órdenes. | Compras / Orden de Compra; Compras / Proveedores al filtrar o proyectar proveedor. |
| Proveedores | `consultarProveedores`, `proveedoresInsumo`, `consultarInsumosComprados` | Nombre, estado, nombre comercial, compras recibidas del insumo y último suministro. El vínculo proviene de compras recibidas. | Compras / Proveedores; Compras / Compra e Insumos para cruces. |
| Insumos | `consultarInsumos`, `categoriasInsumos`, `consultarPresentaciones` | Búsqueda por nombre, stock, mínimo, unidad y categoría. Modos listado, agotados, en o debajo del mínimo, debajo del mínimo y disponibles. Presentaciones con equivalencias a unidad base. | Compras / Insumos |
| Productos y categorías | `consultarProductos` | Nombre, estado registrado, precios, categoría, stock, partes y disponibilidad derivada de partes. Listado de categorías y su estado. | Producción / Productos; Producción / Categoría de Producto para listar categorías. |
| Producción | `consultarProduccion`, `detallarProduccion`, `produccionPedido` | Estado, fecha solicitada, hora programada, orden, tipo de proceso, cantidades estimadas y reales, tamaño, unidad, requerimientos guardados y vínculo de pedido. | Producción / Orden de Producción; añade Productos o Compras / Insumos para detalles; añade Ventas / Ventas para pedido. |
| Insumos de producción | `consultarInsumosProduccion` | Orden o periodo, descuento original documentado o comparación de requerimientos registrados con stock actual y unidad coincidente. Los pedidos vinculados a calentamiento usan existencias de producto. | Producción / Orden de Producción y Compras / Insumos; Ventas / Ventas para pedido. |
| Fichas y costos | `consultarFichas`, `consultarCostosProduccion` | Ficha vigente, componentes y rendimiento de catálogo; mano de obra, gas y margen configurado. | Producción / Productos; para fichas, además Orden de Producción y Compras / Insumos. |
| Empleados y no conformidades | `consultarEmpleados`, `consultarNoConformes` | Conteo de empleados por estado; registros de no conformidad por periodo, cantidad, estado y unidad. | Producción / Empleados o Producto No Conforme, respectivamente. |
| Devoluciones | `consultarDevoluciones` | Periodo, estado, venta relacionada, productos, unidades y motivos de catálogo. En un filtro por producto se omite el importe global de la devolución. | Ventas / Ventas y Producción / Productos. |
| Configuración | `consultarUsuarios`, `consultarRoles`, `consultarPermisos` | Conteos de usuarios por rol y estado, catálogo de roles, permisos y privilegios asignados. | Configuración / Usuarios o Configuración / Roles, respectivamente. |

## Argumentos y resultados

- `desde` y `hasta` usan YYYY-MM-DD local y son inclusivos. Cada intervalo admite hasta 367 días. Las comparaciones aceptan `desde2` y `hasta2` con el mismo límite. `consultarVentas` conserva `periodo` con `hoy`, `ayer`, `semana` y `mes`; el resumen cubre el año y los intervalos personalizados.
- `id` representa un identificador entero positivo del módulo, `ids` una selección previa de hasta 20 registros y `limite` de 1 a 20 filas. Los nombres interrogados se resuelven localmente y los estados se validan contra el catálogo de la operación.
- `nombre`, `insumo`, `cliente` y `producto` representan filtros nominales. Las coincidencias exactas tienen prioridad. Una coincidencia parcial única puede resolverse directamente. Los nombres cercanos y los homónimos requieren selección. La normalización no mantiene un catálogo de alias comerciales, salvo el nombre comercial registrado del proveedor.
- Gemini recibe un esquema JSON de filtros acotados, como `modo`, `estado`, `limite` y selectores booleanos. El servidor aporta nombres, IDs y fechas a partir de la pregunta o de referencias vigentes. Las respuestas se forman con filas, indicadores y mensajes del backend.
- `success` incluye ceros registrados. `empty` indica falta de resultados y puede incluir `reason: entidad_no_encontrada` para una búsqueda nominal. `clarification` puede incluir hasta cinco alternativas. El HTTP 403 distingue permisos insuficientes; HTTP 503 y 504 distinguen dependencias y plazos.

## Límites de los datos

El consumo documentado corresponde al descuento original. Las filas históricas anteriores a la captura del JSON, los ajustes posteriores, las cancelaciones y las devoluciones de sobrantes requieren sus registros propios para calcular consumo neto. La comparación de existencias usa requerimientos guardados con ID de insumo, cantidades verificables y unidades iguales. El estado de pedidos y ventas usa los valores registrados por el negocio. El historial de precios por insumo se lee de líneas de compra recibidas. Los módulos técnicos de autenticación, recuperación, activación, archivos, salud y eventos no aportan información empresarial al catálogo. El asistente expone agregados de personal y configuración.


## Excel y soporte funcional

El Excel cubre las 35 herramientas de lectura vigentes de la tabla anterior. `chatbotReportes.service.js` define la proyección de columnas de cada herramienta. Los listados aplican los permisos de la lectura, `Descargar Excel` donde existe en el catálogo de roles y el permiso de Devoluciones cuando corresponde. Empleados se exporta por estado. Usuarios se exporta por rol y estado. Roles y permisos exportan las asignaciones publicadas. Las consultas agregadas conservan sus indicadores y comparaciones. El archivo excluye credenciales, correos, documentos y campos ajenos a las proyecciones de lectura.

El libro usa ExcelJS 4.4.0, MIT, con `uuid` 11.1.1 y `tmp` 0.2.7 resueltos en el lockfile. Se usa el modelo documental en memoria, con cadenas tipadas como texto, sin fórmulas, macros, imágenes, entrada de archivos ni renderizado de rutas externas. Se conservan las fechas, cantidades, valores COP y unidades. La tabla principal tiene encabezado institucional, filtros y encabezado fijo cuando contiene filas. Las columnas de texto se acotan a 300 caracteres y las listas en una celda a 20 elementos. El total de filas exportadas, cuando se incluye, corresponde solo a esas filas. Los indicadores de consulta mantienen su alcance original.

### Guía verificada en el frontend

En el clon local `descarga_zip`, revisión `44942e3`, se contrastaron `AppRoutes.tsx`, `shared/utils/navigation.ts`, `App.tsx` y los componentes de cada módulo. Las fuentes de frontend y sus servicios se registran por entrada en `src/services/chatbotGuias.catalogo.js`.

| Área | Navegación y alcance |
| --- | --- |
| Dashboard | Menú Dashboard. Acceso de lectura del Dashboard. |
| Compras | Compra, Orden de Compra, Proveedores e Insumos. Pasos para anotar una factura, crear una orden, gestionar estado de proveedor y agregar insumo. Categoría es un filtro y un campo del formulario de Insumos. |
| Producción | Empleados, Categoría Productos, Productos, Orden de Producción y Productos no conformes. Se explica la programación desde la orden, la ficha dentro de Productos y Costos de preparación dentro de la orden. |
| Ventas | Clientes, Ventas y Devoluciones. Pedidos, verificación de pago y comprobantes se orientan desde Ventas. El registro inicial de una devolución parte de una venta Completado. |
| Configuración | Roles y Usuarios. Los privilegios se gestionan en Roles y la asignación de cargos se orienta desde Empleados. Configuración es un grupo del menú. |

El catálogo publica destinos de panel verificados. Pantallas antiguas sin entrada vigente en el menú, una facturación fiscal independiente, accesos por ID y otras variantes de procesos fuera de la matriz quedan fuera de las acciones verificadas de navegación.

### Reglas empresariales

`src/services/chatbotReglas.catalogo.js` versiona condiciones y operaciones de Usuarios, Roles, Proveedores, Insumos, Categorías de Productos, Productos, Fichas, Compra, Orden de Compra, Producción, Ventas, Devoluciones, Clientes, Empleados y Productos no conformes. Para cada regla conserva ID, condición, explicación, motivo técnico, motivo empresarial cuando está respaldado, fuente y alternativas sujetas a permisos. Los servicios, validadores, rutas y restricciones disponibles en migraciones respaldan el catálogo. Una regla general o un mensaje funcional no establece el estado de un registro específico.

En `usuarios.service.js`, `eliminarUsuario` comprueba primero si es la propia cuenta. Si existe el objetivo, comprueba la coincidencia con `SUPER_ADMIN_ID` cuando está configurado y exige que la cuenta esté activa. Luego protege al último administrador activo, considerando rol directo o contratación vigente. Para las demás cuentas permitidas, las ventas o contrataciones asociadas cambian el resultado a desactivación con conservación del historial. El acceso a esta operación requiere `Configuración / Usuarios / Eliminar`. El catálogo nunca devuelve el valor configurado ni datos de una cuenta específica.

## Verificación local

La ampliación se verificó con 283 pruebas aprobadas, sin omisiones, usando PostgreSQL 18 aislado para los dos fixtures de lectura y confirmación. Los 39 turnos HTTP de lectura registraron una mediana de 20 ms y un máximo de 255 ms. En la prueba de 250 filas con lectura simulada, interpretar y generar el libro tomó 182 ms. La selección de herramientas de Gemini se verificó con respuestas simuladas. La cobertura de interfaz se comprobó en el código del frontend de referencia.

La auditoría de npm mantuvo cuatro entradas de dependencias previas, dos altas y dos moderadas, en body-parser, multer, nodemailer y qs. El override de uuid eliminó la alerta transitiva detectada al instalar ExcelJS. La generación usa exclusivamente el escritor documental de salida y datos escalares proyectados por el backend.

La línea base del checkout ejecutó 260 pruebas, con 259 aprobadas y una integración omitida por falta de un clúster aislado activo. Las nuevas verificaciones trabajan con datos sintéticos en `127.0.0.1:55439`. La ejecución de Gemini real para lecturas usa `SIVPRO_CHATBOT_LECTURA_GEMINI_REAL=1` y el modelo configurado por el entorno. La suite de pruebas simuladas conserva las validaciones del contrato del proveedor.

La suite completa aprobó 272 pruebas, incluidas las integraciones de confirmación, recuperación tras reinicio, concurrencia, rollback y lectura sobre PostgreSQL local. En 36 turnos HTTP con datos sintéticos, la mediana fue de 20 ms y el máximo de 257 ms. La revisión de sintaxis cubrió 133 archivos de código.

Gemini real con `gemini-3.5-flash-lite` y PostgreSQL local completó «¿Cómo rindió la caja hoy?» en 8262 ms y «¿Qué ingredientes se están acabando?» en 769 ms en la última corrida. En corridas anteriores hubo respuestas HTTP 504 al alcanzar el plazo, una respuesta de ventas en 860 ms y otra en 9530 ms. Una llamada mínima al proveedor tardó 1057 ms y una selección aislada de `consultarInsumos` tardó 8451 ms. Los tres cupos de consulta y el plazo HTTP de 10 segundos se conservaron. Las cifras describen pruebas locales; falta una serie de mediciones en Render y Neon.

## Archivos de la entrega

- Flujo HTTP y autenticación. `src/controllers/chatbot.controller.js`, `src/routes/chatbot.routes.js`, `src/middlewares/auth.js`, `src/middlewares/permisos.js`.
- Conversación, interpretación y Gemini. `src/services/chatbot.service.js`, `src/services/chatbotCortesia.service.js`, `src/services/chatbotConversacion.service.js`, `src/services/chatbotIntenciones.service.js`, `src/services/chatbotSemantica.service.js`, `src/services/gemini.service.js`.
- Catálogo y consultas. `src/services/chatbotAdministrativo.service.js`, `src/services/chatbotConsultas.service.js`, `src/services/chatbotEntidades.service.js`, `src/services/chatbotLectura.service.js`.
- Pruebas. `tests/chatbot-administrativo.test.mjs`, `tests/chatbot-conversacional.test.mjs`, `tests/chatbot-gemini.test.mjs`, `tests/chatbot-lectura-postgres.test.mjs`.
- Documentación. `CONSTITUTION.md`, `PROJECT_SPEC.md`, `PLAN.md`, `TASKS.md`, `docs/CONTRATO_HTTP_CHATBOT.md` y esta matriz.
