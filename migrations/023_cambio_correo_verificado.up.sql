BEGIN;

ALTER TABLE tb_usuarios
  ADD COLUMN correo_pendiente varchar(60),
  ADD COLUMN correo_pendiente_hash text,
  ADD COLUMN correo_pendiente_vence timestamptz,
  ADD COLUMN correo_pendiente_version integer,
  ADD COLUMN correo_pendiente_intentos integer NOT NULL DEFAULT 0,
  ADD CONSTRAINT ck_usuarios_correo_pendiente CHECK (
    num_nonnulls(correo_pendiente, correo_pendiente_hash, correo_pendiente_vence,
                 correo_pendiente_version) IN (0, 4)
    AND correo_pendiente_intentos BETWEEN 0 AND 5
  );

-- Impide colisiones entre altas y confirmaciones concurrentes, incluso
-- cuando existen clientes antiguos con correo sin normalizar.
CREATE UNIQUE INDEX ux_usuarios_correo_normalizado
  ON tb_usuarios (lower(btrim(correo)));

COMMIT;
