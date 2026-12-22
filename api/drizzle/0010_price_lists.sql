CREATE TYPE "public"."pricing_mode" AS ENUM('fixed', 'vr');--> statement-breakpoint
CREATE TYPE "public"."service_kind" AS ENUM('clinical', 'laboratory');--> statement-breakpoint
CREATE TABLE "price_list_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"clinic_id" uuid NOT NULL,
	"price_list_id" uuid NOT NULL,
	"service_id" uuid NOT NULL,
	"pricing_mode" "pricing_mode" NOT NULL,
	"price_clp" integer,
	"vr_units" numeric(10, 2),
	"allows_discount" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "price_list_items_prestacion_unica" UNIQUE("price_list_id","service_id"),
	CONSTRAINT "price_list_items_price_clp_rango" CHECK ("price_list_items"."price_clp" BETWEEN 0 AND 1000000000),
	CONSTRAINT "price_list_items_vr_units_rango" CHECK ("price_list_items"."vr_units" BETWEEN 0 AND 99999.99),
	CONSTRAINT "price_list_items_modo_coherente" CHECK ((
    "price_list_items"."pricing_mode" = 'fixed' AND "price_list_items"."price_clp" IS NOT NULL AND "price_list_items"."vr_units" IS NULL
  ) OR (
    "price_list_items"."pricing_mode" = 'vr' AND "price_list_items"."price_clp" IS NULL AND "price_list_items"."vr_units" IS NOT NULL
  ))
);
--> statement-breakpoint
ALTER TABLE "price_list_items" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "price_lists" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"clinic_id" uuid NOT NULL,
	"name" text NOT NULL,
	"professional_id" uuid,
	"is_default" boolean DEFAULT false NOT NULL,
	"valid_from" date,
	"valid_to" date,
	"vr_value_clp" integer,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "price_lists_clinica_id_unico" UNIQUE("clinic_id","id"),
	CONSTRAINT "price_lists_name_largo" CHECK (char_length("price_lists"."name") BETWEEN 1 AND 100),
	CONSTRAINT "price_lists_vr_value_clp_rango" CHECK ("price_lists"."vr_value_clp" BETWEEN 1 AND 10000000),
	CONSTRAINT "price_lists_vigencia_orden" CHECK ("price_lists"."valid_to" >= "price_lists"."valid_from"),
	CONSTRAINT "price_lists_defecto_activo" CHECK (NOT "price_lists"."is_default" OR "price_lists"."is_active"),
	CONSTRAINT "price_lists_defecto_sin_vigencia" CHECK (NOT "price_lists"."is_default" OR ("price_lists"."valid_from" IS NULL AND "price_lists"."valid_to" IS NULL))
);
--> statement-breakpoint
ALTER TABLE "price_lists" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "service_categories" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"clinic_id" uuid NOT NULL,
	"name" text NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "service_categories_clinica_id_unico" UNIQUE("clinic_id","id"),
	CONSTRAINT "service_categories_sort_order_rango" CHECK ("service_categories"."sort_order" >= 0),
	CONSTRAINT "service_categories_name_largo" CHECK (char_length("service_categories"."name") BETWEEN 1 AND 100)
);
--> statement-breakpoint
ALTER TABLE "service_categories" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "services" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"clinic_id" uuid NOT NULL,
	"category_id" uuid NOT NULL,
	"name" text NOT NULL,
	"code" text,
	"kind" "service_kind" NOT NULL,
	"duration_min" integer,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid NOT NULL,
	CONSTRAINT "services_clinica_id_unico" UNIQUE("clinic_id","id"),
	CONSTRAINT "services_name_largo" CHECK (char_length("services"."name") BETWEEN 1 AND 200),
	CONSTRAINT "services_code_largo" CHECK (char_length("services"."code") BETWEEN 1 AND 30),
	CONSTRAINT "services_duration_min_rango" CHECK ("services"."duration_min" BETWEEN 1 AND 1440)
);
--> statement-breakpoint
ALTER TABLE "services" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "price_list_items" ADD CONSTRAINT "price_list_items_clinic_id_clinics_id_fk" FOREIGN KEY ("clinic_id") REFERENCES "public"."clinics"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "price_list_items" ADD CONSTRAINT "price_list_items_arancel_fk" FOREIGN KEY ("clinic_id","price_list_id") REFERENCES "public"."price_lists"("clinic_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "price_list_items" ADD CONSTRAINT "price_list_items_prestacion_fk" FOREIGN KEY ("clinic_id","service_id") REFERENCES "public"."services"("clinic_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "price_lists" ADD CONSTRAINT "price_lists_clinic_id_clinics_id_fk" FOREIGN KEY ("clinic_id") REFERENCES "public"."clinics"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "price_lists" ADD CONSTRAINT "price_lists_profesional_fk" FOREIGN KEY ("clinic_id","professional_id") REFERENCES "public"."clinic_members"("clinic_id","user_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "service_categories" ADD CONSTRAINT "service_categories_clinic_id_clinics_id_fk" FOREIGN KEY ("clinic_id") REFERENCES "public"."clinics"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "services" ADD CONSTRAINT "services_clinic_id_clinics_id_fk" FOREIGN KEY ("clinic_id") REFERENCES "public"."clinics"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "services" ADD CONSTRAINT "services_categoria_fk" FOREIGN KEY ("clinic_id","category_id") REFERENCES "public"."service_categories"("clinic_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "services" ADD CONSTRAINT "services_autor_miembro_fk" FOREIGN KEY ("clinic_id","created_by") REFERENCES "public"."clinic_members"("clinic_id","user_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "price_list_items_prestacion_idx" ON "price_list_items" USING btree ("clinic_id","service_id");--> statement-breakpoint
CREATE UNIQUE INDEX "price_lists_defecto_clinica_unico" ON "price_lists" USING btree ("clinic_id") WHERE "price_lists"."is_default" AND "price_lists"."is_active" AND "price_lists"."professional_id" IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "price_lists_defecto_profesional_unico" ON "price_lists" USING btree ("clinic_id","professional_id") WHERE "price_lists"."is_default" AND "price_lists"."is_active" AND "price_lists"."professional_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "price_lists_profesional_idx" ON "price_lists" USING btree ("clinic_id","professional_id");--> statement-breakpoint
CREATE UNIQUE INDEX "service_categories_nombre_unico" ON "service_categories" USING btree ("clinic_id",lower("name"));--> statement-breakpoint
CREATE UNIQUE INDEX "services_nombre_activo_unico" ON "services" USING btree ("clinic_id",lower("name")) WHERE "services"."is_active";--> statement-breakpoint
CREATE INDEX "services_categoria_idx" ON "services" USING btree ("clinic_id","category_id");--> statement-breakpoint
CREATE POLICY "price_list_items_ver" ON "price_list_items" AS PERMISSIVE FOR SELECT TO "omnisalud_app" USING ("price_list_items"."clinic_id" = app_clinic_id());--> statement-breakpoint
CREATE POLICY "price_list_items_crear" ON "price_list_items" AS PERMISSIVE FOR INSERT TO "omnisalud_app" WITH CHECK ("price_list_items"."clinic_id" = app_clinic_id());--> statement-breakpoint
CREATE POLICY "price_list_items_editar" ON "price_list_items" AS PERMISSIVE FOR UPDATE TO "omnisalud_app" USING ("price_list_items"."clinic_id" = app_clinic_id()) WITH CHECK ("price_list_items"."clinic_id" = app_clinic_id());--> statement-breakpoint
CREATE POLICY "price_list_items_quitar" ON "price_list_items" AS PERMISSIVE FOR DELETE TO "omnisalud_app" USING ("price_list_items"."clinic_id" = app_clinic_id());--> statement-breakpoint
CREATE POLICY "price_lists_ver" ON "price_lists" AS PERMISSIVE FOR SELECT TO "omnisalud_app" USING ("price_lists"."clinic_id" = app_clinic_id());--> statement-breakpoint
CREATE POLICY "price_lists_crear" ON "price_lists" AS PERMISSIVE FOR INSERT TO "omnisalud_app" WITH CHECK ("price_lists"."clinic_id" = app_clinic_id());--> statement-breakpoint
CREATE POLICY "price_lists_editar" ON "price_lists" AS PERMISSIVE FOR UPDATE TO "omnisalud_app" USING ("price_lists"."clinic_id" = app_clinic_id()) WITH CHECK ("price_lists"."clinic_id" = app_clinic_id());--> statement-breakpoint
CREATE POLICY "service_categories_ver" ON "service_categories" AS PERMISSIVE FOR SELECT TO "omnisalud_app" USING ("service_categories"."clinic_id" = app_clinic_id());--> statement-breakpoint
CREATE POLICY "service_categories_crear" ON "service_categories" AS PERMISSIVE FOR INSERT TO "omnisalud_app" WITH CHECK ("service_categories"."clinic_id" = app_clinic_id());--> statement-breakpoint
CREATE POLICY "service_categories_editar" ON "service_categories" AS PERMISSIVE FOR UPDATE TO "omnisalud_app" USING ("service_categories"."clinic_id" = app_clinic_id()) WITH CHECK ("service_categories"."clinic_id" = app_clinic_id());--> statement-breakpoint
CREATE POLICY "services_ver" ON "services" AS PERMISSIVE FOR SELECT TO "omnisalud_app" USING ("services"."clinic_id" = app_clinic_id());--> statement-breakpoint
CREATE POLICY "services_crear" ON "services" AS PERMISSIVE FOR INSERT TO "omnisalud_app" WITH CHECK ("services"."clinic_id" = app_clinic_id());--> statement-breakpoint
CREATE POLICY "services_editar" ON "services" AS PERMISSIVE FOR UPDATE TO "omnisalud_app" USING ("services"."clinic_id" = app_clinic_id()) WITH CHECK ("services"."clinic_id" = app_clinic_id());