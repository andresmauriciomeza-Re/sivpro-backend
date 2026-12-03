# Plan de ampliación conversacional SIVPRO

1. Inventariar rutas, permisos, consultas existentes y relaciones respaldadas por servicios y migraciones. Medir la suite local antes del cambio.
2. Incorporar cortesía y clasificación local al flujo existente. Conservar contexto acotado por conversación y usar Gemini con un catálogo autorizado cuando falte interpretación.
3. Resolver nombres en PostgreSQL con coincidencias exactas, parciales y aproximadas acotadas. Propagar los identificadores resueltos a las consultas autorizadas.
4. Ampliar las lecturas administrativas y probar los cruces de pedidos, clientes, proveedores, devoluciones, fichas y producción. Usar datos documentados para consumo y requerimientos.
5. Verificar pruebas unitarias, HTTP, PostgreSQL aislado y Gemini real con preguntas sintéticas. Registrar latencias y conservar el plazo de 10 segundos.
6. Actualizar el contrato HTTP y la matriz de cobertura. La entrega se instala como cambio de backend en la rama de trabajo.
