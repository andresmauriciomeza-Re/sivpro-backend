BEGIN;

ALTER TABLE tb_insumo
  ALTER COLUMN peso_medida TYPE NUMERIC(12, 4),
  ADD COLUMN presentacion_compra VARCHAR(12),
  ADD COLUMN unidades_por_paquete INTEGER,
  ADD COLUMN stock_minimo_unidades NUMERIC,
  ADD COLUMN stock_maximo_observado NUMERIC,
  ADD COLUMN historial_stock_desde TIMESTAMPTZ,
  ADD CONSTRAINT ck_insumo_presentacion_compra CHECK (
    (presentacion_compra IS NULL AND unidades_por_paquete IS NULL AND stock_minimo_unidades IS NULL)
    OR (
      presentacion_compra IS NOT NULL AND unidades_por_paquete IS NOT NULL
      AND stock_minimo_unidades IS NOT NULL AND stock_minimo_unidades >= 0
      AND peso_medida IS NOT NULL AND peso_medida > 0
      AND CASE presentacion_compra
        WHEN 'individual' THEN unidades_por_paquete = 1
        WHEN 'sixpack' THEN unidades_por_paquete = 6
        WHEN 'docena' THEN unidades_por_paquete = 12
        WHEN 'paq' THEN unidades_por_paquete > 0
        ELSE FALSE
      END
    )
  );

-- El saldo de arranque es una observación real desde la fecha de habilitación.
UPDATE tb_insumo
   SET stock_maximo_observado = stock_actual, historial_stock_desde = CURRENT_TIMESTAMP;

CREATE FUNCTION actualizar_maximo_observado_insumo() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    NEW.historial_stock_desde := CURRENT_TIMESTAMP;
    NEW.stock_maximo_observado := NEW.stock_actual;
  ELSIF NEW.unidad_medida IS DISTINCT FROM OLD.unidad_medida THEN
    IF OLD.stock_maximo_observado > 0 THEN
      RAISE EXCEPTION 'La unidad del insumo tiene saldos históricos registrados' USING ERRCODE = '23514';
    END IF;
    NEW.historial_stock_desde := CURRENT_TIMESTAMP;
    NEW.stock_maximo_observado := NEW.stock_actual;
  ELSE
    NEW.stock_maximo_observado := GREATEST(OLD.stock_maximo_observado, NEW.stock_actual);
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER tb_insumo_maximo_observado
  BEFORE INSERT OR UPDATE OF stock_actual, unidad_medida ON tb_insumo
  FOR EACH ROW EXECUTE FUNCTION actualizar_maximo_observado_insumo();

ALTER TABLE tb_insumo_presentacion DROP CONSTRAINT ck_insumo_presentacion_nombre;
ALTER TABLE tb_insumo_presentacion ADD CONSTRAINT ck_insumo_presentacion_nombre
  CHECK (presentacion IN ('paq', 'paca', 'caja', 'bolsa', 'sixpack', 'individual', 'docena'));

COMMIT;
