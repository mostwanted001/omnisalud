/**
 * Clínicas (tenants): estados, límites y forma de los datos de sesión.
 * TypeScript puro, sin dependencias. Los límites y patrones se usan también en
 * los CHECKs de la base (schema.ts): cambiarlos exige una migración nueva.
 */

/** Estado comercial de la clínica. Hoy solo se informa: no bloquea el acceso. */
export const CLINIC_STATUSES = ['trial', 'active', 'past_due', 'suspended', 'cancelled'] as const;
export type ClinicStatus = (typeof CLINIC_STATUSES)[number];

export const CLINIC_LIMITS = {
  legalName: 200,
} as const;

/** Slug: 3 a 40 caracteres, minúsculas, dígitos y guiones; sin guion en los extremos */
export const CLINIC_SLUG_PATTERN = '^[a-z0-9](?:[a-z0-9-]{1,38}[a-z0-9])$';

/** Clínica de la sesión (GET /auth/me y login) */
export interface SessionClinic {
  id: string;
  name: string;
  slug: string;
  status: ClinicStatus;
  trialEndsAt: string | null; // ISO 8601
  /** Zona IANA (p. ej. America/Santiago): la agenda se muestra en la hora de la clínica */
  timezone: string;
}
