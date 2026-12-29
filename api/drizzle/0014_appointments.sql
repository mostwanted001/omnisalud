CREATE TYPE "public"."appointment_channel" AS ENUM('whatsapp', 'email', 'phone', 'online', 'in_person');--> statement-breakpoint
CREATE TYPE "public"."appointment_status" AS ENUM('scheduled', 'notified', 'confirmed', 'waiting', 'in_progress', 'completed', 'no_show', 'cancelled');--> statement-breakpoint
CREATE TYPE "public"."cancellation_reason" AS ENUM('patient', 'clinic', 'rescheduled');--> statement-breakpoint
CREATE TABLE "appointment_status_history" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"clinic_id" uuid NOT NULL,
	"appointment_id" uuid NOT NULL,
	"from_status" "appointment_status",
	"to_status" "appointment_status" NOT NULL,
	"cancellation_reason" "cancellation_reason",
	"channel" "appointment_channel" NOT NULL,
	"changed_by" uuid NOT NULL,
	"changed_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "appointment_status_history" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "appointments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"clinic_id" uuid NOT NULL,
	"branch_id" uuid NOT NULL,
	"patient_id" uuid NOT NULL,
	"professional_id" uuid NOT NULL,
	"chair_id" uuid NOT NULL,
	"starts_at" timestamp with time zone NOT NULL,
	"ends_at" timestamp with time zone NOT NULL,
	"status" "appointment_status" DEFAULT 'scheduled' NOT NULL,
	"cancellation_reason" "cancellation_reason",
	"channel" "appointment_channel" NOT NULL,
	"notes" text,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "appointments_clinica_id_unico" UNIQUE("clinic_id","id"),
	CONSTRAINT "appointments_orden" CHECK ("appointments"."ends_at" > "appointments"."starts_at"),
	CONSTRAINT "appointments_duracion_maxima" CHECK ("appointments"."ends_at" - "appointments"."starts_at" <= interval '24 hours'),
	CONSTRAINT "appointments_motivo_coherente" CHECK (("appointments"."status" = 'cancelled') = ("appointments"."cancellation_reason" IS NOT NULL)),
	CONSTRAINT "appointments_notes_largo" CHECK (char_length("appointments"."notes") BETWEEN 1 AND 1000)
);
--> statement-breakpoint
ALTER TABLE "appointments" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "appointment_status_history" ADD CONSTRAINT "appointment_status_history_clinic_id_clinics_id_fk" FOREIGN KEY ("clinic_id") REFERENCES "public"."clinics"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "appointment_status_history" ADD CONSTRAINT "appointment_status_history_cita_fk" FOREIGN KEY ("clinic_id","appointment_id") REFERENCES "public"."appointments"("clinic_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "appointment_status_history" ADD CONSTRAINT "appointment_status_history_autor_fk" FOREIGN KEY ("clinic_id","changed_by") REFERENCES "public"."clinic_members"("clinic_id","user_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "appointments" ADD CONSTRAINT "appointments_clinic_id_clinics_id_fk" FOREIGN KEY ("clinic_id") REFERENCES "public"."clinics"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "appointments" ADD CONSTRAINT "appointments_sucursal_fk" FOREIGN KEY ("clinic_id","branch_id") REFERENCES "public"."branches"("clinic_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "appointments" ADD CONSTRAINT "appointments_paciente_fk" FOREIGN KEY ("clinic_id","patient_id") REFERENCES "public"."patients"("clinic_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "appointments" ADD CONSTRAINT "appointments_profesional_fk" FOREIGN KEY ("clinic_id","professional_id") REFERENCES "public"."clinic_members"("clinic_id","user_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "appointments" ADD CONSTRAINT "appointments_sillon_fk" FOREIGN KEY ("clinic_id","branch_id","chair_id") REFERENCES "public"."chairs"("clinic_id","branch_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "appointments" ADD CONSTRAINT "appointments_autor_miembro_fk" FOREIGN KEY ("clinic_id","created_by") REFERENCES "public"."clinic_members"("clinic_id","user_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "appointment_status_history_cita_idx" ON "appointment_status_history" USING btree ("clinic_id","appointment_id","changed_at");--> statement-breakpoint
CREATE INDEX "appointments_sucursal_inicio_idx" ON "appointments" USING btree ("clinic_id","branch_id","starts_at");--> statement-breakpoint
CREATE INDEX "appointments_paciente_inicio_idx" ON "appointments" USING btree ("clinic_id","patient_id","starts_at");--> statement-breakpoint
CREATE POLICY "appointment_status_history_registrar" ON "appointment_status_history" AS PERMISSIVE FOR INSERT TO "omnisalud_app" WITH CHECK ("appointment_status_history"."clinic_id" = app_clinic_id() AND "appointment_status_history"."changed_by" = app_user_id());--> statement-breakpoint
CREATE POLICY "appointments_ver" ON "appointments" AS PERMISSIVE FOR SELECT TO "omnisalud_app" USING ("appointments"."clinic_id" = app_clinic_id());--> statement-breakpoint
CREATE POLICY "appointments_crear" ON "appointments" AS PERMISSIVE FOR INSERT TO "omnisalud_app" WITH CHECK ("appointments"."clinic_id" = app_clinic_id());--> statement-breakpoint
CREATE POLICY "appointments_editar" ON "appointments" AS PERMISSIVE FOR UPDATE TO "omnisalud_app" USING ("appointments"."clinic_id" = app_clinic_id()) WITH CHECK ("appointments"."clinic_id" = app_clinic_id());