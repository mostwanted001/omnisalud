ALTER TABLE "users" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "users_ver" ON "users" AS PERMISSIVE FOR SELECT TO "omnisalud_app" USING ("users"."id" = app_user_id() OR EXISTS (
        SELECT 1 FROM clinic_members m
        WHERE m.user_id = "users"."id" AND m.clinic_id = app_clinic_id()
      ));--> statement-breakpoint
CREATE POLICY "users_editar_propio" ON "users" AS PERMISSIVE FOR UPDATE TO "omnisalud_app" USING ("users"."id" = app_user_id()) WITH CHECK ("users"."id" = app_user_id());