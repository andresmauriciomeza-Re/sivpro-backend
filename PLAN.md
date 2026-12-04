# Plan de ampliación conversacional SIVPRO

1. Inventariar rutas, permisos, consultas existentes y relaciones respaldadas por servicios y migraciones. Medir la suite local antes del cambio.
2. Incorporar cortesía y clasificación local al flujo existente. Conservar contexto acotado por conversación y usar Gemini con un catálogo autorizado cuando falte interpretación.
3. Resolver nombres en PostgreSQL con coincidencias exactas, parciales y aproximadas acotadas. Propagar los identificadores resueltos a las consultas autorizadas.
4. Ampliar las lecturas administrativas y probar los cruces de pedidos, clientes, proveedores, devoluciones, fichas y producción. Usar datos documentados para consumo y requerimientos.
5. Verificar pruebas unitarias, HTTP, PostgreSQL aislado y Gemini real con preguntas sintéticas. Registrar latencias y conservar el plazo de 10 segundos.
6. Actualizar el contrato HTTP y la matriz de cobertura. La entrega se instala como cambio de backend en la rama de trabajo.

## Ampliación de reportes y soporte

1. Verificar el frontend de referencia en lectura y relacionar menús, procesos y privilegios con las rutas y servicios del backend.
2. Proyectar las lecturas existentes a XLSX, acotar el volumen en origen y registrar archivos temporales en memoria. Verificar titularidad y permisos en la descarga.
3. Publicar guías y restricciones desde el catálogo versionado. Usar selección semántica con opciones autorizadas cuando el turno requiera interpretación.
4. Verificar respuesta combinada, exportación de resultados previos, revocación, tiempos y regresiones de pedidos con datos sintéticos.
5. Publicar el contrato aditivo y documentar afinidad del despliegue, actualización del cliente y cobertura funcional.