CREATE TABLE "branches" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"clinic_id" uuid NOT NULL,
	"name" text NOT NULL,
	"address" text,
	"commune" text,
	"city" text,
	"phone" text,
	"is_main" boolean DEFAULT false NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "branches_clinica_id_unico" UNIQUE("clinic_id","id"),
	CONSTRAINT "branches_principal_activa" CHECK (NOT "branches"."is_main" OR "branches"."is_active"),
	CONSTRAINT "branches_name_largo" CHECK (char_length("branches"."name") BETWEEN 1 AND 100),
	CONSTRAINT "branches_address_largo" CHECK (char_length("branches"."address") <= 200),
	CONSTRAINT "branches_commune_largo" CHECK (char_length("branches"."commune") <= 100),
	CONSTRAINT "branches_city_largo" CHECK (char_length("branches"."city") <= 100),
	CONSTRAINT "branches_phone_largo" CHECK (char_length("branches"."phone") <= 20)
);
--> statement-breakpoint
ALTER TABLE "branches" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "member_branches" (
	"clinic_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"branch_id" uuid NOT NULL,
	CONSTRAINT "member_branches_clinic_id_user_id_branch_id_pk" PRIMARY KEY("clinic_id","user_id","branch_id")
);
--> statement-breakpoint
ALTER TABLE "member_branches" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "branches" ADD CONSTRAINT "branches_clinic_id_clinics_id_fk" FOREIGN KEY ("clinic_id") REFERENCES "public"."clinics"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "member_branches" ADD CONSTRAINT "member_branches_miembro_fk" FOREIGN KEY ("clinic_id","user_id") REFERENCES "public"."clinic_members"("clinic_id","user_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "member_branches" ADD CONSTRAINT "member_branches_sucursal_fk" FOREIGN KEY ("clinic_id","branch_id") REFERENCES "public"."branches"("clinic_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "branches_principal_unica" ON "branches" USING btree ("clinic_id") WHERE "branches"."is_main";--> statement-breakpoint
CREATE INDEX "member_branches_sucursal_idx" ON "member_branches" USING btree ("clinic_id","branch_id");--> statement-breakpoint
CREATE POLICY "branches_ver" ON "branches" AS PERMISSIVE FOR SELECT TO "omnisalud_app" USING ("branches"."clinic_id" = app_clinic_id());--> statement-breakpoint
CREATE POLICY "branches_crear" ON "branches" AS PERMISSIVE FOR INSERT TO "omnisalud_app" WITH CHECK ("branches"."clinic_id" = app_clinic_id());--> statement-breakpoint
CREATE POLICY "branches_editar" ON "branches" AS PERMISSIVE FOR UPDATE TO "omnisalud_app" USING ("branches"."clinic_id" = app_clinic_id()) WITH CHECK ("branches"."clinic_id" = app_clinic_id());--> statement-breakpoint
CREATE POLICY "member_branches_ver" ON "member_branches" AS PERMISSIVE FOR SELECT TO "omnisalud_app" USING ("member_branches"."clinic_id" = app_clinic_id());--> statement-breakpoint
CREATE POLICY "member_branches_crear" ON "member_branches" AS PERMISSIVE FOR INSERT TO "omnisalud_app" WITH CHECK ("member_branches"."clinic_id" = app_clinic_id());--> statement-breakpoint
CREATE POLICY "member_branches_quitar" ON "member_branches" AS PERMISSIVE FOR DELETE TO "omnisalud_app" USING ("member_branches"."clinic_id" = app_clinic_id());