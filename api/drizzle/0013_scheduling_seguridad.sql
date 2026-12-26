-- Custom SQL migration file, put your code below! --

-- Complemento de 0012_scheduling con lo que drizzle no expresa en schema.ts.

-- 1. Tramos de horario sin cruces. btree_gist permite combinar igualdad (uuid, smallint) y
--    cruce de rangos en una misma constraint de exclusión.
--    PERMISOS (OMNI-41): es una extensión "trusted" (PostgreSQL 13+): no exige superusuario,
--    pero sí CREATE sobre la base. Hoy la instala omnisalud_owner, superusuario en dev. En un
--    servicio administrado, además, debe estar entre las extensiones permitidas.
CREATE EXTENSION IF NOT EXISTS btree_gist;
--> statement-breakpoint
-- time no tiene un tipo de rango propio: se monta sobre una fecha fija cualquiera. El rango
-- excluye el final, así que 09:00-13:00 y 13:00-18:00 no se cruzan. Solo cuentan los activos.
ALTER TABLE "professional_schedules" ADD CONSTRAINT "professional_schedules_sin_cruce"
  EXCLUDE USING gist (
    clinic_id WITH =,
    professional_id WITH =,
    branch_id WITH =,
    weekday WITH =,
    tsrange(date '2000-01-01' + start_time, date '2000-01-01' + end_time) WITH &&
  ) WHERE (is_active);
--> statement-breakpoint

-- 2. Backfill: un sillón por cada sucursal existente, archivadas incluidas (al desarchivarlas
--    deben tener dónde atender). Va ANTES del FORCE, igual que en 0009 y 0011. En una base
--    vacía no hace nada.
INSERT INTO "chairs" (clinic_id, branch_id, name, sort_order)
SELECT b.clinic_id, b.id, 'Sillón 1', 10
FROM branches b;
--> statement-breakpoint

-- 3. Toda sucursal nueva nace con su sillón. A diferencia de la siembra de aranceles (0011),
--    este trigger lo dispara la app al crear una sucursal. No es SECURITY DEFINER: inserta con
--    los permisos y el RLS de quien crea la sucursal, en su misma clínica. El INSERT va aquí
--    mismo y no en otra función, que la app necesitaría poder ejecutar directamente.
CREATE FUNCTION branches_seed_chair() RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  INSERT INTO chairs (clinic_id, branch_id, name, sort_order)
  VALUES (NEW.clinic_id, NEW.id, 'Sillón 1', 10);
  RETURN NULL; -- AFTER: el valor devuelto se ignora
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION branches_seed_chair() FROM PUBLIC, omnisalud_app;
--> statement-breakpoint
CREATE TRIGGER branches_seed_chair
  AFTER INSERT ON "branches"
  FOR EACH ROW EXECUTE FUNCTION branches_seed_chair();
--> statement-breakpoint

-- 4. Registro de quién quita un bloqueo, en la misma transacción que el DELETE. El autor es
--    app.user_id (lo fija withClinic). Sin él, deleted_by queda NULL y el DELETE falla, también
--    para el dueño: ningún bloqueo se borra sin dejar rastro. No copia el motivo.
CREATE FUNCTION schedule_blocks_log_deletion() RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  INSERT INTO schedule_block_deletions
    (clinic_id, block_id, branch_id, starts_at, ends_at, professional_id, chair_id,
     block_created_by, deleted_by)
  VALUES
    (OLD.clinic_id, OLD.id, OLD.branch_id, OLD.starts_at, OLD.ends_at, OLD.professional_id,
     OLD.chair_id, OLD.created_by, app_user_id());
  RETURN NULL; -- AFTER: el valor devuelto se ignora
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION schedule_blocks_log_deletion() FROM PUBLIC, omnisalud_app;
--> statement-breakpoint
CREATE TRIGGER schedule_blocks_log_deletion
  AFTER DELETE ON "schedule_blocks"
  FOR EACH ROW EXECUTE FUNCTION schedule_blocks_log_deletion();
--> statement-breakpoint

-- 5. updated_at automático, con la función de 0006, y RLS también para el dueño
CREATE TRIGGER chairs_updated_at
  BEFORE UPDATE ON "chairs"
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();
--> statement-breakpoint
CREATE TRIGGER professional_schedules_updated_at
  BEFORE UPDATE ON "professional_schedules"
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();
--> statement-breakpoint
ALTER TABLE "chairs" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "professional_schedules" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "schedule_blocks" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "schedule_block_deletions" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint

-- 6. Mínimo privilegio (regla 4). Sillones y horarios se archivan (is_active), no se borran.
--    UPDATE solo por columna: nunca id, clinic_id ni las fechas de auditoría.
REVOKE DELETE, TRUNCATE, UPDATE ON "chairs" FROM omnisalud_app;
--> statement-breakpoint
-- branch_id es inmutable: un sillón no cambia de sucursal
GRANT UPDATE (name, sort_order, is_active) ON "chairs" TO omnisalud_app;
--> statement-breakpoint
REVOKE DELETE, TRUNCATE, UPDATE ON "professional_schedules" FROM omnisalud_app;
--> statement-breakpoint
-- branch_id y professional_id son inmutables: se archiva el tramo y se crea otro
GRANT UPDATE (weekday, start_time, end_time, slot_minutes, is_active) ON "professional_schedules" TO omnisalud_app;
--> statement-breakpoint
-- Un bloqueo no se edita: se quita y se crea de nuevo
REVOKE DELETE, TRUNCATE, UPDATE ON "schedule_blocks" FROM omnisalud_app;
--> statement-breakpoint
-- EXCEPCIÓN JUSTIFICADA a la regla 4 (sin DELETE por defecto): un bloqueo es una marca en la
-- agenda (feriado, vacaciones), no un dato clínico, y uno mal puesto debe liberar esas horas.
-- Queda registrado quién lo quitó (punto 4). La política schedule_blocks_quitar lo limita a
-- la clínica; quién puede quitar cuál lo decide la API.
GRANT DELETE ON "schedule_blocks" TO omnisalud_app;
--> statement-breakpoint
-- El registro solo crece: la app inserta (vía el trigger) y no puede leerlo ni alterarlo
REVOKE ALL ON "schedule_block_deletions" FROM omnisalud_app;
--> statement-breakpoint
GRANT INSERT ON "schedule_block_deletions" TO omnisalud_app;
