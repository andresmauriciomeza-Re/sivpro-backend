-- =============================================================================
-- Migración 026 (DOWN - Deshacer): Vuelve a crear asesor_comercial
-- Se crea NULL (no se pueden recuperar los valores eliminados por el UP).
-- Si la columna original era NOT NULL, rellenar y aplicar el NOT NULL a mano.
-- =============================================================================

BEGIN;

ALTER TABLE tb_proveedores ADD COLUMN IF NOT EXISTS asesor_comercial VARCHAR(50) NULL;

COMMIT;
