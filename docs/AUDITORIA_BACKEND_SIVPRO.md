# AUDITORÍA Y RESULTADO DE CORRECCIONES — BACKEND SIVPRO

Fecha de verificación · 2 de diciembre de 2026, America/Bogota.

## Repositorio y línea base

| Dato | Resultado |
| --- | --- |
| Repositorio | `andresmauriciomeza-Re/sivpro-backend` |
| Ruta | `C:/Users/Mauro/Documents/sivpro-backend/sivpro-backend` |
| Rama | `feature/Drex_Productos` |
| HEAD y último commit de chatbot | `38fd0cb`, registro seguro con idempotencia transaccional y recuperación |
| Git inicial | Árbol e índice limpios, sin conflictos ni archivos nuevos. Cero commits pendientes con respecto a la referencia local de la rama remota. |
| Comparación de ramas | La referencia local `develop` está 39 commits detrás de `origin/develop`. La rama auditada está cinco commits por delante de `origin/develop` y comparte su historia hasta el merge #49. Las referencias son las disponibles en el clon. |
| Implementaciones anteriores | El historial del servicio muestra los commits `e890fa0`, `da7d4c9` y `38fd0cb` en la rama auditada. `3e939ed` menciona integración frontend en el mensaje y modifica dos archivos backend. El historial local carece de evidencia de otro prompt aplicado a una rama incorrecta o de pérdida del asistente en un merge. El estado de otros clones queda sin verificar. |

El SDD está en su propio repositorio y tenía los cuatro archivos modificados desde el inicio. Se conservó el texto existente y se añadieron secciones de actualización. La excepción posterior RF-26 y CA-36/37 prevalece para recogida con cliente registrado. Las listas iniciales aún contienen restricciones de solo lectura y un resumen antiguo de cero tareas completadas. El anexo histórico registra ejecución previa de 241 pruebas. La suite actual se verificó de nuevo.

## Matriz inicial y final

| Área | Estado inicial | Estado final y evidencia |
| --- | --- | --- |
| Catálogo y conectividad | Errores históricos sin captura de la causa | **IMPLEMENTADO Y VERIFICADO**. GET de salud, productos y categorías respondió 200 en el servidor local activo. Vite respondió en localhost:5173 y la variante IPv4 falló. CORS autorizó localhost:5173 y omitió el encabezado para 127.0.0.1:5173. La causa histórica queda sin verificar. |
| Entrada HTTP | **DEFECTUOSO**. JSON malformado omitía el sobre del chatbot y el límite del parser podía devolver 500. | **CORREGIDO Y VERIFICADO**. `src/app.js` y `tests/chatbot-infraestructura.test.mjs`. Errores 400/413 con formato estable. El manejador evita escribir después del plazo o con la conexión cerrada. |
| Transacciones | **DEFECTUOSO**. El helper podía reciclar un cliente si fallaba el rollback. | **CORREGIDO Y VERIFICADO**. `src/config/db.js` descarta el cliente y conserva el error original. Prueba de fallo de rollback con mock. |
| Alternativas | **DEFECTUOSO**. Se podían mezclar opciones de otras líneas. | **CORREGIDO Y VERIFICADO**. `chatbotPropuestas.service.js` acota las opciones a la línea y deduplica nombres. Una coincidencia homónima sigue siendo ambigua. |
| Recogida y contexto del pedido | **IMPLEMENTADO PARCIALMENTE**. Borradores y propuestas existentes, con hora automática y reanudación explícita incompleta. | **CORREGIDO Y VERIFICADO** en pruebas de servicio. Una hora futura PM del día de Bogotá se adjunta a la propuesta y se entrega al servicio de Ventas para revalidar. Hora ambigua u otro día impiden cotizar hasta corregirla. El caso de alta persistida con hora explícita requiere prueba adicional de integración. |
| Consulta de promedio | **NO IMPLEMENTADO** para solicitudes explícitas. | **CORREGIDO Y VERIFICADO**. PostgreSQL calcula el promedio bruto redondeado sobre ventas completadas. El backend lo ejecuta directamente tras interpretar la solicitud y validar permiso. |
| Pedidos pendientes e insumos bajos | **DEFECTUOSO**. Algunas preguntas naturales elegían conteo en vez de lista o inventario general. | **CORREGIDO Y VERIFICADO** en regresión de interpretación para «Cuáles pedidos están pendientes» e «insumos bajitos». |
| Registro y recuperación | **IMPLEMENTADO SIN VERIFICAR** en la referencia local inicial. | **IMPLEMENTADO Y VERIFICADO** en esquema sintético. JWT, permisos, registro en transacción, idempotencia concurrente, recibo tras cierre, rollback por precio e inventario intacto. Validación con esquema completo pendiente. |
| Gemini | **IMPLEMENTADO SIN VERIFICAR** en la referencia inicial. | **IMPLEMENTADO Y VERIFICADO** para consultas genéricas autorizadas con PostgreSQL aislado. Errores de cuota, servicio, red y forma de respuesta cubiertos con mocks. |
| Producción | Validación pendiente | **BLOQUEADO** para declarar disponibilidad operativa. Falta integración en un esquema completo y verificar la topología y la migración de despliegue. |

## Arquitectura y capacidades

Las rutas usan JWT con HS256, consulta de usuario y rol vigente, versión de token y permisos del panel. El controlador delimita el plazo y el contrato. Intenciones decide filtros y referencias locales. Gemini recibe frases genéricas y selecciona en un catálogo cerrado. Los servicios de lectura parametrizan SQL y ejecutan transacciones de solo lectura. Conversación almacena referencias y borradores acotados por proceso. Las propuestas cotizan con el validador de Ventas. Confirmaciones reserva la clave, registra la venta y guarda el recibo en la misma transacción PostgreSQL. El servicio de Ventas escribe el mismo modelo administrativo con estado Por verificar, pago Pendiente y cero recibido. El alta deja intacto el inventario y difiere producción y otros efectos administrativos. La migración 021 incorpora la tabla de confirmaciones. Su UP y DOWN se ejercitaron en la base sintética.

| Módulo | Implementación observada y brechas |
| --- | --- |
| Ventas | Totales hoy, ayer, semana, mes y rangos absolutos/relativos. Comparaciones, listados por estado, ranking más vendidos, métodos de pagos verificados y promedio por venta completada. **IMPLEMENTADO PARCIALMENTE** para el alcance integral. Falta ranking inverso, flujo dedicado de saldos pendientes por pago y detalle de venta general. Un estado de venta no equivale al estado de su pago. |
| Pedidos | Recientes, pendientes, por estado, cliente, fecha, conteo y líneas. El listado del asistente carece de una proyección dedicada de horarios de recogida. **IMPLEMENTADO PARCIALMENTE**. |
| Compras | Recientes, periodos, proveedor, estados Recibido y Anulado, órdenes, insumos adquiridos y comparación de totales. El costo de adquisición requiere interpretar los campos de las compras registradas y falta una consulta dedicada de evolución de costo unitario. **IMPLEMENTADO PARCIALMENTE**. |
| Insumos | Existencias, mínimos, agotados, unidades, presentaciones, categorías y disponibilidad. El historial de consumo y el cruce con una preparación requieren evidencia adicional. **IMPLEMENTADO PARCIALMENTE**. |
| Producción | Órdenes por estado, programación, detalle de líneas e insumos requeridos guardados. Falta una respuesta general que relacione cualquier pedido con las órdenes e insumos que le corresponden. **IMPLEMENTADO PARCIALMENTE**. |
| Productos | Catálogo administrativo, estados, categorías, precios y tamaños respaldados por el esquema. La búsqueda aproximada de pedido es acotada y conserva alternativas de producto. Las consultas administrativas no exponen aproximación uniforme por entidad. **IMPLEMENTADO PARCIALMENTE**. |
| Otros | Clientes, proveedores, devoluciones, usuarios, roles y permisos con proyecciones y permisos de módulo. **IMPLEMENTADO Y VERIFICADO** en el catálogo y pruebas de servicio con mocks. SQL contra el esquema completo **IMPLEMENTADO SIN VERIFICAR**. |

Fuentes principales. `src/services/chatbotAdministrativo.service.js`, `chatbotConsultas.service.js`, `chatbotIntenciones.service.js`, `chatbotConversacion.service.js`, `chatbotBorradores.service.js`, `chatbotPropuestas.service.js`, `chatbotConfirmaciones.service.js`, `ventas.service.js`, `gemini.service.js` y `tests/chatbot-*.test.mjs`.

## Seguridad, estabilidad y pruebas

- Inventario de controles comprobados. JWT HS256, roles y permisos actuales, pertenencia de conversación por huella de sesión, pertenencia del recibo persistente por actor e identidad de operación, validadores, SQL parametrizado y catálogo de lectura cerrado. Gemini carece de un canal para registrar pedidos y el campo de mensajes tampoco confirma. La escritura requiere el POST explícito. Las pruebas ejercitan rechazos y validación del proveedor. Quedan pendientes la revisión de logs de despliegue, pruebas de volumen y validación integral contra el esquema completo.
- Plazos vigentes en código. Diez segundos en las principales rutas de chatbot, máximo de tres consultas/preparaciones por proceso y una por conversación. Confirmación y recuperación tienen plazo HTTP y usan sus propios mecanismos, por lo que el cupo de tres **IMPLEMENTADO PARCIALMENTE** para el conjunto de endpoints. La autenticación precede al cupo del servicio. Las sentencias de lectura usan `statement_timeout` de 3 s. La obtención de una conexión del pool puede tardar 15 s y el aborto HTTP no interrumpe activamente una sentencia PostgreSQL que ya está en marcha. La confirmación usa límites de sentencia y de bloqueo. Si una escritura ya empezó, el recibo persistente resuelve el resultado tras una respuesta perdida. La conversación vence a 15 minutos y la propuesta a 5. Se desconoce la cantidad de instancias del despliegue.
- Dependencias y arranque. Node v26.13.0 y npm 11.20.0 en el entorno. Express lee el puerto configurado o 3000, CORS parte de `FRONTEND_URL`. JWT y configuración de Cloudinary son dependencias de arranque. Cloudinary y SMTP se comprueban tras escuchar y el avance automático puede modificar ventas, producción e inventario, de modo que la prueba de un proceso nuevo usó una conexión PostgreSQL aislada.
- Resultado inicial de `npm test`. 241 casos, 240 aprobados, cero fallidos, una omisión por el requisito del clúster aislado.
- Resultado final. 246 casos aprobados, cero fallidos y cero omitidos con el clúster PostgreSQL 18 temporal y las consultas autorizadas de Gemini. El proceso de prueba de `src/server.js` respondió 200 en `/api/health` en 55440. La prueba de arranque acredita que Express escucha en el entorno aislado.
- Nuevas regresiones. Rollback fallido, sobres de JSON malformado y grande, opciones pertenecientes a una línea, hora de recogida y reanudación, lista/promedio/insumos bajos. La integración existente se extendió para verificar el promedio con PostgreSQL real. Una ejecución intermedia reveló que la selección de Gemini podía convertir el promedio en aclaración, y se corrigió el enrutamiento.
- Prueba de integración. PostgreSQL 18 temporal local en 55439, tabla de roles y ventas de prueba, JWT sintético, permisos de base real, dos confirmaciones concurrentes, revisión de montos/stock, recuperación y Gemini para consulta genérica. El esquema fue representativo. Falta un entorno autorizado con el esquema completo, cuenta administrativa de integración y verificación posterior en el módulo React. El catálogo activo se consultó con GET y sin mutaciones.
- Sintaxis. 128 archivos por `npm run typecheck`. Revisión de diferencias con `git diff --check`.

## Compatibilidad, pendientes y decisiones

El [contrato HTTP](CONTRATO_HTTP_CHATBOT.md) describe los sobres, permisos, códigos, expiración y las opciones de React. El cliente local proyecta filas y recibos. No usa todavía un campo independiente de hora de la propuesta y puede mostrarla en el mensaje. Los antecedentes de 47 pruebas frontend siguen siendo históricos.

**IMPLEMENTADO PARCIALMENTE**. La resolución de fechas de ventas cubre el calendario de Bogotá y rangos relativos registrados en la gramática. La programación de recogida cubre hoy con una hora futura PM explícita. Horarios relativos como «dentro de dos horas», otro día y formatos fuera de la gramática quedan fuera del flujo verificado. «Familiar» requiere confirmar la equivalencia de catálogo. Edición de múltiples líneas, cambios por referencia implícita, cobertura de abreviaturas, aproximación administrativa uniforme y seguimientos entre módulos siguen parciales. Las respuestas disponen de texto, filas, comparaciones, planes de pedido, alternativas, aclaraciones y recibos. Indicadores con esquema especializado y sugerencias dinámicas por permisos **NO IMPLEMENTADO**.

**PENDIENTE DE APROBACIÓN**. Para invitado, definir un titular de venta con integridad referencial y el tratamiento fiscal y de facturación. Para domicilio, aprobar modalidad, dirección, cobertura, horarios y tarifa versionada. Para observaciones, definir alcance de pedido y línea, instrucciones de recogida o entrega, visibilidad operativa y tratamiento cuando un cambio modifica catálogo o precio. Aprobar también retención de recibos, permisos específicos de chatbot y política de despliegue si hay varias instancias.

## Archivos

Creados `tests/chatbot-infraestructura.test.mjs`, `docs/AUDITORIA_BACKEND_SIVPRO.md` y `docs/CONTRATO_HTTP_CHATBOT.md`.

Modificados `src/app.js`, `src/config/db.js`, `src/services/chatbot.service.js`, `src/services/chatbotAdministrativo.service.js`, `src/services/chatbotBorradores.service.js`, `src/services/chatbotIntenciones.service.js`, `src/services/chatbotPropuestas.service.js`, `src/services/ventas.service.js` y las pruebas administrativas, de propuestas y de confirmaciones PostgreSQL. En el repositorio de documentación se actualizaron `CONSTITUTION.md`, `PROJECT_SPEC.md`, `PLAN.md` y `TASKS.md`.

**Estado final.** Correcciones acotadas y asistente funcional en las pruebas enumeradas. La aceptación integral queda abierta por validación con esquema completo, decisiones empresariales y requisitos de despliegue pendientes.
