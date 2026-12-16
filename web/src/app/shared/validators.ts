import type { ValidatorFn } from '@angular/forms';
import { isValidRut } from './rut';

export const rutValidator: ValidatorFn = (c) =>
  !c.value || isValidRut(c.value) ? null : { rut: true };

/** Fecha local de hoy en 'YYYY-MM-DD' */
export function todayISO(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export const notFutureDate: ValidatorFn = (c) =>
  c.value && c.value > todayISO() ? { future: true } : null;