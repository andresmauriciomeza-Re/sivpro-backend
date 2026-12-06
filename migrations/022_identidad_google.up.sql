BEGIN;

ALTER TABLE public.tb_usuarios
  ADD COLUMN firebase_uid TEXT,
  ADD COLUMN google_subject TEXT,
  ADD CONSTRAINT tb_usuarios_firebase_uid_key UNIQUE (firebase_uid),
  ADD CONSTRAINT tb_usuarios_google_subject_key UNIQUE (google_subject),
  ADD CONSTRAINT ck_usuarios_identidad_google_completa
    CHECK ((firebase_uid IS NULL) = (google_subject IS NULL));

COMMIT;
