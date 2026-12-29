/**
 * Base de la agenda: sillones, horarios de atención, bloqueos y disponibilidad.
 * Límites, conversión de hora local a instantes, cálculo de franjas libres y forma de las
 * respuestas de la API. TypeScript puro, sin dependencias (usa Intl).
 *
 * Los límites se usan en los DTOs, en los CHECKs de la base (schema.ts) y en los
 * formularios: cambiarlos exige una migración nueva.
 *
 * HORA LOCAL. Un horario guarda día de la semana + hora ("lunes 09:00"), sin zona: es la
 * hora del reloj de pared de la clínica (clinics.timezone). Un bloqueo y una cita son
 * instantes. Para pasar de lo primero a lo segundo se combina fecha + hora + zona con
 * zonedTimeToInstant(), siempre aquí y nunca en SQL: Postgres resuelve distinto la hora que
 * se repite al terminar el horario de verano.
 *
 * Cambios de hora en Chile continental (2026):
 * - 5 de abril, 00:00 → 4 de abril, 23:00: el sábado, de 23:00 a 23:59 ocurre dos veces.
 *   Se usa la PRIMERA.
 * - 6 de septiembre, 00:00 → 01:00: ese domingo, de 00:00 a 00:59 no existe. Se avanza lo
 *   que dura el salto (00:30 pasa a ser 01:30).
 */
import type { SessionBranch } from './branches';
import { isIsoDate } from './patients';

/** Largo máximo de cada campo de texto, medido con textLength() (ver text.ts) */
export const SCHEDULING_LIMITS = {
  chairName: 100,
  blockReason: 200,
} as const;

export const CHAIR_MAX_SORT_ORDER = 10_000;

/** Duración de cada casilla de la cuadrícula, en minutos */
export const SLOT_MINUTES_DEFAULT = 15;
export const SLOT_MINUTES_MIN = 5;
export const SLOT_MINUTES_MAX = 120;

/** Duración máxima de un bloqueo, en días de 24 horas */
export const BLOCK_MAX_DAYS = 366;
/** Días por consulta, ambos extremos incluidos */
export const BLOCKS_MAX_RANGE_DAYS = 366;
export const AVAILABILITY_MAX_RANGE_DAYS = 31;

/** Fechas que acepta la agenda: evita años que Postgres o Date no representan igual */
export const SCHEDULING_MIN_DATE = '2000-01-01';
export const SCHEDULING_MAX_DATE = '2100-12-31';

const DAY_MS = 86_400_000;
const MINUTE_MS = 60_000;

/** 1 = lunes … 7 = domingo (ISO 8601) */
export const WEEKDAYS = [1, 2, 3, 4, 5, 6, 7] as const;
export type Weekday = (typeof WEEKDAYS)[number];

// ---------------------------------------------------------------------------
// Validaciones
// ---------------------------------------------------------------------------

/** Hora local HH:mm, de 00:00 a 23:59 */
export function isLocalTime(value: unknown): value is string {
  return typeof value === 'string' && /^(?:[01][0-9]|2[0-3]):[0-5][0-9]$/.test(value);
}

/** Fecha YYYY-MM-DD real y dentro del rango de la agenda */
export function isSchedulingDate(value: unknown): value is string {
  return isIsoDate(value) && value >= SCHEDULING_MIN_DATE && value <= SCHEDULING_MAX_DATE;
}

const INSTANT_RE =
  /^([0-9]{4}-[0-9]{2}-[0-9]{2})T(?:[01][0-9]|2[0-3]):[0-5][0-9](?::[0-5][0-9](?:\.[0-9]{1,3})?)?(?:Z|[+-](?:0[0-9]|1[0-4]):[0-5][0-9])$/;

/** Instante ISO 8601 con zona explícita (Z o ±hh:mm). Sin zona sería ambiguo: se rechaza. */
export function isInstant(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const date = INSTANT_RE.exec(value)?.[1];
  return date !== undefined && isSchedulingDate(date);
}

/** Minutos desde las 00:00 de una hora HH:mm */
export function minutesOfDay(time: string): number {
  const [h, m] = time.split(':').map(Number);
  return h * 60 + m;
}

// ---------------------------------------------------------------------------
// Fechas y zona horaria
// ---------------------------------------------------------------------------

const utcDate = (date: string): number => Date.parse(`${date}T00:00:00Z`);

export function addDays(date: string, days: number): string {
  return new Date(utcDate(date) + days * DAY_MS).toISOString().slice(0, 10);
}

/** Cantidad de días entre dos fechas, ambas incluidas (mismo día = 1) */
export function countDays(from: string, to: string): number {
  return Math.round((utcDate(to) - utcDate(from)) / DAY_MS) + 1;
}

export function weekdayOf(date: string): Weekday {
  const day = new Date(utcDate(date)).getUTCDay(); // 0 = domingo
  return (day === 0 ? 7 : day) as Weekday;
}

// Crear un Intl.DateTimeFormat es caro y una semana de agenda hace decenas de conversiones
const formatters = new Map<string, Intl.DateTimeFormat>();

function formatterOf(timeZone: string): Intl.DateTimeFormat {
  let formatter = formatters.get(timeZone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat('en-US', {
      timeZone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric',
      hour: 'numeric', minute: 'numeric', second: 'numeric',
    });
    formatters.set(timeZone, formatter);
  }
  return formatter;
}

/** Diferencia (ms) entre el reloj de pared de la zona y UTC en ese instante */
function offsetAt(instant: number, timeZone: string): number {
  const parts: Record<string, number> = {};
  for (const { type, value } of formatterOf(timeZone).formatToParts(instant)) {
    if (type !== 'literal') parts[type] = Number(value);
  }
  const wall = Date.UTC(parts['year'], parts['month'] - 1, parts['day'], parts['hour'], parts['minute'], parts['second']);
  return wall - Math.floor(instant / 1000) * 1000;
}

/**
 * Instante en que el reloj de la zona marca esa fecha (YYYY-MM-DD) y hora (HH:mm).
 * - Hora que ocurre dos veces: la primera.
 * - Hora que no existe: se avanza lo que dura el salto.
 */
export function zonedTimeToInstant(date: string, time: string, timeZone: string): Date {
  const wall = utcDate(date) + minutesOfDay(time) * MINUTE_MS;
  // Las dos diferencias posibles alrededor de un cambio de hora; iguales casi siempre
  const before = offsetAt(wall - DAY_MS, timeZone);
  const after = offsetAt(wall + DAY_MS, timeZone);
  const matches = [before, after]
    .map((offset) => ({ offset, instant: wall - offset }))
    .filter(({ offset, instant }) => offsetAt(instant, timeZone) === offset)
    .map(({ instant }) => instant);
  return new Date(matches.length > 0 ? Math.min(...matches) : wall - before);
}

/** Instantes que abarcan los días locales from..to, ambos incluidos. `end` es exclusivo. */
export function localDaysToInterval(from: string, to: string, timeZone: string): Interval {
  return {
    start: zonedTimeToInstant(from, '00:00', timeZone).getTime(),
    end: zonedTimeToInstant(addDays(to, 1), '00:00', timeZone).getTime(),
  };
}

// ---------------------------------------------------------------------------
// Intervalos y disponibilidad
// ---------------------------------------------------------------------------

/** Intervalo en milisegundos desde epoch. Incluye `start` y excluye `end`. */
export interface Interval {
  start: number;
  end: number;
}

export interface ScheduleWindow extends Interval {
  slotMinutes: number;
}

/** Lo que el cálculo necesita de un horario semanal */
export interface WeeklyHours {
  weekday: number;
  startTime: string; // HH:mm
  endTime: string; // HH:mm
  slotMinutes: number;
}

/** Lo que el cálculo necesita de un bloqueo. Sin profesional ni sillón: toda la sucursal. */
export interface BlockedTime extends Interval {
  professionalId: string | null;
  chairId: string | null;
}

/** Tramos concretos de un horario semanal en los días locales from..to, en orden */
export function expandWeeklyHours(
  hours: readonly WeeklyHours[], from: string, to: string, timeZone: string,
): ScheduleWindow[] {
  const out: ScheduleWindow[] = [];
  for (let date = from; date <= to; date = addDays(date, 1)) {
    const weekday = weekdayOf(date);
    for (const h of hours) {
      if (h.weekday !== weekday) continue;
      const start = zonedTimeToInstant(date, h.startTime, timeZone).getTime();
      const end = zonedTimeToInstant(date, h.endTime, timeZone).getTime();
      // Un tramo dentro de la hora que no existe puede quedar vacío
      if (start < end) out.push({ start, end, slotMinutes: h.slotMinutes });
    }
  }
  return out.sort((a, b) => a.start - b.start);
}

/** Ordena y une los intervalos que se cruzan o se tocan */
export function mergeIntervals(intervals: readonly Interval[]): Interval[] {
  const out: Interval[] = [];
  for (const { start, end } of [...intervals].sort((a, b) => a.start - b.start)) {
    const last = out[out.length - 1];
    if (last && start <= last.end) last.end = Math.max(last.end, end);
    else out.push({ start, end });
  }
  return out;
}

/** Partes comunes a dos listas ya unidas con mergeIntervals */
function intersect(a: readonly Interval[], b: readonly Interval[]): Interval[] {
  const out: Interval[] = [];
  for (const x of a) {
    for (const y of b) {
      const start = Math.max(x.start, y.start);
      const end = Math.min(x.end, y.end);
      if (start < end) out.push({ start, end });
    }
  }
  return out;
}

/** Cada tramo menos los intervalos ocupados. Un tramo puede partirse en varios. */
export function subtractIntervals(
  windows: readonly ScheduleWindow[], busy: readonly Interval[],
): ScheduleWindow[] {
  const merged = mergeIntervals(busy);
  return windows.flatMap(({ start, end, slotMinutes }) => {
    const out: ScheduleWindow[] = [];
    let cursor = start;
    for (const b of merged) {
      if (b.end <= cursor || b.start >= end) continue;
      if (b.start > cursor) out.push({ start: cursor, end: b.start, slotMinutes });
      cursor = b.end;
    }
    if (cursor < end) out.push({ start: cursor, end, slotMinutes });
    return out;
  });
}

export interface AvailabilityInput {
  professionalId: string;
  hours: readonly WeeklyHours[];
  blocks: readonly BlockedTime[];
  /** Sillones activos de la sucursal */
  activeChairIds: readonly string[];
  from: string; // YYYY-MM-DD
  to: string; // YYYY-MM-DD, incluido
  timeZone: string;
}

/**
 * Franjas libres de un profesional en una sucursal: su horario menos
 * - los bloqueos de toda la sucursal,
 * - los suyos (los de otros profesionales no cuentan), y
 * - los momentos en que TODOS los sillones activos están bloqueados. Mientras quede uno
 *   libre, el bloqueo de un sillón no quita horas.
 * Sin sillones activos no hay dónde atender: ninguna franja.
 */
export function computeAvailability(input: AvailabilityInput): ScheduleWindow[] {
  const { professionalId, hours, blocks, activeChairIds, from, to, timeZone } = input;
  if (activeChairIds.length === 0) return [];

  const direct = blocks.filter(
    (b) => b.chairId === null && (b.professionalId === null || b.professionalId === professionalId),
  );
  const allChairsBlocked = activeChairIds
    .map((id) => mergeIntervals(blocks.filter((b) => b.chairId === id)))
    .reduce(intersect);

  return subtractIntervals(
    expandWeeklyHours(hours, from, to, timeZone), [...direct, ...allChairsBlocked],
  );
}

// ---------------------------------------------------------------------------
// Forma de las respuestas (JSON de la API)
// ---------------------------------------------------------------------------

/** GET /branches/:branchId/chairs (lista), POST, PATCH, archive y unarchive */
export interface Chair {
  id: string;
  branchId: string;
  name: string;
  sortOrder: number;
  isActive: boolean;
  createdAt: string; // ISO 8601
  updatedAt: string; // ISO 8601
}

/** GET /schedules (lista), POST, PATCH, archive y unarchive */
export interface ProfessionalSchedule extends WeeklyHours {
  id: string;
  branchId: string;
  /** userId del profesional */
  professionalId: string;
  isActive: boolean;
  createdAt: string; // ISO 8601
  updatedAt: string; // ISO 8601
}

/** GET /schedule-blocks (lista) y POST */
export interface ScheduleBlock {
  id: string;
  branchId: string;
  startsAt: string; // ISO 8601
  endsAt: string; // ISO 8601
  /**
   * null: oculto. El motivo del bloqueo de un profesional puede ser un dato de salud suyo
   * (p. ej. una licencia), así que solo lo ven él y el admin.
   */
  reason: string | null;
  professionalId: string | null;
  chairId: string | null;
  createdAt: string; // ISO 8601
}

/** GET /members */
export interface ClinicMember {
  userId: string;
  fullName: string;
  role: 'admin' | 'dentist' | 'assistant' | 'reception';
  /** Sucursales activas a las que accede (un admin, todas); la principal primero */
  branches: SessionBranch[];
}

/** GET /availability */
export interface AvailabilityResponse {
  timezone: string; // IANA, p. ej. America/Santiago
  windows: {
    startsAt: string; // ISO 8601
    endsAt: string; // ISO 8601
    slotMinutes: number;
  }[];
}
