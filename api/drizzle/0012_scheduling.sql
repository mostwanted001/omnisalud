CREATE TABLE "chairs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"clinic_id" uuid NOT NULL,
	"branch_id" uuid NOT NULL,
	"name" text NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "chairs_clinica_sucursal_id_unico" UNIQUE("clinic_id","branch_id","id"),
	CONSTRAINT "chairs_sort_order_rango" CHECK ("chairs"."sort_order" >= 0),
	CONSTRAINT "chairs_name_largo" CHECK (char_length("chairs"."name") BETWEEN 1 AND 100)
);
--> statement-breakpoint
ALTER TABLE "chairs" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "professional_schedules" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"clinic_id" uuid NOT NULL,
	"branch_id" uuid NOT NULL,
	"professional_id" uuid NOT NULL,
	"weekday" smallint NOT NULL,
	"start_time" time NOT NULL,
	"end_time" time NOT NULL,
	"slot_minutes" smallint DEFAULT 15 NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "professional_schedules_weekday_rango" CHECK ("professional_schedules"."weekday" BETWEEN 1 AND 7),
	CONSTRAINT "professional_schedules_slot_minutes_rango" CHECK ("professional_schedules"."slot_minutes" BETWEEN 5 AND 120),
	CONSTRAINT "professional_schedules_orden" CHECK ("professional_schedules"."end_time" > "professional_schedules"."start_time"),
	CONSTRAINT "professional_schedules_minutos_enteros" CHECK (
    extract(second FROM "professional_schedules"."start_time") = 0 AND extract(second FROM "professional_schedules"."end_time") = 0
    AND "professional_schedules"."end_time" < time '24:00'),
	CONSTRAINT "professional_schedules_cabe_intervalo" CHECK ("professional_schedules"."end_time" - "professional_schedules"."start_time" >= make_interval(mins => "professional_schedules"."slot_minutes"))
);
--> statement-breakpoint
ALTER TABLE "professional_schedules" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "schedule_block_deletions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"clinic_id" uuid NOT NULL,
	"block_id" uuid NOT NULL,
	"branch_id" uuid NOT NULL,
	"starts_at" timestamp with time zone NOT NULL,
	"ends_at" timestamp with time zone NOT NULL,
	"professional_id" uuid,
	"chair_id" uuid,
	"block_created_by" uuid NOT NULL,
	"deleted_by" uuid NOT NULL,
	"deleted_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "schedule_block_deletions" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "schedule_blocks" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"clinic_id" uuid NOT NULL,
	"branch_id" uuid NOT NULL,
	"starts_at" timestamp with time zone NOT NULL,
	"ends_at" timestamp with time zone NOT NULL,
	"reason" text NOT NULL,
	"professional_id" uuid,
	"chair_id" uuid,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "schedule_blocks_orden" CHECK ("schedule_blocks"."ends_at" > "schedule_blocks"."starts_at"),
	CONSTRAINT "schedule_blocks_duracion_maxima" CHECK ("schedule_blocks"."ends_at" - "schedule_blocks"."starts_at" <= interval '366 days'),
	CONSTRAINT "schedule_blocks_un_solo_alcance" CHECK ("schedule_blocks"."professional_id" IS NULL OR "schedule_blocks"."chair_id" IS NULL),
	CONSTRAINT "schedule_blocks_reason_largo" CHECK (char_length("schedule_blocks"."reason") BETWEEN 1 AND 200)
);
--> statement-breakpoint
ALTER TABLE "schedule_blocks" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "chairs" ADD CONSTRAINT "chairs_clinic_id_clinics_id_fk" FOREIGN KEY ("clinic_id") REFERENCES "public"."clinics"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chairs" ADD CONSTRAINT "chairs_sucursal_fk" FOREIGN KEY ("clinic_id","branch_id") REFERENCES "public"."branches"("clinic_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "professional_schedules" ADD CONSTRAINT "professional_schedules_clinic_id_clinics_id_fk" FOREIGN KEY ("clinic_id") REFERENCES "public"."clinics"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "professional_schedules" ADD CONSTRAINT "professional_schedules_sucursal_fk" FOREIGN KEY ("clinic_id","branch_id") REFERENCES "public"."branches"("clinic_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "professional_schedules" ADD CONSTRAINT "professional_schedules_profesional_fk" FOREIGN KEY ("clinic_id","professional_id") REFERENCES "public"."clinic_members"("clinic_id","user_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "schedule_block_deletions" ADD CONSTRAINT "schedule_block_deletions_clinic_id_clinics_id_fk" FOREIGN KEY ("clinic_id") REFERENCES "public"."clinics"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "schedule_block_deletions" ADD CONSTRAINT "schedule_block_deletions_sucursal_fk" FOREIGN KEY ("clinic_id","branch_id") REFERENCES "public"."branches"("clinic_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "schedule_block_deletions" ADD CONSTRAINT "schedule_block_deletions_profesional_fk" FOREIGN KEY ("clinic_id","professional_id") REFERENCES "public"."clinic_members"("clinic_id","user_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "schedule_block_deletions" ADD CONSTRAINT "schedule_block_deletions_sillon_fk" FOREIGN KEY ("clinic_id","branch_id","chair_id") REFERENCES "public"."chairs"("clinic_id","branch_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "schedule_block_deletions" ADD CONSTRAINT "schedule_block_deletions_creador_fk" FOREIGN KEY ("clinic_id","block_created_by") REFERENCES "public"."clinic_members"("clinic_id","user_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "schedule_block_deletions" ADD CONSTRAINT "schedule_block_deletions_autor_fk" FOREIGN KEY ("clinic_id","deleted_by") REFERENCES "public"."clinic_members"("clinic_id","user_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "schedule_blocks" ADD CONSTRAINT "schedule_blocks_clinic_id_clinics_id_fk" FOREIGN KEY ("clinic_id") REFERENCES "public"."clinics"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "schedule_blocks" ADD CONSTRAINT "schedule_blocks_sucursal_fk" FOREIGN KEY ("clinic_id","branch_id") REFERENCES "public"."branches"("clinic_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "schedule_blocks" ADD CONSTRAINT "schedule_blocks_profesional_fk" FOREIGN KEY ("clinic_id","professional_id") REFERENCES "public"."clinic_members"("clinic_id","user_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "schedule_blocks" ADD CONSTRAINT "schedule_blocks_sillon_fk" FOREIGN KEY ("clinic_id","branch_id","chair_id") REFERENCES "public"."chairs"("clinic_id","branch_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "schedule_blocks" ADD CONSTRAINT "schedule_blocks_autor_miembro_fk" FOREIGN KEY ("clinic_id","created_by") REFERENCES "public"."clinic_members"("clinic_id","user_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "chairs_nombre_activo_unico" ON "chairs" USING btree ("branch_id",lower("name")) WHERE "chairs"."is_active";--> statement-breakpoint
CREATE INDEX "professional_schedules_sucursal_idx" ON "professional_schedules" USING btree ("clinic_id","branch_id","professional_id");--> statement-breakpoint
CREATE INDEX "schedule_block_deletions_fecha_idx" ON "schedule_block_deletions" USING btree ("clinic_id","deleted_at");--> statement-breakpoint
CREATE INDEX "schedule_blocks_sucursal_inicio_idx" ON "schedule_blocks" USING btree ("clinic_id","branch_id","starts_at");--> statement-breakpoint
CREATE POLICY "chairs_ver" ON "chairs" AS PERMISSIVE FOR SELECT TO "omnisalud_app" USING ("chairs"."clinic_id" = app_clinic_id());--> statement-breakpoint
CREATE POLICY "chairs_crear" ON "chairs" AS PERMISSIVE FOR INSERT TO "omnisalud_app" WITH CHECK ("chairs"."clinic_id" = app_clinic_id());--> statement-breakpoint
CREATE POLICY "chairs_editar" ON "chairs" AS PERMISSIVE FOR UPDATE TO "omnisalud_app" USING ("chairs"."clinic_id" = app_clinic_id()) WITH CHECK ("chairs"."clinic_id" = app_clinic_id());--> statement-breakpoint
CREATE POLICY "professional_schedules_ver" ON "professional_schedules" AS PERMISSIVE FOR SELECT TO "omnisalud_app" USING ("professional_schedules"."clinic_id" = app_clinic_id());--> statement-breakpoint
CREATE POLICY "professional_schedules_crear" ON "professional_schedules" AS PERMISSIVE FOR INSERT TO "omnisalud_app" WITH CHECK ("professional_schedules"."clinic_id" = app_clinic_id());--> statement-breakpoint
CREATE POLICY "professional_schedules_editar" ON "professional_schedules" AS PERMISSIVE FOR UPDATE TO "omnisalud_app" USING ("professional_schedules"."clinic_id" = app_clinic_id()) WITH CHECK ("professional_schedules"."clinic_id" = app_clinic_id());--> statement-breakpoint
CREATE POLICY "schedule_block_deletions_registrar" ON "schedule_block_deletions" AS PERMISSIVE FOR INSERT TO "omnisalud_app" WITH CHECK ("schedule_block_deletions"."clinic_id" = app_clinic_id() AND "schedule_block_deletions"."deleted_by" = app_user_id());--> statement-breakpoint
CREATE POLICY "schedule_blocks_ver" ON "schedule_blocks" AS PERMISSIVE FOR SELECT TO "omnisalud_app" USING ("schedule_blocks"."clinic_id" = app_clinic_id());--> statement-breakpoint
CREATE POLICY "schedule_blocks_crear" ON "schedule_blocks" AS PERMISSIVE FOR INSERT TO "omnisalud_app" WITH CHECK ("schedule_blocks"."clinic_id" = app_clinic_id());--> statement-breakpoint
CREATE POLICY "schedule_blocks_quitar" ON "schedule_blocks" AS PERMISSIVE FOR DELETE TO "omnisalud_app" USING ("schedule_blocks"."clinic_id" = app_clinic_id());