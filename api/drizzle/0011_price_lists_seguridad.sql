-- Custom SQL migration file, put your code below! --

-- Complemento de 0010_price_lists con lo que drizzle no expresa en schema.ts.

-- 1. Siembra de una clínica: 15 categorías y el arancel por defecto.
--    No es SECURITY DEFINER: corre con los permisos de quien la llama (el dueño, que es
--    el único que inserta en clinics). search_path fijo.
--    OJO (I-3, OMNI-41): estas tablas quedan con FORCE RLS y políticas solo TO
--    omnisalud_app. Con un dueño NO superusuario (ni BYPASSRLS) el FORCE bloquearía esta
--    siembra y, con ella, la creación de clínicas. Hoy omnisalud_owner es superusuario en dev.
CREATE FUNCTION create_clinic_pricing_defaults(p_clinic_id uuid) RETURNS void
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  INSERT INTO service_categories (clinic_id, name, sort_order)
  VALUES
    (p_clinic_id, 'Diagnóstico y general', 1),
    (p_clinic_id, 'Cirugía', 2),
    (p_clinic_id, 'Odontopediatría', 3),
    (p_clinic_id, 'Operatoria', 4),
    (p_clinic_id, 'Periodoncia', 5),
    (p_clinic_id, 'Endodoncia', 6),
    (p_clinic_id, 'Ortodoncia', 7),
    (p_clinic_id, 'Implantología', 8),
    (p_clinic_id, 'Prótesis y rehabilitación', 9),
    (p_clinic_id, 'Radiología', 10),
    (p_clinic_id, 'Prevención e higiene', 11),
    (p_clinic_id, 'TTM y dolor orofacial', 12),
    (p_clinic_id, 'Estética dental', 13),
    (p_clinic_id, 'Estética facial', 14),
    (p_clinic_id, 'Laboratorio', 15);

  INSERT INTO price_lists (clinic_id, name, is_default)
  VALUES (p_clinic_id, 'Arancel base', true);
END
$$;
--> statement-breakpoint
-- Tampoco omnisalud_app: la app no siembra clínicas
REVOKE ALL ON FUNCTION create_clinic_pricing_defaults(uuid) FROM PUBLIC, omnisalud_app;
--> statement-breakpoint

-- 2. Backfill de las clínicas existentes. Va ANTES del FORCE (igual que en 0009).
--    En una base vacía no hace nada.
SELECT create_clinic_pricing_defaults(c.id) FROM clinics c;
--> statement-breakpoint

-- 3. Toda clínica nueva nace con sus categorías y su arancel. La app no tiene INSERT en
--    clinics (0007): solo el dueño dispara este trigger.
CREATE FUNCTION clinics_seed_pricing() RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  PERFORM create_clinic_pricing_defaults(NEW.id);
  RETURN NULL; -- AFTER: el valor devuelto se ignora
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION clinics_seed_pricing() FROM PUBLIC, omnisalud_app;
--> statement-breakpoint
CREATE TRIGGER clinics_seed_pricing
  AFTER INSERT ON "clinics"
  FOR EACH ROW EXECUTE FUNCTION clinics_seed_pricing();
--> statement-breakpoint

-- 4. Una prestación de laboratorio no va por V.R. Depende de otra tabla, así que no cabe
--    en un CHECK. Basta validar aquí: services.kind es inmutable para la app (ver 6).
--    No es SECURITY DEFINER: lee services con el RLS de quien escribe. Si la prestación no
--    se ve, la fila la rechaza la FK compuesta. El mensaje no incluye datos de la fila.
CREATE FUNCTION price_list_items_check_laboratory() RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  IF NEW.pricing_mode = 'vr' AND EXISTS (
    SELECT 1 FROM services s
    WHERE s.clinic_id = NEW.clinic_id AND s.id = NEW.service_id AND s.kind = 'laboratory'
  ) THEN
    RAISE EXCEPTION USING
      ERRCODE = '23514',
      CONSTRAINT = 'price_list_items_laboratorio_sin_vr',
      MESSAGE = 'Una prestación de laboratorio no puede ir por V.R.';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION price_list_items_check_laboratory() FROM PUBLIC, omnisalud_app;
--> statement-breakpoint
CREATE TRIGGER price_list_items_laboratory
  BEFORE INSERT OR UPDATE ON "price_list_items"
  FOR EACH ROW EXECUTE FUNCTION price_list_items_check_laboratory();
--> statement-breakpoint

-- 5. updated_at automático, con la función de 0006, y RLS también para el dueño
CREATE TRIGGER service_categories_updated_at
  BEFORE UPDATE ON "service_categories"
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();
--> statement-breakpoint
CREATE TRIGGER services_updated_at
  BEFORE UPDATE ON "services"
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();
--> statement-breakpoint
CREATE TRIGGER price_lists_updated_at
  BEFORE UPDATE ON "price_lists"
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();
--> statement-breakpoint
CREATE TRIGGER price_list_items_updated_at
  BEFORE UPDATE ON "price_list_items"
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();
--> statement-breakpoint
ALTER TABLE "service_categories" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "services" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "price_lists" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "price_list_items" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint

-- 6. Mínimo privilegio (regla 4). Categorías, prestaciones y aranceles se archivan
--    (is_active), no se borran. UPDATE solo por columna: nunca id, clinic_id, created_by
--    ni las fechas de auditoría (updated_at lo pone el trigger).
REVOKE DELETE, TRUNCATE, UPDATE ON "service_categories" FROM omnisalud_app;
--> statement-breakpoint
GRANT UPDATE (name, sort_order, is_active) ON "service_categories" TO omnisalud_app;
--> statement-breakpoint
REVOKE DELETE, TRUNCATE, UPDATE ON "services" FROM omnisalud_app;
--> statement-breakpoint
-- kind es inmutable: cambiarlo a 'laboratory' dejaría precios por V.R. ya cargados
GRANT UPDATE (category_id, name, code, duration_min, is_active) ON "services" TO omnisalud_app;
--> statement-breakpoint
REVOKE DELETE, TRUNCATE, UPDATE ON "price_lists" FROM omnisalud_app;
--> statement-breakpoint
-- professional_id es inmutable: un arancel no cambia de dueño
GRANT UPDATE (name, is_default, valid_from, valid_to, vr_value_clp, is_active) ON "price_lists" TO omnisalud_app;
--> statement-breakpoint
REVOKE DELETE, TRUNCATE, UPDATE ON "price_list_items" FROM omnisalud_app;
--> statement-breakpoint
GRANT UPDATE (pricing_mode, price_clp, vr_units, allows_discount) ON "price_list_items" TO omnisalud_app;
--> statement-breakpoint
-- EXCEPCIÓN JUSTIFICADA a la regla 4 (sin DELETE por defecto): un ítem es el precio de una
-- prestación en un arancel, no un dato clínico. Quitarlo hace que la prestación deje de
-- tener precio ahí, y no hay historial que conservar: los presupuestos copiarán el precio
-- al crearse. La política price_list_items_quitar lo limita a la clínica.
GRANT DELETE ON "price_list_items" TO omnisalud_app;
