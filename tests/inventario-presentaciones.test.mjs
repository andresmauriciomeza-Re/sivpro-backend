import assert from 'node:assert/strict';
import { test } from 'node:test';
import { convertirItemABase } from '../src/services/presentaciones.service.js';
import { convertirUnidad } from '../src/utils/insumos.js';
import { validarCrearInsumo } from '../src/validators/insumos.validator.js';

const harina = {
  nombre: 'Harina', tipo: 'Insumo', id_categoria_insumo: 2,
  unidad_medida: 'g', peso_medida: 500, stock_minimo_unidades: 5,
};

test('convierte presentaciones a contenido físico y descuenta consumos parciales', async () => {
  for (const [medida, unidades, paquetes, esperado] of [
    ['sixpack', 6, 1, 6],
    ['sixpack', 6, 2, 12],
    ['docena', 12, 1, 12],
    ['paq', 24, 1, 24],
    ['paq', 24, 2, 48],
  ]) {
    const { unidades_por_paquete } = validarCrearInsumo({ ...harina, presentacion_compra: medida, unidades_por_paquete: unidades });
    const client = { query: async () => ({ rows: [{ unidades_base: unidades_por_paquete * harina.peso_medida }] }) };
    const recibido = await convertirItemABase(client, { medida, cantidad: paquetes }, harina);
    assert.deepEqual(recibido, { unidadesBase: esperado * 500, unidadBase: 'g' });
  }
  assert.equal(500 - convertirUnidad(0.25, 'kg', 'g', 'Harina'), 250);
  assert.throws(() => convertirUnidad(250, 'ml', 'g', 'Harina'), /no es compatible/);
});

test('rechaza contenido cero, mínimos negativos y paquetes inválidos', () => {
  assert.throws(() => validarCrearInsumo({ ...harina, peso_medida: 0, presentacion_compra: 'individual' }), /mayor que cero/);
  assert.throws(() => validarCrearInsumo({ ...harina, stock_minimo_unidades: -1, presentacion_compra: 'individual' }), /no puede ser negativo/);
  assert.throws(() => validarCrearInsumo({ ...harina, presentacion_compra: 'paq', unidades_por_paquete: 2.5 }), /entero/);
  assert.throws(() => validarCrearInsumo({ ...harina, presentacion_compra: 'sixpack', unidades_por_paquete: 5 }), /no corresponde/);
});
