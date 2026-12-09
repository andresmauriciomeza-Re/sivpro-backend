-- =============================================================================
-- Migración 025 (UP): Quitar rep_legal_telefono y rep_legal_email de tb_proveedores
-- Motivo: duplicaban el contacto comercial (telefono, email).
-- =============================================================================

BEGIN;

ALTER TABLE tb_proveedores DROP CONSTRAINT IF EXISTS ck_proveedores_rep_legal_telefono;

ALTER TABLE tb_proveedores
  DROP COLUMN IF EXISTS rep_legal_telefono,
  DROP COLUMN IF EXISTS rep_legal_email;

COMMIT;
