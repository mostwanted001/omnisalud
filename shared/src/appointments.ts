/**
 * Citas: estados, canales, límites y forma de las respuestas de la API. TypeScript puro.
 *
 * El ESTADO dice en qué etapa va la cita y el CANAL por dónde fue el último contacto con el
 * paciente ("confirmada por WhatsApp" = confirmed + whatsapp). Nunca se mezclan.
 *
 * Los valores se usan en los DTOs, en los enums y CHECKs de la base (schema.ts) y en los
 * formularios: cambiarlos exige una migración nueva.
 */
export const APPOINTMENT_STATUSES = [
  'scheduled', // agendada
  'notified', // notificada
  'confirmed', // confirmada
  'waiting', // en sala de espera
  'in_progress', // en atención
  'completed', // atendida
  'no_show', // no asistió
  'cancelled', // anulada, siempre con motivo
] as const;
export type AppointmentStatus = (typeof APPOINTMENT_STATUSES)[number];

export const APPOINTMENT_CHANNELS = ['whatsapp', 'email', 'phone', 'online', 'in_person'] as const;
export type AppointmentChannel = (typeof APPOINTMENT_CHANNELS)[number];

/** Quién o qué originó la anulación: el paciente, la clínica o una reprogramación */
export const CANCELLATION_REASONS = ['patient', 'clinic', 'rescheduled'] as const;
export type CancellationReason = (typeof CANCELLATION_REASONS)[number];

/** Largo máximo de las notas, medido con textLength() (ver text.ts). Admiten varias líneas. */
export const APPOINTMENT_NOTES_MAX = 1000;
/** Duración máxima de una cita, en horas */
export const APPOINTMENT_MAX_HOURS = 24;
/** Días por consulta, ambos extremos incluidos */
export const APPOINTMENTS_MAX_RANGE_DAYS = 31;

/** GET /appointments (lista), POST, PATCH y PATCH /status */
export interface Appointment {
  id: string;
  branchId: string;
  patient: {
    id: string;
    firstName: string;
    lastName: string;
    socialName: string | null;
  };
  professional: {
    /** userId, el mismo de GET /members */
    id: string;
    fullName: string;
  };
  chairId: string;
  startsAt: string; // ISO 8601
  endsAt: string; // ISO 8601, exclusivo: 10:00-10:30 y 10:30-11:00 no se traslapan
  status: AppointmentStatus;
  /** Solo con status = cancelled; en los demás, null */
  cancellationReason: CancellationReason | null;
  /** Último canal informado, al agendar o al cambiar de estado */
  channel: AppointmentChannel;
  notes: string | null;
  createdAt: string; // ISO 8601
  updatedAt: string; // ISO 8601
}
