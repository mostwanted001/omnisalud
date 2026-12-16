CREATE TYPE "public"."patient_document_type" AS ENUM('rut', 'pasaporte', 'otro');--> statement-breakpoint
CREATE TYPE "public"."patient_insurance" AS ENUM('fonasa', 'isapre', 'particular', 'otra');--> statement-breakpoint
CREATE TYPE "public"."patient_sex" AS ENUM('F', 'M', 'X');--> statement-breakpoint
CREATE TABLE "patients" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"clinic_id" uuid NOT NULL,
	"internal_number" integer NOT NULL,
	"document_type" "patient_document_type" NOT NULL,
	"document_number" text NOT NULL,
	"first_name" text NOT NULL,
	"last_name" text NOT NULL,
	"social_name" text,
	"birth_date" date,
	"sex" "patient_sex",
	"mobile_phone" text,
	"phone" text,
	"email" text,
	"address" text,
	"commune" text,
	"city" text,
	"occupation" text,
	"insurance" "patient_insurance",
	"referral_source" text,
	"notes" text,
	"guardian_name" text,
	"guardian_document" text,
	"guardian_phone" text,
	"guardian_relationship" text,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid NOT NULL,
	CONSTRAINT "patients_documento_unico" UNIQUE("clinic_id","document_type","document_number"),
	CONSTRAINT "patients_numero_interno_unico" UNIQUE("clinic_id","internal_number"),
	CONSTRAINT "patients_clinica_id_unico" UNIQUE("clinic_id","id"),
	CONSTRAINT "patients_numero_interno_positivo" CHECK ("patients"."internal_number" > 0),
	CONSTRAINT "patients_rut_formato" CHECK ("patients"."document_type" <> 'rut' OR "patients"."document_number" ~ '^[1-9][0-9]{0,7}-[0-9K]$'),
	CONSTRAINT "patients_document_number_largo" CHECK (char_length("patients"."document_number") BETWEEN 1 AND 20),
	CONSTRAINT "patients_first_name_largo" CHECK (char_length("patients"."first_name") BETWEEN 1 AND 100),
	CONSTRAINT "patients_last_name_largo" CHECK (char_length("patients"."last_name") BETWEEN 1 AND 100),
	CONSTRAINT "patients_social_name_largo" CHECK (char_length("patients"."social_name") <= 100),
	CONSTRAINT "patients_mobile_phone_largo" CHECK (char_length("patients"."mobile_phone") <= 16),
	CONSTRAINT "patients_phone_largo" CHECK (char_length("patients"."phone") <= 20),
	CONSTRAINT "patients_email_largo" CHECK (char_length("patients"."email") <= 254),
	CONSTRAINT "patients_address_largo" CHECK (char_length("patients"."address") <= 200),
	CONSTRAINT "patients_commune_largo" CHECK (char_length("patients"."commune") <= 100),
	CONSTRAINT "patients_city_largo" CHECK (char_length("patients"."city") <= 100),
	CONSTRAINT "patients_occupation_largo" CHECK (char_length("patients"."occupation") <= 100),
	CONSTRAINT "patients_referral_source_largo" CHECK (char_length("patients"."referral_source") <= 100),
	CONSTRAINT "patients_notes_largo" CHECK (char_length("patients"."notes") <= 1000),
	CONSTRAINT "patients_guardian_name_largo" CHECK (char_length("patients"."guardian_name") <= 200),
	CONSTRAINT "patients_guardian_document_largo" CHECK (char_length("patients"."guardian_document") <= 20),
	CONSTRAINT "patients_guardian_phone_largo" CHECK (char_length("patients"."guardian_phone") <= 20),
	CONSTRAINT "patients_guardian_relationship_largo" CHECK (char_length("patients"."guardian_relationship") <= 50)
);
--> statement-breakpoint
ALTER TABLE "patients" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "patients" ADD CONSTRAINT "patients_clinic_id_clinics_id_fk" FOREIGN KEY ("clinic_id") REFERENCES "public"."clinics"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "patients" ADD CONSTRAINT "patients_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "patients" ADD CONSTRAINT "patients_autor_miembro_fk" FOREIGN KEY ("clinic_id","created_by") REFERENCES "public"."clinic_members"("clinic_id","user_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "patients_apellido_nombre_idx" ON "patients" USING btree ("clinic_id","last_name","first_name");--> statement-breakpoint
CREATE INDEX "clinic_members_user_id_idx" ON "clinic_members" USING btree ("user_id");--> statement-breakpoint
CREATE POLICY "patients_ver" ON "patients" AS PERMISSIVE FOR SELECT TO "omnisalud_app" USING ("patients"."clinic_id" = app_clinic_id());--> statement-breakpoint
CREATE POLICY "patients_crear" ON "patients" AS PERMISSIVE FOR INSERT TO "omnisalud_app" WITH CHECK ("patients"."clinic_id" = app_clinic_id());--> statement-breakpoint
CREATE POLICY "patients_editar" ON "patients" AS PERMISSIVE FOR UPDATE TO "omnisalud_app" USING ("patients"."clinic_id" = app_clinic_id()) WITH CHECK ("patients"."clinic_id" = app_clinic_id());