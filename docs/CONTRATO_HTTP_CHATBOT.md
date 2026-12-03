# Contrato HTTP del asistente SIVPRO

## Transporte y permisos

La base es `/api/chatbot`. Cada operación exige `Authorization: Bearer <JWT>`. En POST enviar `Content-Type: application/json`. Usar UUID v4 en minúsculas para las identificaciones y la clave. El acceso normal requiere rol actual Administrador y Ventas / Ventas / Ver. La escritura, la recuperación y el endpoint específico de preparación requieren también Ventas / Ventas / Crear. La preparación por texto en consulta general comprueba Crear antes de cotizar. Cada herramienta administrativa verifica además su permiso Ver. El filtro de cliente de pedidos y la exposición de su nombre requieren Ventas / Clientes / Ver. Los filtros por proveedor en compras requieren Compras / Proveedores / Ver. Las dos operaciones de limpieza exigen JWT activo y titularidad de la conversación, incluso si se revocó el permiso de acceso al asistente.

| Método y ruta relativa | Cuerpo y encabezados adicionales | Éxito |
| --- | --- | --- |
| POST /consulta | `question` obligatoria, texto de 1 a 500 caracteres tras recortar. `conversationId` opcional, UUID o null. `context` opcional, hasta 6 objetos con `role` user/assistant y `content` de hasta 1500 caracteres. | 200 con resultado. Incluye `conversationId` al abrir o continuar conversación. |
| POST /pedidos/propuestas | `question` obligatoria, texto hasta 500 caracteres antes de recortar. `conversationId` obligatorio. | 200 con borrador, aclaración, propuesta o cancelación textual. |
| DELETE /conversaciones/:conversationId/propuestas/:id | Sin cuerpo. | 204 sin cuerpo. |
| DELETE /conversaciones/:id | Sin cuerpo. | 204 sin cuerpo. |
| POST /conversaciones/:conversationId/propuestas/:id/confirmacion | `Idempotency-Key` obligatorio. Cuerpo exacto `{"confirmar":true}`. | 201 para el alta y 200 al repetir. Incluye recibo y `Cache-Control: no-store`. |
| GET /conversaciones/:conversationId/propuestas/:id/confirmacion | `Idempotency-Key` obligatorio. Sin cuerpo. | 200 con el recibo original y `Cache-Control: no-store`. |

Enviar `conversationId: null` al abrir en React y reutilizar el UUID devuelto. La omisión permite consultas sin estado y omite ese campo, mientras que el frontend local exige UUID en toda respuesta exitosa de consulta. El servidor valida el contexto legado e interpreta seguimientos desde la referencia que conserva en memoria. Se recomienda enviar `context: []` como hace React.

## Conversación y consultas administrativas

Las respuestas de cortesía se resuelven en el backend con el primer nombre válido de la cuenta autenticada y la hora de America/Bogota. Una pregunta posterior al saludo se procesa en el mismo turno. Para conservar el tema y periodo o seleccionar una coincidencia, reutilizar el mismo `conversationId` y token.

Las consultas deterministas usan directamente la herramienta correspondiente. Cuando se necesita Gemini, se envía una sola solicitud con vocabulario empresarial, marcadores y herramientas de lectura autorizadas pertinentes. Los nombres, importes, IDs, historial y resultados permanecen en el servidor. La [matriz de cobertura](COBERTURA_CHATBOT.md) describe las operaciones, filtros y permisos.

## Respuestas de consulta y preparación

El sobre siempre lleva `type` y `message` para respuestas de aplicación. Los tipos son `success`, `empty`, `clarification` y `error`. Las aclaraciones, los errores de aplicación y las entidades ausentes pueden incluir `reason` con valores como `ambigua`, `no_implementada`, `prohibida`, `fuera_de_alcance` o `entidad_no_encontrada`. Un saldo registrado de cero puede ser `success`. Mostrar `message` como texto. Algunos resultados administrativos incluyen `data.rows` con objetos cuyos campos dependen de la herramienta. El formato de importes administrativos sigue el tipo que devuelve cada proyección. Por ejemplo, los importes en el promedio de ventas pueden ser cadenas decimales. Los campos estructurados opcionales se detallan en Resultados estructurados aditivos.

Para abrir un pedido se puede enviar `{"question":"Hazme un pedido de dos Bebidas","conversationId":null,"context":[]}`. Con un catálogo sintético como el de la prueba se obtiene un objeto de aclaración con el UUID de la conversación y estos datos.

```json
{"type":"clarification","reason":"ambigua","data":{"estado":"borrador","campos":["cliente"]}}
```

Los ejemplos de este apartado abrevian los sobres al mostrar los campos relevantes. Cada respuesta incluye el mensaje real.

| Estado de data | Tipo | Campos |
| --- | --- | --- |
| borrador | clarification | `campos` con las piezas pendientes. `alternativas` opcional. Para productos son nombres de catálogo y para clientes objetos `{id,nombre}`. Seleccionar con «Elige NOMBRE» o «cliente #123» respectivamente. |
| validada | success | `proposalId`, `expiresAt`, `creadaEn`, `cliente` con `id` y `nombre`, `lineas` con `producto`, `cantidad`, `tamano`, `precio` y `subtotal`, `total`, `metodoSolicitado` y `horaRecogida` opcional en `HH:mm:ss` para una hora explícita del mismo día. |
| cancelada | success | `estado`. El borrador se puede descartar con «Descarta la propuesta». |

Ejemplo de contenido de una propuesta sintética. Los UUID y fechas de vigencia se generan por turno.

```json
{
  "estado":"validada",
  "proposalId":"de305d54-75b4-431b-adb2-eb6b9e546014",
  "creadaEn":"2026-12-02T18:00:00.000Z",
  "expiresAt":"2026-12-02T18:05:00.000Z",
  "cliente":{"id":30,"nombre":"Cliente de prueba"},
  "lineas":[{"producto":"Bebida","cantidad":2,"tamano":null,"precio":4000,"subtotal":8000}],
  "total":8000,
  "metodoSolicitado":"Efectivo",
  "horaRecogida":"19:00:00"
}
```

La propuesta y borrador vencen a cinco minutos. La conversación vence a los 15 minutos de inactividad. Editar o reanudar la cotización puede emitir un nuevo UUID. Cancelar o cerrar invalida propuestas activas. Un registro ya confirmado conserva su recibo aunque la conversación cierre. La recuperación exige el mismo actor, UUID de conversación, UUID de propuesta y clave, más los permisos vigentes. Puede funcionar tras renovar el token o reiniciar el backend si sigue disponible la tabla de confirmaciones. Guardar esta identidad al iniciar la confirmación para resolver un timeout o desconexión con GET y, si corresponde, repetir POST con la misma clave.

Ejemplo de recibo de la venta sintética, en `data` de un sobre `success`.

```json
{
  "proposalId":"de305d54-75b4-431b-adb2-eb6b9e546014",
  "conversationId":"6c1b2a9d-438e-42af-9b7b-41f386a26e52",
  "ventaId":2,
  "estado":"Por verificar",
  "pago":{"metodo":"Efectivo","estado":"Pendiente","recibido":0},
  "modalidad":"recogida",
  "total":8000,
  "horaRecogida":"19:00:00"
}
```

## Errores

```json
{"type":"error","message":"Todavía no hay un registro confirmado para esta solicitud.","error":{"message":"Todavía no hay un registro confirmado para esta solicitud.","statusCode":404,"code":"CONFIRMACION_SIN_RESULTADO"}}
```

| HTTP | Interpretación y código opcional |
| --- | --- |
| 400 | Entrada, IDs, clave, JSON o confirmación inválidos. |
| 401 | JWT ausente o inválido. Posibles `TOKEN_EXPIRADO`, `TOKEN_INVALIDO`, `SESION_INVALIDADA`. |
| 403 | Rol o permisos insuficientes. |
| 404 | `CONFIRMACION_SIN_RESULTADO` en GET válido sin un recibo visible. Una ruta desconocida responde con el sobre general `error`. |
| 409 | Operación concurrente, cupo comercial o conflicto de identidad. Posibles `CONFIRMACION_CONFLICTO`, `PROPUESTA_DESACTUALIZADA` y `PROPUESTA_REGISTRADA`. |
| 410 | Conversación ajena, cerrada o vencida. Propuesta inexistente, cancelada, vencida o sustituida. |
| 413 | JSON supera el límite del parser Express de 100 KB. |
| 429 | Cupo local de consulta/preparación o cuota de Gemini. |
| 502 | Respuesta inválida de Gemini o valor administrativo no verificable. |
| 503 | Dependencia o servicio no disponible. `CONFIRMACION_INCIERTA` exige consultar o reintentar con la identidad original. |
| 504 | Plazo de consulta o confirmación. Un POST incierto requiere recuperación con la misma clave. |

## Integración con React

Se comparó el código de `chatbotApi.ts` y `chatbotOrderContract.ts` en modo lectura. Aceptan el sobre, los estados, la confirmación explícita y la recuperación. El parser admite los datos aditivos y hoy muestra la hora solicitada a través de `message`. Si se requiere una hora dedicada en la tarjeta, React deberá proyectar el campo opcional `data.horaRecogida`. La lectura de filas opera con `data.rows`, mientras algunos resultados legados solo contienen texto. La política CORS es por origen exacto. En la verificación local, Vite respondió en `http://localhost:5173` y no en `http://127.0.0.1:5173`. El backend permitió el primero y omitió el encabezado CORS para el segundo.

Fuentes del contrato en el repositorio. `src/routes/chatbot.routes.js`, `src/controllers/chatbot.controller.js`, `src/validators/chatbot.validator.js`, `src/services/chatbotPropuestas.service.js`, `src/services/chatbotConfirmaciones.service.js` y las suites `tests/chatbot-*.test.mjs`.



## Resultados estructurados aditivos

Las respuestas con middleware de plazo devuelven `X-Request-Id` para correlacionar método, ruta, duración y resultado HTTP en registros técnicos. Los seis endpoints, la autenticación, el cuerpo de confirmación y las claves de idempotencia conservan el contrato anterior. React puede seguir usando `type`, `message` y `data.rows`. Cuando existan, estos campos opcionales viven dentro de `data` y se envían como JSON.

| Campo | Forma y límites |
| --- | --- |
| `tabla` | `{columnas,filas,limite}`. Hasta 16 columnas y 20 filas. Cada columna tiene `id`, `etiqueta`, `tipo` (texto, numero, booleano o decimal) y `moneda` opcional. Cada fila es un arreglo en el orden de las columnas. Las celdas son escalares o null. El texto se limita a 300 caracteres, sin interpretación de HTML. Los importes de PostgreSQL pueden venir como cadenas decimales. |
| `indicadores` | Cada objeto lleva `id`, `etiqueta`, `valor`, `unidad` y `definicion`. Los importes llevan `moneda` COP. `periodo` usa `desde` y `hasta` inclusivos en YYYY-MM-DD, o null para límites no definidos. Las comparaciones pueden repetir el ID para cada periodo. |
| `comparacion` | `periodos` y `valores` tienen dos elementos en el orden solicitado. Incluye `moneda`, `unidad`, `mismaDuracion`, `estado`, `diferencia` y `variacionPorcentual`. La diferencia resta la segunda cifra de la primera. El porcentaje es null cuando la base es cero, faltan datos o las duraciones difieren. |
| `serie` | `{id,granularidad,moneda,periodo,puntos}`. Serie diaria de hasta 31 días de ventas completadas. Cada punto tiene `fecha`, `cantidad` y `total`. Los días sin ventas completadas quedan fuera de los puntos. `data.rows` ofrece los primeros 20 puntos como vista previa. |
| `sugerencias` | Hasta tres objetos `{etiqueta,pregunta}`. Enviar `pregunta` como un turno normal de POST /consulta. El backend comprueba permisos nuevamente al ejecutar. |
| `alternativas` | Los candidatos de búsquedas administrativas aproximadas son hasta cinco nombres de registros del módulo consultado. Para confirmarlos, enviar el nombre completo o «opción 2» en la misma conversación. También se puede formular otra consulta con el nombre exacto entre comillas. Los borradores conservan su contrato de alternativas por línea. |

Los pedidos pueden exponer `data.rows[].horaRecogida` en HH:mm:ss. Para pedidos locales la proyección es null. «Horarios de recogida de los pedidos» filtra pedidos con hora registrada. Las ventas muestran saldos pendientes por pago registrado, y el ranking ascendente cuenta unidades de productos con alguna venta completada. Las consultas de producción por pedido requieren Lectura de Ventas y Orden de Producción. El seguimiento de compras de un insumo requiere Lectura de Compra e Insumos. El costo por unidad de compra se interpreta junto con la medida de la línea.

Ejemplo abreviado de `data` para comparar dos días en una prueba con datos sintéticos.

```json
{
  "comparacion": {
    "periodos": [{"desde":"2026-12-02","hasta":"2026-12-02"},{"desde":"2026-12-01","hasta":"2026-12-01"}],
    "valores": ["8000.00","0.00"],
    "unidad": "moneda",
    "moneda": "COP",
    "mismaDuracion": true,
    "estado": "disponible",
    "diferencia": "8000.00",
    "variacionPorcentual": null
  },
  "sugerencias": [{"etiqueta":"Lista los pagos pendientes","pregunta":"Lista los pagos pendientes"}]
}
```

## Estado de integración

La recogida explícita admite hora PM y «dentro de una a seis horas» cuando el resultado sigue siendo de hoy y PM en Bogotá. El servicio de Ventas comprueba que siga siendo futura al confirmar. Un pedido sin indicación de recogida conserva la hora automática empresarial.

La prueba PostgreSQL aislada verifica propuesta, confirmación, hora persistida, lectura por JWT y recuperación con la misma clave, además de concurrencia y rollback. El alcance de esa prueba es un esquema representativo. La topología, el esquema completo y el despliegue de la migración 021 requieren validación. Borradores, turnos y propuestas activas siguen siendo locales al proceso. El límite de tres cupos aplica a consultas y preparación. Confirmar y recuperar tienen control transaccional y plazos HTTP propios.

## CORS y confirmación incierta

Express conserva la lista de orígenes exactos de `FRONTEND_URL`, separada por comas. Para un origen autorizado, como `http://localhost:5173` cuando esté configurado, las respuestas CORS incluyen `Access-Control-Expose-Headers: X-Request-Id`. El valor de `X-Request-Id` se emite en las rutas cubiertas por el middleware del asistente, también en errores. El preflight autorizado devuelve 204 y negocia el método y los encabezados de solicitud, incluido `Idempotency-Key`. Un origen ajeno carece de autorización CORS.

Tras un error de red, 504 o `CONFIRMACION_INCIERTA`, conservar el UUID de conversación, el UUID de propuesta y la clave original. Consultar el GET de confirmación con esa identidad, aun después de reiniciar Express. Un 404 `CONFIRMACION_SIN_RESULTADO` significa que en ese instante el actor no tiene un recibo visible. Puede haber una transacción aún en curso. El POST con la identidad original devuelve 200 si la venta ya existe. Si no existe un recibo y la propuesta se perdió al reiniciar, el POST devuelve 410.

Se conserva el bloqueo de la interfaz durante la incertidumbre. El backend protege por transacción e identidad y aplica exclusión local mientras corre la confirmación. El POST /consulta también puede preparar pedidos. El servidor carece de una modalidad que pueda garantizar el bloqueo de todas las mutaciones mientras el resultado siga incierto entre procesos. Por ello, durante la recuperación el cliente debe conservar la referencia y evitar enviar consultas generales, preparar propuestas, confirmar otra operación o solicitar su cancelación.
