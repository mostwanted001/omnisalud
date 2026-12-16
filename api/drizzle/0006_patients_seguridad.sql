-- Custom SQL migration file, put your code below! --

-- Complemento de 0005_patients con lo que drizzle no expresa en schema.ts.

-- RLS también para el dueño de la tabla. Las políticas son solo TO omnisalud_app:
-- un dueño NO superusuario queda sin filas visibles ni insertables en patients.
-- (Un superusuario o un rol con BYPASSRLS ignora RLS de todas formas.)
ALTER TABLE "patients" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
-- Mínimo privilegio (regla 4): los pacientes no se borran, se archivan (is_active).
-- Los default privileges de 0000 ya no dan DELETE ni TRUNCATE; se revoca explícito
-- por si la tabla se hubiera creado con otro rol o cambian los default privileges.
REVOKE DELETE, TRUNCATE ON "patients" FROM omnisalud_app;
--> statement-breakpoint
-- La app solo actualiza columnas editables y is_active (archivar). Nunca id, clinic_id,
-- internal_number, created_by ni created_at. updated_at lo pone el trigger.
REVOKE UPDATE ON "patients" FROM omnisalud_app;
--> statement-breakpoint
GRANT UPDATE (
  document_type, document_number, first_name, last_name, social_name, birth_date, sex,
  mobile_phone, phone, email, address, commune, city, occupation, insurance,
  referral_source, notes, guardian_name, guardian_document, guardian_phone,
  guardian_relationship, is_active
) ON "patients" TO omnisalud_app;
--> statement-breakpoint
-- Marca updated_at en cada UPDATE. Reutilizable por otras tablas con columna updated_at.
-- No es SECURITY DEFINER: corre con los permisos de quien actualiza. search_path fijo.
CREATE FUNCTION set_updated_at() RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END
$$;
--> statement-breakpoint
-- Las funciones de trigger no se llaman directo; EXECUTE solo se exige al crear el trigger.
REVOKE ALL ON FUNCTION set_updated_at() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER patients_updated_at
  BEFORE UPDATE ON "patients"
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();
