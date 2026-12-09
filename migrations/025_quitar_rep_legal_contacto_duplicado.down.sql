-- =============================================================================
-- Migración 025 (DOWN - Deshacer): Vuelve a crear rep_legal_telefono y rep_legal_email
-- (los datos eliminados por el UP no se recuperan).
-- =============================================================================

BEGIN;

ALTER TABLE tb_proveedores
  ADD COLUMN IF NOT EXISTS rep_legal_telefono VARCHAR(20) NULL,
  ADD COLUMN IF NOT EXISTS rep_legal_email VARCHAR(100) NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'ck_proveedores_rep_legal_telefono'
  ) THEN
    ALTER TABLE tb_proveedores
      ADD CONSTRAINT ck_proveedores_rep_legal_telefono
      CHECK (rep_legal_telefono IS NULL OR rep_legal_telefono ~ '^[0-9]{7,20}$') NOT VALID;
  END IF;
END $$;

COMMIT;
