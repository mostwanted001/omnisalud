-- Custom SQL migration file, put your code below! --

-- Rol vigente de un usuario en una clínica. Lo usa JwtAuthGuard en cada request
-- para no confiar en el rol del JWT: si el usuario o su membresía se desactivan,
-- o cambia su rol, el efecto es inmediato aunque el token siga vigente.
-- Devuelve NULL si no hay membresía, o si el usuario o la membresía están inactivos.
-- Busca por la PK (clinic_id, user_id) de clinic_members y la PK de users.
CREATE FUNCTION auth_membership(p_user_id uuid, p_clinic_id uuid)
RETURNS member_role
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT m.role
  FROM clinic_members m
  JOIN users u ON u.id = m.user_id
  WHERE m.user_id = p_user_id
    AND m.clinic_id = p_clinic_id
    AND m.is_active
    AND u.is_active
$$;
--> statement-breakpoint
-- Explícito: SECURITY DEFINER corre con los permisos del dueño. Debe ser el rol
-- de migraciones (dueño de las tablas), nunca la app.
ALTER FUNCTION auth_membership(uuid, uuid) OWNER TO omnisalud_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION auth_membership(uuid, uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION auth_membership(uuid, uuid) TO omnisalud_app;
