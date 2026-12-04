# Constitución del asistente administrativo SIVPRO

## Autoridad y datos

El backend autentica cada solicitud con JWT y comprueba el estado de cuenta, el rol y la versión de sesión. El acceso al asistente requiere Administrador y Ventas / Ventas / Ver. Las lecturas usan los privilegios Ver de cada módulo implicado. La identidad para cortesía procede del registro autenticado.

El catálogo de lectura es cerrado. PostgreSQL recibe consultas parametrizadas del backend, en transacciones de solo lectura. Los importes, cantidades y comparaciones provienen de registros y reglas empresariales. Los casos de cero, ausencia de registros, entidad ausente, ambigüedad, falta de permisos y error técnico tienen respuestas distinguibles.

## Interpretación y conversación

Resolver localmente saludos, cortesía, consultas claras y seguimientos con contexto suficiente. Usar la zona America/Bogota en saludos y periodos del negocio. Gemini selecciona una herramienta autorizada para consultas empresariales que requieren interpretación semántica. Su entrada contiene vocabulario genérico y marcadores, y su salida contiene una sola llamada validada. Los mensajes históricos, las identidades, los resultados y los nombres buscados permanecen en el backend.

La conversación pertenece a un token y rol vigentes, dura 15 minutos desde la última actividad y conserva referencias acotadas. El contexto enviado por el cliente se valida por compatibilidad. Los resultados ambiguos se confirman mediante una selección explícita. Las sugerencias se rigen por los mismos permisos que las consultas.


## Reportes y soporte verificable

Los reportes son lecturas del mismo catálogo con proyecciones explícitas. Exigen los permisos vigentes de lectura y los privilegios de Excel que existen en el panel. La consulta y la descarga comprueban la autorización de forma independiente. La proyección anterior pertenece exclusivamente a la conversación que la produjo. El XLSX se guarda por un plazo acotado en memoria, se entrega como binario y se elimina al vencer o al cerrar la conversación.

Las guías y las reglas proceden de catálogos versionados con fuentes verificables. La navegación exige un destino del catálogo y autorización vigente. Las explicaciones distinguen el texto de un error, una condición posible y el estado comprobado de un dato. Solo se publican motivos empresariales respaldados por una fuente. Gemini selecciona, y el backend valida y proyecta la respuesta.

## Operación

Se conservan los tres cupos locales para consultas y preparación y el plazo de 10 segundos. La lectura PostgreSQL mantiene un máximo de 3 segundos por sentencia. Se conserva el flujo de escritura autorizado para registrar pedidos, con confirmación explícita, idempotencia, persistencia transaccional y recuperación. Las pruebas con datos modificables se ejecutan en PostgreSQL aislado. Las pruebas de Gemini real usan preguntas sintéticas y configuración autorizada.
