import { distanciaNombre } from './chatbotPropuestas.service.js';
import { normalizarNombrePedido } from './chatbotBorradores.service.js';

const fuentes = {
  insumo: ['tb_insumo i', 'i.id_insumo', 'i.nombre', 'NULL::text', 'i.estado'],
  producto: ['tb_productos p', 'p.id_producto', 'p.nombre', 'NULL::text', 'TRUE'],
  cliente: ['tb_cliente c JOIN tb_usuarios u USING(id_usuario)', 'c.id_cliente', 'u.nombre', 'NULL::text', 'TRUE'],
  proveedor: ['tb_proveedores p', 'p.id_proveedor', 'p.nombre', 'p.nombre_comercial', 'TRUE'],
  rol: ['tb_roles r', 'r.id_rol', 'r.nombre', 'NULL::text', 'TRUE'],
};

const sinTildes = (campo) => "translate(lower(trim(" + campo + ")), 'áéíóúüñÁÉÍÓÚÜÑ', 'aeiouunaeiouun')";

export async function resolverEntidad(q, tipo, nombre) {
  const [tabla, id, campo, alias, condicion] = fuentes[tipo];
  const entrada = normalizarNombrePedido(nombre);
  const a = sinTildes(campo);
  const b = sinTildes(alias);
  const exacta = '(' + a + '=$1 OR ' + b + '=$1)';
  const parcial = '(strpos(' + a + ',$1)>0 OR strpos(' + b + ',$1)>0)';
  const cercana = [a, b].map((c) =>
    '(abs(length(' + c + ')-length($1))<=2 AND (left(' + c + ',1)=left($1,1) OR substring(' + c + ',2,2)=substring($1,2,2)))'
  ).join(' OR ');
  const filas = await q(
    'SELECT ' + id + ' AS id, ' + campo + ' AS nombre, ' + alias + ' AS alias,' +
    ' CASE WHEN ' + exacta + ' THEN 0 WHEN ' + parcial + ' THEN 1 ELSE 2 END AS prioridad FROM ' + tabla +
    ' WHERE ' + condicion + ' AND (' + exacta + ' OR (length($1)>=3 AND ' + parcial + ')' +
    ' OR (length($1)>=4 AND (' + cercana + '))) ORDER BY prioridad,nombre,id LIMIT 60',
    [entrada]
  );
  const exactas = filas.filter((f) => f.prioridad === 0);
  const parciales = filas.filter((f) => f.prioridad === 1);
  const opciones = exactas.length ? exactas : parciales.length ? parciales : filas.filter((f) =>
    [f.nombre, f.alias].some((texto) => texto && distanciaNombre(entrada, normalizarNombrePedido(texto)) <= (entrada.length < 7 ? 1 : 2))
  );
  if (opciones.length === 1 && opciones[0].prioridad < 2) return { id: opciones[0].id };
  if (!opciones.length) {
    return { respuesta: { type: 'empty', reason: 'entidad_no_encontrada', message: 'No se encontró un registro que coincida con «' + nombre + '».' } };
  }
  const candidatas = opciones.slice(0, 5).map((f) => ({
    id: f.id, nombre: String(f.alias || f.nombre).slice(0, 100),
  }));
  return { candidatas, respuesta: {
    type: 'clarification', reason: 'ambigua',
    message: 'Encontré estas coincidencias. Responde con el nombre completo o con «opción» y su número.\n' +
      candidatas.map((f, i) => (i + 1) + '. ' + f.nombre).join('\n'),
    data: { alternativas: candidatas.map((f) => f.nombre) },
  } };
}
