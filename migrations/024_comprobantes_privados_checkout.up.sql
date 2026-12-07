BEGIN;

CREATE TABLE tb_comprobante_archivo (
  id_archivo uuid PRIMARY KEY,
  id_cargador text NOT NULL,
  id_venta integer REFERENCES tb_venta(id_venta) ON DELETE CASCADE,
  mime text NOT NULL CHECK (mime IN ('application/pdf', 'image/jpeg', 'image/png', 'image/webp')),
  contenido bytea NOT NULL CHECK (octet_length(contenido) BETWEEN 1 AND 5242880),
  registro_expira timestamptz NOT NULL DEFAULT (clock_timestamp() + interval '24 hours')
);

CREATE INDEX ix_comprobante_pendiente
  ON tb_comprobante_archivo (id_cargador, registro_expira) WHERE id_venta IS NULL;

ALTER TABLE tb_venta
  ADD COLUMN checkout_clave text,
  ADD COLUMN checkout_hash char(64),
  ADD COLUMN checkout_respuesta jsonb,
  ADD CONSTRAINT ck_venta_checkout_completo CHECK (
    num_nonnulls(checkout_clave, checkout_hash, checkout_respuesta) IN (0, 3)
  );

CREATE UNIQUE INDEX ux_venta_checkout_cliente_clave
  ON tb_venta (id_cliente, checkout_clave) WHERE checkout_clave IS NOT NULL;

COMMIT;
