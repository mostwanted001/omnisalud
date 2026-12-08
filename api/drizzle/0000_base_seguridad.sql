-- Custom SQL migration file, put your code below! --

-- Lee la clínica del request actual. Si no hay, devuelve NULL y RLS no muestra nada.
CREATE FUNCTION app_clinic_id() RETURNS uuid
LANGUAGE sql STABLE AS $$
  SELECT NULLIF(current_setting('app.clinic_id', true), '')::uuid
$$;
--> statement-breakpoint
GRANT USAGE ON SCHEMA public TO omnisalud_app;
--> statement-breakpoint
-- Tablas futuras: la app puede leer, insertar y actualizar. DELETE no (se da caso a caso).
ALTER DEFAULT PRIVILEGES FOR ROLE omnisalud_owner IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE ON TABLES TO omnisalud_app;
--> statement-breakpoint
ALTER DEFAULT PRIVILEGES FOR ROLE omnisalud_owner IN SCHEMA public
  GRANT USAGE, SELECT ON SEQUENCES TO omnisalud_app;