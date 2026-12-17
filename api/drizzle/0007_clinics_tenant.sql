-- Amplía clinics (1 clínica = 1 tenant). Generada por drizzle y ajustada a mano en lo
-- que drizzle no expresa: renombre rut → tax_id, backfill de slug y status, y permisos.
-- Correcta tanto en una base vacía como en una con clínicas existentes.

-- rut pasa a llamarse tax_id y exige la forma normalizada ("12345678-5"). Si algún valor
-- existente no la cumple, la migración se detiene aquí: no se corrige nada en silencio.
-- No se imprimen los valores, solo cuántos son y cómo encontrarlos.
DO $$
DECLARE
  invalid_count integer;
BEGIN
  SELECT count(*) INTO invalid_count
  FROM clinics
  WHERE rut !~ '^[1-9][0-9]{0,7}-[0-9K]$';

  IF invalid_count > 0 THEN
    RAISE EXCEPTION
      'clinics.rut: % clínica(s) con RUT no normalizado (se espera 12345678-5). Corrígelas y vuelve a migrar. Para verlas: SELECT id, rut FROM clinics WHERE rut !~ ''^[1-9][0-9]{0,7}-[0-9K]$''',
      invalid_count;
  END IF;
END
$$;
--> statement-breakpoint
-- Renombrar conserva los datos y la UNIQUE (RENAME CONSTRAINT renombra también su índice)
ALTER TABLE "clinics" RENAME COLUMN "rut" TO "tax_id";--> statement-breakpoint
ALTER TABLE "clinics" RENAME CONSTRAINT "clinics_rut_unique" TO "clinics_tax_id_unique";--> statement-breakpoint
CREATE TYPE "public"."clinic_status" AS ENUM('trial', 'active', 'past_due', 'suspended', 'cancelled');--> statement-breakpoint
-- slug entra nullable: se rellena abajo y recién después pasa a NOT NULL
ALTER TABLE "clinics" ADD COLUMN "slug" text;--> statement-breakpoint
ALTER TABLE "clinics" ADD COLUMN "legal_name" text;--> statement-breakpoint
ALTER TABLE "clinics" ADD COLUMN "status" "clinic_status" DEFAULT 'trial' NOT NULL;--> statement-breakpoint
ALTER TABLE "clinics" ADD COLUMN "trial_ends_at" timestamp with time zone;--> statement-breakpoint
-- Las clínicas que ya existían son clientes activos; 'trial' es solo para las nuevas
UPDATE "clinics" SET "status" = 'active';--> statement-breakpoint
-- Backfill de slug desde el nombre: 'Clínica Demo' → 'demo'.
-- 1. NFC, sin acentos (translate) y minúsculas; 2. sin el prefijo "clínica ";
-- 3. lo no válido → guion; 4. máximo 40, sin guiones en los extremos.
-- Menos de 3 caracteres → 'clinica-' + 8 primeros dígitos del id.
-- Duplicados: en orden (created_at, id), el primero conserva el slug y los demás reciben
-- -2, -3... El bucle revisa los ya asignados: 'Demo', 'Demo' y 'Demo 2' tampoco chocan.
DO $$
DECLARE
  clinic record;
  base text;
  candidate text;
  suffix text;
  n integer;
BEGIN
  FOR clinic IN SELECT id, name FROM clinics ORDER BY created_at, id LOOP
    base := lower(translate(
      normalize(clinic.name, NFC),
      'áàäâãåéèëêíìïîóòöôõúùüûñçýÁÀÄÂÃÅÉÈËÊÍÌÏÎÓÒÖÔÕÚÙÜÛÑÇÝ',
      'aaaaaaeeeeiiiiooooouuuuncyAAAAAAEEEEIIIIOOOOOUUUUNCY'
    ));
    base := regexp_replace(btrim(base), '^clinica\s+', '');
    base := btrim(regexp_replace(base, '[^a-z0-9]+', '-', 'g'), '-');
    base := btrim(left(base, 40), '-');
    IF char_length(base) < 3 THEN
      base := 'clinica-' || left(clinic.id::text, 8);
    END IF;

    candidate := base;
    n := 1;
    WHILE EXISTS (SELECT 1 FROM clinics c WHERE c.slug = candidate) LOOP
      n := n + 1;
      suffix := '-' || n::text;
      candidate := rtrim(left(base, 40 - char_length(suffix)), '-') || suffix;
    END LOOP;

    UPDATE clinics SET slug = candidate WHERE id = clinic.id;
  END LOOP;
END
$$;
--> statement-breakpoint
ALTER TABLE "clinics" ALTER COLUMN "slug" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "clinics" ADD CONSTRAINT "clinics_slug_unique" UNIQUE("slug");--> statement-breakpoint
ALTER TABLE "clinics" ADD CONSTRAINT "clinics_slug_formato" CHECK ("clinics"."slug" ~ '^[a-z0-9](?:[a-z0-9-]{1,38}[a-z0-9])$');--> statement-breakpoint
ALTER TABLE "clinics" ADD CONSTRAINT "clinics_tax_id_formato" CHECK ("clinics"."tax_id" ~ '^[1-9][0-9]{0,7}-[0-9K]$');--> statement-breakpoint
ALTER TABLE "clinics" ADD CONSTRAINT "clinics_legal_name_largo" CHECK (char_length("clinics"."legal_name") <= 200);--> statement-breakpoint
-- Mínimo privilegio: la app solo edita los datos propios de la clínica. Nunca id, slug,
-- status, trial_ends_at ni created_at (estado comercial e identidad del tenant).
REVOKE UPDATE ON "clinics" FROM omnisalud_app;
--> statement-breakpoint
-- La app tampoco crea clínicas: con los default privileges podía insertar una con
-- cualquier status. Las clínicas nuevas las creará la función de registro (OMNI-37).
REVOKE INSERT ON "clinics" FROM omnisalud_app;
--> statement-breakpoint
GRANT UPDATE (name, legal_name, tax_id, timezone) ON "clinics" TO omnisalud_app;
