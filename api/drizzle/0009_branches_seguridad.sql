-- Custom SQL migration file, put your code below! --

-- Complemento de 0008_branches con lo que drizzle no expresa en schema.ts.

-- 1. Backfills. Van ANTES del FORCE: las políticas son solo TO omnisalud_app, así que con
--    FORCE un dueño no superusuario ya no podría insertar. En una base vacía no hacen nada.

-- Cada clínica existente queda con su sucursal principal
INSERT INTO "branches" (clinic_id, name, is_main)
SELECT c.id, 'Casa matriz', true
FROM clinics c;
--> statement-breakpoint
-- Todos los miembros (admin e inactivos incluidos) quedan asignados a la Casa matriz:
-- nadie pierde acceso, ni al reactivarlo ni si un admin cambia de rol.
INSERT INTO "member_branches" (clinic_id, user_id, branch_id)
SELECT m.clinic_id, m.user_id, b.id
FROM clinic_members m
JOIN branches b ON b.clinic_id = m.clinic_id AND b.is_main;
--> statement-breakpoint

-- 2. RLS también para el dueño de las tablas (igual que patients en 0006)
ALTER TABLE "branches" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "member_branches" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint

-- 3. Permisos de branches. Las sucursales se archivan (is_active), no se borran.
REVOKE DELETE, TRUNCATE ON "branches" FROM omnisalud_app;
--> statement-breakpoint
-- Solo columnas editables e is_active (archivar). Nunca id, clinic_id, is_main ni
-- created_at. updated_at lo pone el trigger.
REVOKE UPDATE ON "branches" FROM omnisalud_app;
--> statement-breakpoint
GRANT UPDATE (name, address, commune, city, phone, is_active) ON "branches" TO omnisalud_app;
--> statement-breakpoint

-- 4. Permisos de member_branches. Una asignación se crea o se quita, no se edita.
REVOKE UPDATE, TRUNCATE ON "member_branches" FROM omnisalud_app;
--> statement-breakpoint
-- EXCEPCIÓN JUSTIFICADA a la regla 4 (sin DELETE por defecto): member_branches es una
-- asignación de acceso, no un dato clínico. Quitarla debe revocar el acceso de inmediato y
-- no hay historial que conservar. La política member_branches_quitar lo limita a la clínica.
GRANT DELETE ON "member_branches" TO omnisalud_app;
--> statement-breakpoint

-- 5. updated_at automático, con la función de 0006
CREATE TRIGGER branches_updated_at
  BEFORE UPDATE ON "branches"
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();
