CREATE TABLE tb_chatbot_confirmaciones (
  id_propuesta uuid PRIMARY KEY,
  id_conversacion uuid NOT NULL,
  -- Conservar el identificador auditado aunque el panel retire la cuenta.
  id_actor text NOT NULL,
  clave uuid NOT NULL,
  id_venta integer UNIQUE REFERENCES tb_venta(id_venta),
  resultado jsonb,
  fecha timestamptz NOT NULL DEFAULT now(),
  UNIQUE (id_actor, clave),
  CHECK ((id_venta IS NULL) = (resultado IS NULL))
);
