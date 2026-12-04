# Especificación del asistente conversacional SIVPRO

El endpoint existente `POST /api/chatbot/consulta` acepta preguntas profesionales o informales en español, cortesía y seguimientos. Ofrece consultas de ventas, pagos, pedidos, clientes, devoluciones, compras, órdenes de compra, proveedores, insumos, presentaciones, productos, categorías, producción, fichas, costos, empleados, no conformidades, usuarios, roles y permisos. Las capacidades, filtros y límites se especifican en la [matriz de cobertura](docs/COBERTURA_CHATBOT.md).

- Un saludo simple usa el primer nombre válido de la cuenta y la hora de Bogotá. Un saludo acompañado de una pregunta se procesa como consulta.
- Las ventas relativas incluyen hoy, ayer, semana, mes y año. Fechas explícitas, meses identificados y comparaciones se validan en el backend. El total bruto corresponde a ventas actualmente completadas según su fecha registrada. Los pagos verificados corresponden a otro indicador.
- Una referencia por nombre se normaliza y busca en el módulo autorizado. Los candidatos aproximados y homónimos requieren confirmación. El stock se devuelve con unidad y mínimo. Un registro con cero unidades es un resultado válido.
- Los seguimientos usan el tema, periodo, filtros o entidad que la sesión autorizada estableció. Tras «¿Cómo nos fue en ventas?», «Este mes», «¿Y el mes pasado?» y «¿Cuál fue el producto más vendido?» usan los periodos correspondientes. «¿Y queso?» después de un stock consulta otro insumo en esa sesión.
- Una compra recibida relaciona el proveedor y el insumo. La venta relaciona cliente, pedido, líneas, producto, pago y devolución. La orden de producción relaciona el pedido con su proceso. El consumo histórico publicado es el descuento documentado de inicio; cancelar, devolver sobrantes o registrar pérdidas puede alterar el balance posterior.
- Gemini participa cuando la clasificación local es insuficiente. El modelo puede elegir una consulta de lectura y filtros acotados. El backend resuelve periodos, entidades e identificadores, vuelve a comprobar los filtros y construye la respuesta con datos verificados.


## Reportes Excel, guías y restricciones

- `POST /api/chatbot/consulta` agrega `data.reporte`, `data.guia` y `data.restriccion` según la intención. Permite solicitar un reporte directo, exportar la proyección conversacional anterior o repetir la consulta con filtros absolutos.
- `GET /api/chatbot/reportes/:id` entrega un XLSX autorizado hasta cinco minutos después de generarlo. La respuesta de consulta conserva mensaje de texto, alcance y aviso de truncamiento.
- La guía recupera del catálogo la pantalla, pasos y permisos verificados. La explicación de reglas recupera condiciones y alternativas autorizadas, con especial cobertura de la cuenta principal y el último administrador.
- Los turnos combinados conservan los bloques que se pudieron resolver y comunican las partes que faltan. Preparación de pedidos y recuperación mantienen su contrato.

Ver el [contrato HTTP](docs/CONTRATO_HTTP_CHATBOT.md) y la [matriz de cobertura](docs/COBERTURA_CHATBOT.md).

Para transporte, autenticación, tipos de resultado, CORS, idempotencia y recuperación, consultar el [contrato HTTP](docs/CONTRATO_HTTP_CHATBOT.md).
