import { sql } from 'drizzle-orm';
import {
  pgTable, pgEnum, pgRole, pgPolicy,
  uuid, text, boolean, timestamp, date, integer, primaryKey, uniqueIndex, unique, index,
  foreignKey, check,
  type AnyPgColumn,
} from 'drizzle-orm/pg-core';
import {
  PATIENT_DOCUMENT_TYPES, PATIENT_INSURANCES, PATIENT_LIMITS, PATIENT_SEXES,
} from '../../../shared/src/patients';
import { RUT_NORMALIZED_PATTERN } from '../../../shared/src/rut';

// Rol creado en Docker: Drizzle solo lo referencia, no lo crea.
export const appRole = pgRole('omnisalud_app').existing();

// Condición de aislamiento que reutilizan todas las políticas
const deEstaClinica = (col: AnyPgColumn) => sql`${col} = app_clinic_id()`;

export const memberRole = pgEnum('member_role', [
  'admin', 'dentist', 'assistant', 'reception',
]);

export const clinics = pgTable('clinics', {
  id: uuid('id').primaryKey().defaultRandom(),
  name: text('name').notNull(),
  rut: text('rut').unique(),
  timezone: text('timezone').notNull().default('America/Santiago'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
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
// Pacientes
// ---------------------------------------------------------------------------

export const patientDocumentType = pgEnum('patient_document_type', PATIENT_DOCUMENT_TYPES);
export const patientSex = pgEnum('patient_sex', PATIENT_SEXES);
export const patientInsurance = pgEnum('patient_insurance', PATIENT_INSURANCES);

/** Nombres de constraints que la API distingue al mapear errores 23505 */
export const PATIENTS_DOCUMENT_UNIQUE = 'patients_documento_unico';
export const PATIENTS_INTERNAL_NUMBER_UNIQUE = 'patients_numero_interno_unico';

/** CHECK char_length(col) <= n (los NULL pasan: un CHECK con resultado NULL no falla) */
const maxLen = (name: string, col: AnyPgColumn, n: number) =>
  check(name, sql`char_length(${col}) <= ${sql.raw(String(n))}`);
/** CHECK de largo entre 1 y n para columnas obligatorias */
const lenBetween = (name: string, col: AnyPgColumn, n: number) =>
  check(name, sql`char_length(${col}) BETWEEN 1 AND ${sql.raw(String(n))}`);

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
