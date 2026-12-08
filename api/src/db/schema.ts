import { sql } from 'drizzle-orm';
import {
  pgTable, pgEnum, pgRole, pgPolicy,
  uuid, text, boolean, timestamp, primaryKey, uniqueIndex,
  type AnyPgColumn,
} from 'drizzle-orm/pg-core';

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
  pgPolicy('clinic_members_aislamiento', {
    for: 'all', to: appRole,
    using: deEstaClinica(t.clinicId),
    withCheck: deEstaClinica(t.clinicId),
  }),
]);
