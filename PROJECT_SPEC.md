# Especificación del asistente conversacional SIVPRO

El endpoint existente `POST /api/chatbot/consulta` acepta preguntas profesionales o informales en español, cortesía y seguimientos. Ofrece consultas de ventas, pagos, pedidos, clientes, devoluciones, compras, órdenes de compra, proveedores, insumos, presentaciones, productos, categorías, producción, fichas, costos, empleados, no conformidades, usuarios, roles y permisos. Las capacidades, filtros y límites se especifican en la [matriz de cobertura](docs/COBERTURA_CHATBOT.md).

- Un saludo simple usa el primer nombre válido de la cuenta y la hora de Bogotá. Un saludo acompañado de una pregunta se procesa como consulta.
- Las ventas relativas incluyen hoy, ayer, semana, mes y año. Fechas explícitas, meses identificados y comparaciones se validan en el backend. El total bruto corresponde a ventas actualmente completadas según su fecha registrada. Los pagos verificados corresponden a otro indicador.
- Una referencia por nombre se normaliza y busca en el módulo autorizado. Los candidatos aproximados y homónimos requieren confirmación. El stock se devuelve con unidad y mínimo. Un registro con cero unidades es un resultado válido.
- Los seguimientos usan el tema, periodo, filtros o entidad que la sesión autorizada estableció. Tras «¿Cómo nos fue en ventas?», «Este mes», «¿Y el mes pasado?» y «¿Cuál fue el producto más vendido?» usan los periodos correspondientes. «¿Y queso?» después de un stock consulta otro insumo en esa sesión.
- Una compra recibida relaciona el proveedor y el insumo. La venta relaciona cliente, pedido, líneas, producto, pago y devolución. La orden de producción relaciona el pedido con su proceso. El consumo histórico publicado es el descuento documentado de inicio; cancelar, devolver sobrantes o registrar pérdidas puede alterar el balance posterior.
- Gemini participa cuando la clasificación local es insuficiente. El modelo puede elegir una consulta de lectura y filtros acotados. El backend resuelve periodos, entidades e identificadores, vuelve a comprobar los filtros y construye la respuesta con datos verificados.

Para transporte, autenticación, tipos de resultado, CORS, idempotencia y recuperación, consultar el [contrato HTTP](docs/CONTRATO_HTTP_CHATBOT.md).
