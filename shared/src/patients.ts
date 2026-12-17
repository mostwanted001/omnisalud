/**
 * Pacientes: valores de enums, límites de largo, normalizadores y forma de las
 * respuestas de la API. TypeScript puro, sin dependencias.
 *
 * Los límites se usan en tres lugares: DTOs de la API, CHECKs de la base
 * (schema.ts) y atributos maxlength de los formularios. Cambiar un límite exige
 * una migración nueva (los CHECKs ya aplicados no se editan).
 */
import { normalizeRut } from './rut';

export const PATIENT_DOCUMENT_TYPES = ['rut', 'pasaporte', 'otro'] as const;
export type PatientDocumentType = (typeof PATIENT_DOCUMENT_TYPES)[number];

export const PATIENT_SEXES = ['F', 'M', 'X'] as const;
export type PatientSex = (typeof PATIENT_SEXES)[number];

export const PATIENT_INSURANCES = ['fonasa', 'isapre', 'particular', 'otra'] as const;
export type PatientInsurance = (typeof PATIENT_INSURANCES)[number];

/** Largo máximo de cada campo de texto, medido con textLength() (ver text.ts) */
export const PATIENT_LIMITS = {
  documentNumber: 20,
  firstName: 100,
  lastName: 100,
  socialName: 100,
  mobilePhone: 16, // E.164: "+" y hasta 15 dígitos
  phone: 20,
  email: 254,
  address: 200,
  commune: 100,
  city: 100,
  occupation: 100,
  referralSource: 100,
  notes: 1000,
  guardianName: 200,
  guardianDocument: 20,
  guardianPhone: 20,
  guardianRelationship: 50,
} as const;

export const PATIENT_SEARCH_MAX_LENGTH = 100;
export const PATIENT_LIST_DEFAULT_LIMIT = 20;
export const PATIENT_LIST_MAX_LIMIT = 50;
export const PATIENT_MIN_BIRTH_DATE = '1900-01-01';

// ---------------------------------------------------------------------------
// Documento
// ---------------------------------------------------------------------------

/** Pasaporte u otro: mayúsculas, dígitos, espacio, punto, guion y "/"; empieza con letra o dígito */
const OTHER_DOCUMENT_RE = /^[A-Z0-9][A-Z0-9 ./-]*$/;

/**
 * Normaliza un número de documento según su tipo. null si es inválido.
 * - rut: módulo 11, "12345678-5".
 * - pasaporte / otro: trim, espacios colapsados, mayúsculas, caracteres acotados.
 */
export function normalizeDocumentNumber(type: unknown, input: unknown): string | null {
  if (typeof input !== 'string') return null;
  if (type === 'rut') return normalizeRut(input);
  if (type !== 'pasaporte' && type !== 'otro') return null;
  const value = input.trim().replace(/\s+/g, ' ').toUpperCase();
  if (value.length === 0 || value.length > PATIENT_LIMITS.documentNumber) return null;
  return OTHER_DOCUMENT_RE.test(value) ? value : null;
}

// ---------------------------------------------------------------------------
// Teléfonos
// ---------------------------------------------------------------------------

/** E.164 genérico: "+", código de país sin 0 inicial, 8 a 15 dígitos en total */
export const E164_PATTERN = '^\\+[1-9][0-9]{7,14}$';
const E164_RE = new RegExp(E164_PATTERN);
const CHILE_MOBILE_RE = /^\+569[0-9]{8}$/;

/**
 * Celular en E.164. Acepta espacios, guiones, puntos y paréntesis como separadores.
 * - Chile: "+56 9 1234 5678", "56912345678" o "912345678" → "+56912345678".
 *   Con código +56 solo se aceptan celulares (+569 y 8 dígitos).
 * - Otros países: cualquier E.164 válido que empiece con "+" (p. ej. "+54 9 11 ...").
 * null si no calza.
 */
export function normalizeMobilePhone(input: unknown): string | null {
  if (typeof input !== 'string' || input.length > 30) return null;
  let value = input.trim().replace(/[\s().-]/g, '');
  if (/^9[0-9]{8}$/.test(value)) value = `+56${value}`;
  else if (/^569[0-9]{8}$/.test(value)) value = `+${value}`;
  if (!E164_RE.test(value)) return null;
  if (value.startsWith('+56') && !CHILE_MOBILE_RE.test(value)) return null;
  return value;
}

/** Teléfono libre (fijo, del apoderado): dígitos y separadores comunes, 6 a 20 caracteres */
export const LOOSE_PHONE_PATTERN = '^\\+?[0-9(][0-9 ()-]{4,18}[0-9]$';

// ---------------------------------------------------------------------------
// Fecha de nacimiento
// ---------------------------------------------------------------------------

/** Fecha de hoy (YYYY-MM-DD) en una zona horaria. Por defecto, la de Chile continental. */
export function todayInTimeZone(timeZone = 'America/Santiago', now: Date = new Date()): string {
  // en-CA formatea como YYYY-MM-DD
  return new Intl.DateTimeFormat('en-CA', {
    timeZone, year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(now);
}

/** true si es una fecha ISO (YYYY-MM-DD) real del calendario */
export function isIsoDate(value: unknown): value is string {
  if (typeof value !== 'string' || !/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(value)) return false;
  const [y, m, d] = value.split('-').map(Number);
  const date = new Date(Date.UTC(y, m - 1, d));
  return date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === d;
}

/** Fecha de nacimiento ISO válida, desde 1900-01-01 y no posterior a `today` (YYYY-MM-DD) */
export function isPlausibleBirthDate(value: unknown, today: string = todayInTimeZone()): boolean {
  return isIsoDate(value) && value >= PATIENT_MIN_BIRTH_DATE && value <= today;
}

// ---------------------------------------------------------------------------
// Forma de las respuestas (JSON de la API)
// ---------------------------------------------------------------------------

/** Ítem del listado: datos de identificación y contacto, sin notas ni apoderado */
export interface PatientSummary {
  id: string;
  internalNumber: number;
  documentType: PatientDocumentType;
  documentNumber: string;
  firstName: string;
  lastName: string;
  socialName: string | null;
  birthDate: string | null; // YYYY-MM-DD
  mobilePhone: string | null;
  email: string | null;
  insurance: PatientInsurance | null;
  isActive: boolean;
}

/** Detalle (GET /patients/:id, POST, PATCH): todo lo editable más fechas de auditoría */
export interface PatientDetail extends PatientSummary {
  sex: PatientSex | null;
  phone: string | null;
  address: string | null;
  commune: string | null;
  city: string | null;
  occupation: string | null;
  referralSource: string | null;
  notes: string | null;
  guardianName: string | null;
  guardianDocument: string | null;
  guardianPhone: string | null;
  guardianRelationship: string | null;
  createdAt: string; // ISO 8601
  updatedAt: string; // ISO 8601
}

export interface PatientListResponse {
  items: PatientSummary[];
  total: number;
  page: number;
  limit: number;
}
