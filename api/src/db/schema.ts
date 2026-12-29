import { sql } from 'drizzle-orm';
import {
  pgTable, pgEnum, pgRole, pgPolicy,
  uuid, text, boolean, timestamp, date, time, integer, smallint, numeric, primaryKey, uniqueIndex, unique, index,
  foreignKey, check,
  type AnyPgColumn,
} from 'drizzle-orm/pg-core';
import {
  APPOINTMENT_CHANNELS, APPOINTMENT_MAX_HOURS, APPOINTMENT_NOTES_MAX, APPOINTMENT_STATUSES, CANCELLATION_REASONS,
} from '../../../shared/src/appointments';
import { BRANCH_LIMITS } from '../../../shared/src/branches';
import { CLINIC_LIMITS, CLINIC_SLUG_PATTERN, CLINIC_STATUSES } from '../../../shared/src/clinics';
import {
  PATIENT_DOCUMENT_TYPES, PATIENT_INSURANCES, PATIENT_LIMITS, PATIENT_SEXES,
} from '../../../shared/src/patients';
import { RUT_NORMALIZED_PATTERN } from '../../../shared/src/rut';
import {
  BLOCK_MAX_DAYS, SCHEDULING_LIMITS, SLOT_MINUTES_DEFAULT, SLOT_MINUTES_MAX, SLOT_MINUTES_MIN,
} from '../../../shared/src/scheduling';
import {
  PRICE_CLP_MAX, PRICING_MODES, SERVICE_KINDS, SERVICE_LIMITS, SERVICE_MAX_DURATION_MIN,
  VR_UNITS_MAX, VR_VALUE_CLP_MAX,
} from '../../../shared/src/services';

// Rol creado en Docker: Drizzle solo lo referencia, no lo crea.
export const appRole = pgRole('omnisalud_app').existing();

// Condición de aislamiento que reutilizan todas las políticas
const deEstaClinica = (col: AnyPgColumn) => sql`${col} = app_clinic_id()`;

/** CHECK char_length(col) <= n (los NULL pasan: un CHECK con resultado NULL no falla) */
const maxLen = (name: string, col: AnyPgColumn, n: number) =>
  check(name, sql`char_length(${col}) <= ${sql.raw(String(n))}`);
/** CHECK de largo entre 1 y n para columnas obligatorias */
const lenBetween = (name: string, col: AnyPgColumn, n: number) =>
  check(name, sql`char_length(${col}) BETWEEN 1 AND ${sql.raw(String(n))}`);
/** CHECK de rango numérico, ambos extremos inclusive (los NULL pasan) */
const numBetween = (name: string, col: AnyPgColumn, min: number, max: number) =>
  check(name, sql`${col} BETWEEN ${sql.raw(String(min))} AND ${sql.raw(String(max))}`);

export const memberRole = pgEnum('member_role', [
  'admin', 'dentist', 'assistant', 'reception',
]);
export const clinicStatus = pgEnum('clinic_status', CLINIC_STATUSES);

// 1 clínica = 1 tenant. La app solo actualiza name, legal_name, tax_id y timezone
// (GRANT UPDATE por columna en 0007): slug, status y trial_ends_at no.
export const clinics = pgTable('clinics', {
  id: uuid('id').primaryKey().defaultRandom(),
  name: text('name').notNull(),
  slug: text('slug').notNull().unique(),
  legalName: text('legal_name'),
  taxId: text('tax_id').unique(), // RUT de la empresa, normalizado ("12345678-5")
  timezone: text('timezone').notNull().default('America/Santiago'),
  status: clinicStatus('status').notNull().default('trial'),
  trialEndsAt: timestamp('trial_ends_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  check('clinics_slug_formato', sql`${t.slug} ~ ${sql.raw(`'${CLINIC_SLUG_PATTERN}'`)}`),
  check('clinics_tax_id_formato', sql`${t.taxId} ~ ${sql.raw(`'${RUT_NORMALIZED_PATTERN}'`)}`),
  maxLen('clinics_legal_name_largo', t.legalName, CLINIC_LIMITS.legalName),
  pgPolicy('clinics_aislamiento', {
    for: 'all', to: appRole,
    using: deEstaClinica(t.id),
    withCheck: deEstaClinica(t.id),
  }),
]);

// Usuarios globales: una misma persona puede trabajar en varias clínicas.
export const users = pgTable('users', {
  id: uuid('id').primaryKey().defaultRandom(),
  email: text('email').notNull(),
  passwordHash: text('password_hash').notNull(),
  fullName: text('full_name').notNull(),
  rut: text('rut'),
  isActive: boolean('is_active').notNull().default(true),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
    uniqueIndex('users_email_unico').on(sql`lower(${t.email})`),
    // Ve su propio usuario, y a los usuarios de la clínica actual
    pgPolicy('users_ver', {
      for: 'select', to: appRole,
      using: sql`${t.id} = app_user_id() OR EXISTS (
        SELECT 1 FROM clinic_members m
        WHERE m.user_id = ${t.id} AND m.clinic_id = app_clinic_id()
      )`,
    }),
    // Solo edita su propio usuario
    pgPolicy('users_editar_propio', {
      for: 'update', to: appRole,
      using: sql`${t.id} = app_user_id()`,
      withCheck: sql`${t.id} = app_user_id()`,
    }),
  ]);

// Quién trabaja en qué clínica y con qué rol
export const clinicMembers = pgTable('clinic_members', {
  clinicId: uuid('clinic_id').notNull().references(() => clinics.id),
  userId: uuid('user_id').notNull().references(() => users.id),
  role: memberRole('role').notNull(),
  specialty: text('specialty'),
  isActive: boolean('is_active').notNull().default(true),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  primaryKey({ columns: [t.clinicId, t.userId] }),
  // auth_user_clinics filtra por user_id y la PK empieza por clinic_id
  index('clinic_members_user_id_idx').on(t.userId),
  pgPolicy('clinic_members_aislamiento', {
    for: 'all', to: appRole,
    using: deEstaClinica(t.clinicId),
    withCheck: deEstaClinica(t.clinicId),
  }),
]);

// ---------------------------------------------------------------------------
// Sucursales
// ---------------------------------------------------------------------------

export const branches = pgTable('branches', {
  id: uuid('id').primaryKey().defaultRandom(),
  clinicId: uuid('clinic_id').notNull().references(() => clinics.id),
  name: text('name').notNull(),
  address: text('address'),
  commune: text('commune'),
  city: text('city'),
  phone: text('phone'),
  isMain: boolean('is_main').notNull().default(false),
  isActive: boolean('is_active').notNull().default(true),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  // La mantiene el trigger branches_updated_at (migración custom)
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  // Destino de las FKs compuestas (clinic_id, branch_id) (regla 5)
  unique('branches_clinica_id_unico').on(t.clinicId, t.id),
  // Como máximo una sucursal principal por clínica
  uniqueIndex('branches_principal_unica').on(t.clinicId).where(sql`${t.isMain}`),

  // La principal no se puede archivar
  check('branches_principal_activa', sql`NOT ${t.isMain} OR ${t.isActive}`),
  lenBetween('branches_name_largo', t.name, BRANCH_LIMITS.name),
  maxLen('branches_address_largo', t.address, BRANCH_LIMITS.address),
  maxLen('branches_commune_largo', t.commune, BRANCH_LIMITS.commune),
  maxLen('branches_city_largo', t.city, BRANCH_LIMITS.city),
  maxLen('branches_phone_largo', t.phone, BRANCH_LIMITS.phone),

  // Sin política ni GRANT de DELETE: las sucursales se archivan (is_active).
  pgPolicy('branches_ver', {
    for: 'select', to: appRole,
    using: deEstaClinica(t.clinicId),
  }),
  pgPolicy('branches_crear', {
    for: 'insert', to: appRole,
    withCheck: deEstaClinica(t.clinicId),
  }),
  pgPolicy('branches_editar', {
    for: 'update', to: appRole,
    using: deEstaClinica(t.clinicId),
    withCheck: deEstaClinica(t.clinicId),
  }),
]);

// Qué miembros acceden a qué sucursales. Los admin acceden a todas sin necesitar fila.
export const memberBranches = pgTable('member_branches', {
  clinicId: uuid('clinic_id').notNull(),
  userId: uuid('user_id').notNull(),
  branchId: uuid('branch_id').notNull(),
}, (t) => [
  primaryKey({ columns: [t.clinicId, t.userId, t.branchId] }),
  // Regla 5: miembro y sucursal deben ser de esta misma clínica
  foreignKey({
    name: 'member_branches_miembro_fk',
    columns: [t.clinicId, t.userId],
    foreignColumns: [clinicMembers.clinicId, clinicMembers.userId],
  }),
  foreignKey({
    name: 'member_branches_sucursal_fk',
    columns: [t.clinicId, t.branchId],
    foreignColumns: [branches.clinicId, branches.id],
  }),
  // "¿Quiénes acceden a esta sucursal?": la PK tiene user_id en medio
  index('member_branches_sucursal_idx').on(t.clinicId, t.branchId),

  // Sin política de UPDATE: una asignación se crea o se quita. DELETE concedido
  // como excepción justificada a la regla 4 (ver la migración custom).
  pgPolicy('member_branches_ver', {
    for: 'select', to: appRole,
    using: deEstaClinica(t.clinicId),
  }),
  pgPolicy('member_branches_crear', {
    for: 'insert', to: appRole,
    withCheck: deEstaClinica(t.clinicId),
  }),
  pgPolicy('member_branches_quitar', {
    for: 'delete', to: appRole,
    using: deEstaClinica(t.clinicId),
  }),
]);

// ---------------------------------------------------------------------------
// Pacientes
// ---------------------------------------------------------------------------

export const patientDocumentType = pgEnum('patient_document_type', PATIENT_DOCUMENT_TYPES);
export const patientSex = pgEnum('patient_sex', PATIENT_SEXES);
export const patientInsurance = pgEnum('patient_insurance', PATIENT_INSURANCES);

/** Nombres de constraints que la API distingue al mapear errores 23505 */
export const PATIENTS_DOCUMENT_UNIQUE = 'patients_documento_unico';
export const PATIENTS_INTERNAL_NUMBER_UNIQUE = 'patients_numero_interno_unico';

export const patients = pgTable('patients', {
  id: uuid('id').primaryKey().defaultRandom(),
  clinicId: uuid('clinic_id').notNull().references(() => clinics.id),
  internalNumber: integer('internal_number').notNull(),
  documentType: patientDocumentType('document_type').notNull(),
  documentNumber: text('document_number').notNull(),
  firstName: text('first_name').notNull(),
  lastName: text('last_name').notNull(),
  socialName: text('social_name'),
  birthDate: date('birth_date', { mode: 'string' }),
  sex: patientSex('sex'),
  mobilePhone: text('mobile_phone'),
  phone: text('phone'),
  email: text('email'),
  address: text('address'),
  commune: text('commune'),
  city: text('city'),
  occupation: text('occupation'),
  insurance: patientInsurance('insurance'),
  referralSource: text('referral_source'),
  notes: text('notes'),
  guardianName: text('guardian_name'),
  guardianDocument: text('guardian_document'),
  guardianPhone: text('guardian_phone'),
  guardianRelationship: text('guardian_relationship'),
  isActive: boolean('is_active').notNull().default(true),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  // La mantiene el trigger patients_updated_at (migración custom)
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  // Obligatorio: con la FK compuesta garantiza que el autor es miembro de la clínica
  createdBy: uuid('created_by').notNull().references(() => users.id),
}, (t) => [
  unique(PATIENTS_DOCUMENT_UNIQUE).on(t.clinicId, t.documentType, t.documentNumber),
  unique(PATIENTS_INTERNAL_NUMBER_UNIQUE).on(t.clinicId, t.internalNumber),
  // Destino de las FKs compuestas (clinic_id, patient_id) de tablas futuras (regla 5)
  unique('patients_clinica_id_unico').on(t.clinicId, t.id),
  // Regla 5: quien crea el paciente debe ser miembro de esa misma clínica
  foreignKey({
    name: 'patients_autor_miembro_fk',
    columns: [t.clinicId, t.createdBy],
    foreignColumns: [clinicMembers.clinicId, clinicMembers.userId],
  }),
  index('patients_apellido_nombre_idx').on(t.clinicId, t.lastName, t.firstName),

  check('patients_numero_interno_positivo', sql`${t.internalNumber} > 0`),
  check('patients_rut_formato', sql`${t.documentType} <> 'rut' OR ${t.documentNumber} ~ ${sql.raw(`'${RUT_NORMALIZED_PATTERN}'`)}`),
  lenBetween('patients_document_number_largo', t.documentNumber, PATIENT_LIMITS.documentNumber),
  lenBetween('patients_first_name_largo', t.firstName, PATIENT_LIMITS.firstName),
  lenBetween('patients_last_name_largo', t.lastName, PATIENT_LIMITS.lastName),
  maxLen('patients_social_name_largo', t.socialName, PATIENT_LIMITS.socialName),
  maxLen('patients_mobile_phone_largo', t.mobilePhone, PATIENT_LIMITS.mobilePhone),
  maxLen('patients_phone_largo', t.phone, PATIENT_LIMITS.phone),
  maxLen('patients_email_largo', t.email, PATIENT_LIMITS.email),
  maxLen('patients_address_largo', t.address, PATIENT_LIMITS.address),
  maxLen('patients_commune_largo', t.commune, PATIENT_LIMITS.commune),
  maxLen('patients_city_largo', t.city, PATIENT_LIMITS.city),
  maxLen('patients_occupation_largo', t.occupation, PATIENT_LIMITS.occupation),
  maxLen('patients_referral_source_largo', t.referralSource, PATIENT_LIMITS.referralSource),
  maxLen('patients_notes_largo', t.notes, PATIENT_LIMITS.notes),
  maxLen('patients_guardian_name_largo', t.guardianName, PATIENT_LIMITS.guardianName),
  maxLen('patients_guardian_document_largo', t.guardianDocument, PATIENT_LIMITS.guardianDocument),
  maxLen('patients_guardian_phone_largo', t.guardianPhone, PATIENT_LIMITS.guardianPhone),
  maxLen('patients_guardian_relationship_largo', t.guardianRelationship, PATIENT_LIMITS.guardianRelationship),

  // Sin política ni GRANT de DELETE: los pacientes se archivan (is_active), no se borran.
  pgPolicy('patients_ver', {
    for: 'select', to: appRole,
    using: deEstaClinica(t.clinicId),
  }),
  pgPolicy('patients_crear', {
    for: 'insert', to: appRole,
    withCheck: deEstaClinica(t.clinicId),
  }),
  pgPolicy('patients_editar', {
    for: 'update', to: appRole,
    using: deEstaClinica(t.clinicId),
    withCheck: deEstaClinica(t.clinicId),
  }),
]);

// ---------------------------------------------------------------------------
// Prestaciones y aranceles
// ---------------------------------------------------------------------------

export const serviceKind = pgEnum('service_kind', SERVICE_KINDS);
export const pricingMode = pgEnum('pricing_mode', PRICING_MODES);

/** Nombres de índices únicos que la API distingue al mapear errores 23505 */
export const SERVICE_CATEGORIES_NAME_UNIQUE = 'service_categories_nombre_unico';
export const SERVICES_ACTIVE_NAME_UNIQUE = 'services_nombre_activo_unico';
export const PRICE_LISTS_CLINIC_DEFAULT_UNIQUE = 'price_lists_defecto_clinica_unico';
export const PRICE_LISTS_PROFESSIONAL_DEFAULT_UNIQUE = 'price_lists_defecto_profesional_unico';

export const serviceCategories = pgTable('service_categories', {
  id: uuid('id').primaryKey().defaultRandom(),
  clinicId: uuid('clinic_id').notNull().references(() => clinics.id),
  name: text('name').notNull(),
  sortOrder: integer('sort_order').notNull().default(0),
  isActive: boolean('is_active').notNull().default(true),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  // La mantiene el trigger service_categories_updated_at (migración custom)
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  // Destino de la FK compuesta de services (regla 5)
  unique('service_categories_clinica_id_unico').on(t.clinicId, t.id),
  // Incluye archivadas: desarchivar nunca choca
  uniqueIndex(SERVICE_CATEGORIES_NAME_UNIQUE).on(t.clinicId, sql`lower(${t.name})`),

  check('service_categories_sort_order_rango', sql`${t.sortOrder} >= 0`),
  lenBetween('service_categories_name_largo', t.name, SERVICE_LIMITS.categoryName),

  // Sin política ni GRANT de DELETE: se archivan (is_active).
  pgPolicy('service_categories_ver', {
    for: 'select', to: appRole,
    using: deEstaClinica(t.clinicId),
  }),
  pgPolicy('service_categories_crear', {
    for: 'insert', to: appRole,
    withCheck: deEstaClinica(t.clinicId),
  }),
  pgPolicy('service_categories_editar', {
    for: 'update', to: appRole,
    using: deEstaClinica(t.clinicId),
    withCheck: deEstaClinica(t.clinicId),
  }),
]);

export const services = pgTable('services', {
  id: uuid('id').primaryKey().defaultRandom(),
  clinicId: uuid('clinic_id').notNull().references(() => clinics.id),
  categoryId: uuid('category_id').notNull(),
  name: text('name').notNull(),
  code: text('code'),
  // Inmutable (sin GRANT UPDATE): de él depende que un ítem pueda ir por V.R.
  kind: serviceKind('kind').notNull(),
  durationMin: integer('duration_min'),
  isActive: boolean('is_active').notNull().default(true),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  // La mantiene el trigger services_updated_at (migración custom)
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  createdBy: uuid('created_by').notNull(),
}, (t) => [
  // Destino de la FK compuesta de price_list_items (regla 5)
  unique('services_clinica_id_unico').on(t.clinicId, t.id),
  // Solo entre activas: se puede reutilizar el nombre de una archivada
  uniqueIndex(SERVICES_ACTIVE_NAME_UNIQUE).on(t.clinicId, sql`lower(${t.name})`).where(sql`${t.isActive}`),
  // Regla 5: categoría y autor deben ser de esta misma clínica
  foreignKey({
    name: 'services_categoria_fk',
    columns: [t.clinicId, t.categoryId],
    foreignColumns: [serviceCategories.clinicId, serviceCategories.id],
  }),
  foreignKey({
    name: 'services_autor_miembro_fk',
    columns: [t.clinicId, t.createdBy],
    foreignColumns: [clinicMembers.clinicId, clinicMembers.userId],
  }),
  index('services_categoria_idx').on(t.clinicId, t.categoryId),

  lenBetween('services_name_largo', t.name, SERVICE_LIMITS.name),
  lenBetween('services_code_largo', t.code, SERVICE_LIMITS.code),
  numBetween('services_duration_min_rango', t.durationMin, 1, SERVICE_MAX_DURATION_MIN),

  // Sin política ni GRANT de DELETE: se archivan (is_active).
  pgPolicy('services_ver', {
    for: 'select', to: appRole,
    using: deEstaClinica(t.clinicId),
  }),
  pgPolicy('services_crear', {
    for: 'insert', to: appRole,
    withCheck: deEstaClinica(t.clinicId),
  }),
  pgPolicy('services_editar', {
    for: 'update', to: appRole,
    using: deEstaClinica(t.clinicId),
    withCheck: deEstaClinica(t.clinicId),
  }),
]);

// Arancel de la clínica (professional_id NULL) o de un profesional
export const priceLists = pgTable('price_lists', {
  id: uuid('id').primaryKey().defaultRandom(),
  clinicId: uuid('clinic_id').notNull().references(() => clinics.id),
  name: text('name').notNull(),
  professionalId: uuid('professional_id'),
  isDefault: boolean('is_default').notNull().default(false),
  validFrom: date('valid_from', { mode: 'string' }),
  validTo: date('valid_to', { mode: 'string' }),
  vrValueClp: integer('vr_value_clp'),
  isActive: boolean('is_active').notNull().default(true),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  // La mantiene el trigger price_lists_updated_at (migración custom)
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  // Destino de la FK compuesta de price_list_items (regla 5)
  unique('price_lists_clinica_id_unico').on(t.clinicId, t.id),
  // Regla 5: el profesional debe ser miembro de esta misma clínica
  foreignKey({
    name: 'price_lists_profesional_fk',
    columns: [t.clinicId, t.professionalId],
    foreignColumns: [clinicMembers.clinicId, clinicMembers.userId],
  }),
  // Como máximo un arancel por defecto por ámbito (clínica o profesional)
  uniqueIndex(PRICE_LISTS_CLINIC_DEFAULT_UNIQUE).on(t.clinicId)
    .where(sql`${t.isDefault} AND ${t.isActive} AND ${t.professionalId} IS NULL`),
  uniqueIndex(PRICE_LISTS_PROFESSIONAL_DEFAULT_UNIQUE).on(t.clinicId, t.professionalId)
    .where(sql`${t.isDefault} AND ${t.isActive} AND ${t.professionalId} IS NOT NULL`),
  index('price_lists_profesional_idx').on(t.clinicId, t.professionalId),

  lenBetween('price_lists_name_largo', t.name, SERVICE_LIMITS.priceListName),
  numBetween('price_lists_vr_value_clp_rango', t.vrValueClp, 1, VR_VALUE_CLP_MAX),
  check('price_lists_vigencia_orden', sql`${t.validTo} >= ${t.validFrom}`),
  check('price_lists_defecto_activo', sql`NOT ${t.isDefault} OR ${t.isActive}`),
  // El por defecto rige siempre: sin vigencia
  check('price_lists_defecto_sin_vigencia',
    sql`NOT ${t.isDefault} OR (${t.validFrom} IS NULL AND ${t.validTo} IS NULL)`),

  // Sin política ni GRANT de DELETE: se archivan (is_active).
  pgPolicy('price_lists_ver', {
    for: 'select', to: appRole,
    using: deEstaClinica(t.clinicId),
  }),
  pgPolicy('price_lists_crear', {
    for: 'insert', to: appRole,
    withCheck: deEstaClinica(t.clinicId),
  }),
  pgPolicy('price_lists_editar', {
    for: 'update', to: appRole,
    using: deEstaClinica(t.clinicId),
    withCheck: deEstaClinica(t.clinicId),
  }),
]);

// Precio de una prestación en un arancel. Un trigger (migración custom) impide que una
// prestación de laboratorio vaya por V.R.
export const priceListItems = pgTable('price_list_items', {
  id: uuid('id').primaryKey().defaultRandom(),
  clinicId: uuid('clinic_id').notNull().references(() => clinics.id),
  priceListId: uuid('price_list_id').notNull(),
  serviceId: uuid('service_id').notNull(),
  pricingMode: pricingMode('pricing_mode').notNull(),
  priceClp: integer('price_clp'),
  vrUnits: numeric('vr_units', { precision: 10, scale: 2, mode: 'number' }),
  allowsDiscount: boolean('allows_discount').notNull().default(true),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  // La mantiene el trigger price_list_items_updated_at (migración custom)
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  // Un precio por prestación en cada arancel. También sirve de índice por arancel.
  unique('price_list_items_prestacion_unica').on(t.priceListId, t.serviceId),
  // Regla 5: arancel y prestación deben ser de esta misma clínica
  foreignKey({
    name: 'price_list_items_arancel_fk',
    columns: [t.clinicId, t.priceListId],
    foreignColumns: [priceLists.clinicId, priceLists.id],
  }),
  foreignKey({
    name: 'price_list_items_prestacion_fk',
    columns: [t.clinicId, t.serviceId],
    foreignColumns: [services.clinicId, services.id],
  }),
  index('price_list_items_prestacion_idx').on(t.clinicId, t.serviceId),

  numBetween('price_list_items_price_clp_rango', t.priceClp, 0, PRICE_CLP_MAX),
  numBetween('price_list_items_vr_units_rango', t.vrUnits, 0, VR_UNITS_MAX),
  check('price_list_items_modo_coherente', sql`(
    ${t.pricingMode} = 'fixed' AND ${t.priceClp} IS NOT NULL AND ${t.vrUnits} IS NULL
  ) OR (
    ${t.pricingMode} = 'vr' AND ${t.priceClp} IS NULL AND ${t.vrUnits} IS NOT NULL
  )`),

  pgPolicy('price_list_items_ver', {
    for: 'select', to: appRole,
    using: deEstaClinica(t.clinicId),
  }),
  pgPolicy('price_list_items_crear', {
    for: 'insert', to: appRole,
    withCheck: deEstaClinica(t.clinicId),
  }),
  pgPolicy('price_list_items_editar', {
    for: 'update', to: appRole,
    using: deEstaClinica(t.clinicId),
    withCheck: deEstaClinica(t.clinicId),
  }),
  // DELETE concedido como excepción justificada a la regla 4 (ver la migración custom)
  pgPolicy('price_list_items_quitar', {
    for: 'delete', to: appRole,
    using: deEstaClinica(t.clinicId),
  }),
]);

// ---------------------------------------------------------------------------
// Base de la agenda: sillones, horarios de atención y bloqueos
// ---------------------------------------------------------------------------

/** Nombres de constraints que la API distingue al mapear errores 23505 y 23P01 */
export const CHAIRS_ACTIVE_NAME_UNIQUE = 'chairs_nombre_activo_unico';
/** Constraint de exclusión: drizzle no la expresa, se crea en la migración custom 0013 */
export const PROFESSIONAL_SCHEDULES_NO_OVERLAP = 'professional_schedules_sin_cruce';

// Toda sucursal nace con "Sillón 1" (trigger branches_seed_chair, migración custom)
export const chairs = pgTable('chairs', {
  id: uuid('id').primaryKey().defaultRandom(),
  clinicId: uuid('clinic_id').notNull().references(() => clinics.id),
  branchId: uuid('branch_id').notNull(),
  name: text('name').notNull(),
  sortOrder: integer('sort_order').notNull().default(0),
  isActive: boolean('is_active').notNull().default(true),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  // La mantiene el trigger chairs_updated_at (migración custom)
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  // Destino de las FKs compuestas (clinic_id, branch_id, chair_id): además de la clínica,
  // garantiza que el sillón es de esa sucursal (regla 5)
  unique('chairs_clinica_sucursal_id_unico').on(t.clinicId, t.branchId, t.id),
  // Solo entre activos: se puede reutilizar el nombre de uno archivado
  uniqueIndex(CHAIRS_ACTIVE_NAME_UNIQUE).on(t.branchId, sql`lower(${t.name})`).where(sql`${t.isActive}`),
  foreignKey({
    name: 'chairs_sucursal_fk',
    columns: [t.clinicId, t.branchId],
    foreignColumns: [branches.clinicId, branches.id],
  }),

  check('chairs_sort_order_rango', sql`${t.sortOrder} >= 0`),
  lenBetween('chairs_name_largo', t.name, SCHEDULING_LIMITS.chairName),

  // Sin política ni GRANT de DELETE: se archivan (is_active).
  pgPolicy('chairs_ver', {
    for: 'select', to: appRole,
    using: deEstaClinica(t.clinicId),
  }),
  pgPolicy('chairs_crear', {
    for: 'insert', to: appRole,
    withCheck: deEstaClinica(t.clinicId),
  }),
  pgPolicy('chairs_editar', {
    for: 'update', to: appRole,
    using: deEstaClinica(t.clinicId),
    withCheck: deEstaClinica(t.clinicId),
  }),
]);

// Horario semanal de un profesional en una sucursal, en hora local de la clínica
// (clinics.timezone). Pasar a instantes: siempre con shared/src/scheduling.ts, no en SQL.
// Los tramos activos de un mismo profesional, sucursal y día no se cruzan: constraint de
// exclusión PROFESSIONAL_SCHEDULES_NO_OVERLAP (migración custom).
export const professionalSchedules = pgTable('professional_schedules', {
  id: uuid('id').primaryKey().defaultRandom(),
  clinicId: uuid('clinic_id').notNull().references(() => clinics.id),
  branchId: uuid('branch_id').notNull(),
  professionalId: uuid('professional_id').notNull(),
  weekday: smallint('weekday').notNull(), // 1 = lunes … 7 = domingo
  startTime: time('start_time').notNull(),
  endTime: time('end_time').notNull(),
  slotMinutes: smallint('slot_minutes').notNull().default(SLOT_MINUTES_DEFAULT),
  isActive: boolean('is_active').notNull().default(true),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  // La mantiene el trigger professional_schedules_updated_at (migración custom)
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  // Regla 5: sucursal y profesional deben ser de esta misma clínica
  foreignKey({
    name: 'professional_schedules_sucursal_fk',
    columns: [t.clinicId, t.branchId],
    foreignColumns: [branches.clinicId, branches.id],
  }),
  foreignKey({
    name: 'professional_schedules_profesional_fk',
    columns: [t.clinicId, t.professionalId],
    foreignColumns: [clinicMembers.clinicId, clinicMembers.userId],
  }),
  index('professional_schedules_sucursal_idx').on(t.clinicId, t.branchId, t.professionalId),

  numBetween('professional_schedules_weekday_rango', t.weekday, 1, 7),
  numBetween('professional_schedules_slot_minutes_rango', t.slotMinutes, SLOT_MINUTES_MIN, SLOT_MINUTES_MAX),
  check('professional_schedules_orden', sql`${t.endTime} > ${t.startTime}`),
  // Minutos enteros, y sin el "24:00" que time sí admite: la API trabaja con HH:mm
  check('professional_schedules_minutos_enteros', sql`
    extract(second FROM ${t.startTime}) = 0 AND extract(second FROM ${t.endTime}) = 0
    AND ${t.endTime} < time '24:00'`),
  check('professional_schedules_cabe_intervalo',
    sql`${t.endTime} - ${t.startTime} >= make_interval(mins => ${t.slotMinutes})`),

  // Sin política ni GRANT de DELETE: se archivan (is_active).
  pgPolicy('professional_schedules_ver', {
    for: 'select', to: appRole,
    using: deEstaClinica(t.clinicId),
  }),
  pgPolicy('professional_schedules_crear', {
    for: 'insert', to: appRole,
    withCheck: deEstaClinica(t.clinicId),
  }),
  pgPolicy('professional_schedules_editar', {
    for: 'update', to: appRole,
    using: deEstaClinica(t.clinicId),
    withCheck: deEstaClinica(t.clinicId),
  }),
]);

// Horas no disponibles: de un profesional, de un sillón o, sin ninguno, de toda la sucursal.
// No se editan (sin updated_at): se quitan y se crean de nuevo. Pueden cruzarse entre sí.
export const scheduleBlocks = pgTable('schedule_blocks', {
  id: uuid('id').primaryKey().defaultRandom(),
  clinicId: uuid('clinic_id').notNull().references(() => clinics.id),
  branchId: uuid('branch_id').notNull(),
  startsAt: timestamp('starts_at', { withTimezone: true }).notNull(),
  endsAt: timestamp('ends_at', { withTimezone: true }).notNull(),
  reason: text('reason').notNull(),
  professionalId: uuid('professional_id'),
  chairId: uuid('chair_id'),
  createdBy: uuid('created_by').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  // Regla 5. Con chair_id o professional_id NULL la FK respectiva no se comprueba.
  foreignKey({
    name: 'schedule_blocks_sucursal_fk',
    columns: [t.clinicId, t.branchId],
    foreignColumns: [branches.clinicId, branches.id],
  }),
  foreignKey({
    name: 'schedule_blocks_profesional_fk',
    columns: [t.clinicId, t.professionalId],
    foreignColumns: [clinicMembers.clinicId, clinicMembers.userId],
  }),
  // El sillón debe ser de esa misma sucursal
  foreignKey({
    name: 'schedule_blocks_sillon_fk',
    columns: [t.clinicId, t.branchId, t.chairId],
    foreignColumns: [chairs.clinicId, chairs.branchId, chairs.id],
  }),
  foreignKey({
    name: 'schedule_blocks_autor_miembro_fk',
    columns: [t.clinicId, t.createdBy],
    foreignColumns: [clinicMembers.clinicId, clinicMembers.userId],
  }),
  index('schedule_blocks_sucursal_inicio_idx').on(t.clinicId, t.branchId, t.startsAt),

  check('schedule_blocks_orden', sql`${t.endsAt} > ${t.startsAt}`),
  check('schedule_blocks_duracion_maxima',
    sql`${t.endsAt} - ${t.startsAt} <= interval '${sql.raw(String(BLOCK_MAX_DAYS))} days'`),
  check('schedule_blocks_un_solo_alcance', sql`${t.professionalId} IS NULL OR ${t.chairId} IS NULL`),
  lenBetween('schedule_blocks_reason_largo', t.reason, SCHEDULING_LIMITS.blockReason),

  // Sin política ni GRANT de UPDATE. DELETE concedido como excepción justificada a la
  // regla 4 (ver la migración custom); queda registrado en schedule_block_deletions.
  pgPolicy('schedule_blocks_ver', {
    for: 'select', to: appRole,
    using: deEstaClinica(t.clinicId),
  }),
  pgPolicy('schedule_blocks_crear', {
    for: 'insert', to: appRole,
    withCheck: deEstaClinica(t.clinicId),
  }),
  pgPolicy('schedule_blocks_quitar', {
    for: 'delete', to: appRole,
    using: deEstaClinica(t.clinicId),
  }),
]);

// Quién quitó cada bloqueo y cuándo. La llena el trigger schedule_blocks_log_deletion.
// La app solo inserta. No guarda el motivo: puede ser un dato de salud del profesional.
export const scheduleBlockDeletions = pgTable('schedule_block_deletions', {
  id: uuid('id').primaryKey().defaultRandom(),
  clinicId: uuid('clinic_id').notNull().references(() => clinics.id),
  blockId: uuid('block_id').notNull(), // sin FK: ese bloqueo ya no existe
  branchId: uuid('branch_id').notNull(),
  startsAt: timestamp('starts_at', { withTimezone: true }).notNull(),
  endsAt: timestamp('ends_at', { withTimezone: true }).notNull(),
  professionalId: uuid('professional_id'),
  chairId: uuid('chair_id'),
  blockCreatedBy: uuid('block_created_by').notNull(),
  deletedBy: uuid('deleted_by').notNull(),
  deletedAt: timestamp('deleted_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  foreignKey({
    name: 'schedule_block_deletions_sucursal_fk',
    columns: [t.clinicId, t.branchId],
    foreignColumns: [branches.clinicId, branches.id],
  }),
  foreignKey({
    name: 'schedule_block_deletions_profesional_fk',
    columns: [t.clinicId, t.professionalId],
    foreignColumns: [clinicMembers.clinicId, clinicMembers.userId],
  }),
  foreignKey({
    name: 'schedule_block_deletions_sillon_fk',
    columns: [t.clinicId, t.branchId, t.chairId],
    foreignColumns: [chairs.clinicId, chairs.branchId, chairs.id],
  }),
  foreignKey({
    name: 'schedule_block_deletions_creador_fk',
    columns: [t.clinicId, t.blockCreatedBy],
    foreignColumns: [clinicMembers.clinicId, clinicMembers.userId],
  }),
  foreignKey({
    name: 'schedule_block_deletions_autor_fk',
    columns: [t.clinicId, t.deletedBy],
    foreignColumns: [clinicMembers.clinicId, clinicMembers.userId],
  }),
  index('schedule_block_deletions_fecha_idx').on(t.clinicId, t.deletedAt),

  // Única política: insertar en la propia clínica y a nombre propio
  pgPolicy('schedule_block_deletions_registrar', {
    for: 'insert', to: appRole,
    withCheck: sql`${t.clinicId} = app_clinic_id() AND ${t.deletedBy} = app_user_id()`,
  }),
]);

// ---------------------------------------------------------------------------
// Citas
// ---------------------------------------------------------------------------

export const appointmentStatus = pgEnum('appointment_status', APPOINTMENT_STATUSES);
export const appointmentChannel = pgEnum('appointment_channel', APPOINTMENT_CHANNELS);
export const cancellationReason = pgEnum('cancellation_reason', CANCELLATION_REASONS);

/** Constraints de exclusión: drizzle no las expresa, se crean en la migración custom 0015 */
export const APPOINTMENTS_PROFESSIONAL_NO_OVERLAP = 'appointments_profesional_sin_traslape';
export const APPOINTMENTS_CHAIR_NO_OVERLAP = 'appointments_sillon_sin_traslape';

// Las citas no canceladas de un mismo profesional (en toda la clínica) o de un mismo sillón
// no se traslapan: constraints de exclusión de arriba. Que caiga fuera del horario o sobre un
// bloqueo sí se permite: eso lo advierte la interfaz.
export const appointments = pgTable('appointments', {
  id: uuid('id').primaryKey().defaultRandom(),
  clinicId: uuid('clinic_id').notNull().references(() => clinics.id),
  branchId: uuid('branch_id').notNull(),
  patientId: uuid('patient_id').notNull(),
  professionalId: uuid('professional_id').notNull(),
  chairId: uuid('chair_id').notNull(),
  startsAt: timestamp('starts_at', { withTimezone: true }).notNull(),
  endsAt: timestamp('ends_at', { withTimezone: true }).notNull(),
  status: appointmentStatus('status').notNull().default('scheduled'),
  cancellationReason: cancellationReason('cancellation_reason'),
  channel: appointmentChannel('channel').notNull(),
  notes: text('notes'),
  createdBy: uuid('created_by').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  // La mantiene el trigger appointments_updated_at (migración custom)
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  // Destino de la FK compuesta de appointment_status_history (regla 5)
  unique('appointments_clinica_id_unico').on(t.clinicId, t.id),
  // Regla 5: todo lo que apunta una cita es de esta misma clínica
  foreignKey({
    name: 'appointments_sucursal_fk',
    columns: [t.clinicId, t.branchId],
    foreignColumns: [branches.clinicId, branches.id],
  }),
  foreignKey({
    name: 'appointments_paciente_fk',
    columns: [t.clinicId, t.patientId],
    foreignColumns: [patients.clinicId, patients.id],
  }),
  foreignKey({
    name: 'appointments_profesional_fk',
    columns: [t.clinicId, t.professionalId],
    foreignColumns: [clinicMembers.clinicId, clinicMembers.userId],
  }),
  // El sillón debe ser de esa misma sucursal
  foreignKey({
    name: 'appointments_sillon_fk',
    columns: [t.clinicId, t.branchId, t.chairId],
    foreignColumns: [chairs.clinicId, chairs.branchId, chairs.id],
  }),
  foreignKey({
    name: 'appointments_autor_miembro_fk',
    columns: [t.clinicId, t.createdBy],
    foreignColumns: [clinicMembers.clinicId, clinicMembers.userId],
  }),
  index('appointments_sucursal_inicio_idx').on(t.clinicId, t.branchId, t.startsAt),
  index('appointments_paciente_inicio_idx').on(t.clinicId, t.patientId, t.startsAt),

  check('appointments_orden', sql`${t.endsAt} > ${t.startsAt}`),
  check('appointments_duracion_maxima',
    sql`${t.endsAt} - ${t.startsAt} <= interval '${sql.raw(String(APPOINTMENT_MAX_HOURS))} hours'`),
  // Motivo obligatorio al cancelar, y solo al cancelar
  check('appointments_motivo_coherente',
    sql`(${t.status} = 'cancelled') = (${t.cancellationReason} IS NOT NULL)`),
  lenBetween('appointments_notes_largo', t.notes, APPOINTMENT_NOTES_MAX),

  // Sin política ni GRANT de DELETE: una cita se cancela (status), no se borra.
  pgPolicy('appointments_ver', {
    for: 'select', to: appRole,
    using: deEstaClinica(t.clinicId),
  }),
  pgPolicy('appointments_crear', {
    for: 'insert', to: appRole,
    withCheck: deEstaClinica(t.clinicId),
  }),
  pgPolicy('appointments_editar', {
    for: 'update', to: appRole,
    using: deEstaClinica(t.clinicId),
    withCheck: deEstaClinica(t.clinicId),
  }),
]);

// Quién cambió el estado de cada cita, cuándo y de cuál a cuál. La llena el trigger
// appointments_log_status, también al crearla (from_status NULL). La app solo inserta.
export const appointmentStatusHistory = pgTable('appointment_status_history', {
  id: uuid('id').primaryKey().defaultRandom(),
  clinicId: uuid('clinic_id').notNull().references(() => clinics.id),
  appointmentId: uuid('appointment_id').notNull(),
  fromStatus: appointmentStatus('from_status'),
  toStatus: appointmentStatus('to_status').notNull(),
  cancellationReason: cancellationReason('cancellation_reason'),
  channel: appointmentChannel('channel').notNull(), // el de la cita tras el cambio
  changedBy: uuid('changed_by').notNull(),
  changedAt: timestamp('changed_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  foreignKey({
    name: 'appointment_status_history_cita_fk',
    columns: [t.clinicId, t.appointmentId],
    foreignColumns: [appointments.clinicId, appointments.id],
  }),
  foreignKey({
    name: 'appointment_status_history_autor_fk',
    columns: [t.clinicId, t.changedBy],
    foreignColumns: [clinicMembers.clinicId, clinicMembers.userId],
  }),
  index('appointment_status_history_cita_idx').on(t.clinicId, t.appointmentId, t.changedAt),

  // Única política: insertar en la propia clínica y a nombre propio
  pgPolicy('appointment_status_history_registrar', {
    for: 'insert', to: appRole,
    withCheck: sql`${t.clinicId} = app_clinic_id() AND ${t.changedBy} = app_user_id()`,
  }),
]);
