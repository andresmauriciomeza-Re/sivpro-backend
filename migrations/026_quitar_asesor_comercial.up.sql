-- =============================================================================
-- Migración 026 (UP): Quitar asesor_comercial de tb_proveedores
-- Motivo: se eliminó el campo "Nombre del contacto" / asesor comercial.
-- =============================================================================

BEGIN;

ALTER TABLE tb_proveedores DROP COLUMN IF EXISTS asesor_comercial;

COMMIT;
