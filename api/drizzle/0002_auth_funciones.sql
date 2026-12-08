-- Custom SQL migration file, put your code below! --

CREATE FUNCTION app_user_id() RETURNS uuid
LANGUAGE sql STABLE AS $$
  SELECT NULLIF(current_setting('app.user_id', true), '')::uuid
$$;
--> statement-breakpoint
-- Login: busca UN usuario por email exacto. No permite listar.
CREATE FUNCTION auth_find_user(p_email text)
RETURNS TABLE (id uuid, password_hash text, full_name text, is_active boolean)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT u.id, u.password_hash, u.full_name, u.is_active
  FROM users u
  WHERE lower(u.email) = lower(p_email)
$$;
--> statement-breakpoint
-- Clínicas activas de un usuario (se usa después de validar la clave)
CREATE FUNCTION auth_user_clinics(p_user_id uuid)
RETURNS TABLE (clinic_id uuid, clinic_name text, role member_role)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT c.id, c.name, m.role
  FROM clinic_members m
  JOIN clinics c ON c.id = m.clinic_id
  WHERE m.user_id = p_user_id AND m.is_active
  ORDER BY c.name
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION auth_find_user(text) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION auth_user_clinics(uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION auth_find_user(text) TO omnisalud_app;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION auth_user_clinics(uuid) TO omnisalud_app;
--> statement-breakpoint
-- La app solo puede actualizar estas columnas de users (no email, no is_active)
REVOKE UPDATE ON users FROM omnisalud_app;
--> statement-breakpoint
GRANT UPDATE (full_name, password_hash) ON users TO omnisalud_app;