-- Custom SQL migration file, put your code below! --

-- Complemento de 0014_appointments con lo que drizzle no expresa en schema.ts.

-- 1. Citas sin traslape. btree_gist ya la instaló 0013. El rango excluye el final: una cita de
--    10:00 a 10:30 y otra de 10:30 a 11:00 no se traslapan. Las canceladas no cuentan, así que
--    volver a activar una cancelada también se comprueba.
-- El profesional, en toda la clínica: no puede estar en dos sucursales a la vez
ALTER TABLE "appointments" ADD CONSTRAINT "appointments_profesional_sin_traslape"
  EXCLUDE USING gist (
    clinic_id WITH =,
    professional_id WITH =,
    tstzrange(starts_at, ends_at) WITH &&
  ) WHERE (status <> 'cancelled');
--> statement-breakpoint
ALTER TABLE "appointments" ADD CONSTRAINT "appointments_sillon_sin_traslape"
  EXCLUDE USING gist (
    clinic_id WITH =,
    chair_id WITH =,
    tstzrange(starts_at, ends_at) WITH &&
  ) WHERE (status <> 'cancelled');
--> statement-breakpoint

-- 2. Historial de estados, en la misma transacción que el cambio. El autor es app.user_id (lo
--    fija withClinic). Sin él, changed_by queda NULL y la escritura falla, también para el
--    dueño: ningún cambio de estado queda sin registrar. No es SECURITY DEFINER: inserta con
--    los permisos y el RLS de quien cambia la cita.
CREATE FUNCTION appointments_log_status() RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  INSERT INTO appointment_status_history
    (clinic_id, appointment_id, from_status, to_status, cancellation_reason, channel, changed_by)
  VALUES
    -- Al crear la cita, OLD es NULL y from_status queda NULL
    (NEW.clinic_id, NEW.id, OLD.status, NEW.status, NEW.cancellation_reason, NEW.channel, app_user_id());
  RETURN NULL; -- AFTER: el valor devuelto se ignora
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION appointments_log_status() FROM PUBLIC, omnisalud_app;
--> statement-breakpoint
CREATE TRIGGER appointments_log_creation
  AFTER INSERT ON "appointments"
  FOR EACH ROW EXECUTE FUNCTION appointments_log_status();
--> statement-breakpoint
-- También si cambian solo el motivo o el canal (p. ej. notificada otra vez, por otro medio)
CREATE TRIGGER appointments_log_status
  AFTER UPDATE ON "appointments"
  FOR EACH ROW
  WHEN ((OLD.status, OLD.cancellation_reason, OLD.channel)
    IS DISTINCT FROM (NEW.status, NEW.cancellation_reason, NEW.channel))
  EXECUTE FUNCTION appointments_log_status();
--> statement-breakpoint

-- 3. updated_at automático, con la función de 0006, y RLS también para el dueño
CREATE TRIGGER appointments_updated_at
  BEFORE UPDATE ON "appointments"
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();
--> statement-breakpoint
ALTER TABLE "appointments" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "appointment_status_history" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint

-- 4. Mínimo privilegio (regla 4). Una cita se cancela (status), no se borra: sin DELETE.
--    UPDATE solo por columna. Son inmutables la clínica, la sucursal, el paciente, el autor y
--    las fechas de auditoría: para cambiar de paciente o de sucursal se cancela y se crea otra.
REVOKE DELETE, TRUNCATE, UPDATE ON "appointments" FROM omnisalud_app;
--> statement-breakpoint
GRANT UPDATE (professional_id, chair_id, starts_at, ends_at, status, cancellation_reason, channel, notes)
  ON "appointments" TO omnisalud_app;
--> statement-breakpoint
-- El historial solo crece: la app inserta (vía los triggers) y no puede leerlo ni alterarlo.
-- Cuando exista una pantalla que lo muestre, otra migración dará SELECT con su política.
REVOKE ALL ON "appointment_status_history" FROM omnisalud_app;
--> statement-breakpoint
GRANT INSERT ON "appointment_status_history" TO omnisalud_app;
