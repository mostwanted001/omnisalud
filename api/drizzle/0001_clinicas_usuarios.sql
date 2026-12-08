CREATE TYPE "public"."member_role" AS ENUM('admin', 'dentist', 'assistant', 'reception');--> statement-breakpoint
CREATE TABLE "clinic_members" (
	"clinic_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"role" "member_role" NOT NULL,
	"specialty" text,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "clinic_members_clinic_id_user_id_pk" PRIMARY KEY("clinic_id","user_id")
);
--> statement-breakpoint
ALTER TABLE "clinic_members" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "clinics" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"rut" text,
	"timezone" text DEFAULT 'America/Santiago' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "clinics_rut_unique" UNIQUE("rut")
);
--> statement-breakpoint
ALTER TABLE "clinics" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "users" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"email" text NOT NULL,
	"password_hash" text NOT NULL,
	"full_name" text NOT NULL,
	"rut" text,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "clinic_members" ADD CONSTRAINT "clinic_members_clinic_id_clinics_id_fk" FOREIGN KEY ("clinic_id") REFERENCES "public"."clinics"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "clinic_members" ADD CONSTRAINT "clinic_members_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "users_email_unico" ON "users" USING btree (lower("email"));--> statement-breakpoint
CREATE POLICY "clinic_members_aislamiento" ON "clinic_members" AS PERMISSIVE FOR ALL TO "omnisalud_app" USING ("clinic_members"."clinic_id" = app_clinic_id()) WITH CHECK ("clinic_members"."clinic_id" = app_clinic_id());--> statement-breakpoint
CREATE POLICY "clinics_aislamiento" ON "clinics" AS PERMISSIVE FOR ALL TO "omnisalud_app" USING ("clinics"."id" = app_clinic_id()) WITH CHECK ("clinics"."id" = app_clinic_id());