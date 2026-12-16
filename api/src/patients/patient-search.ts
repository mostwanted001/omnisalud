import { normalizeRut } from '../../../shared/src/rut';

/**
 * Escapa los comodines de LIKE/ILIKE para buscar el texto literal.
 * Se usa junto con `ESCAPE '\'` explícito en la consulta. El orden importa:
 * primero la barra, para no duplicar las barras agregadas por % y _.
 */
export function escapeLike(input: string): string {
  return input.replace(/[\\%_]/g, (c) => `\\${c}`);
}

/** Máximo de una columna integer de Postgres (int4) */
export const PG_INT4_MAX = 2_147_483_647;

/**
 * Si q (ya con trim) es solo dígitos y cabe en integer, el número interno a buscar.
 * null si tiene otros caracteres, es 0 o excede int4: en ese caso no se agrega la
 * condición (pasar un valor fuera de rango a Postgres daría 22003 → 500).
 * Los ceros a la izquierda se ignoran ("007" → 7). Se compara como texto antes de
 * convertir, para no depender de la precisión de Number con entradas enormes.
 */
export function parseInternalNumberQuery(q: string): number | null {
  if (!/^[0-9]+$/.test(q)) return null;
  const digits = q.replace(/^0+/, '');
  if (digits === '') return null; // solo ceros: internal_number > 0
  const max = String(PG_INT4_MAX);
  if (digits.length > max.length || (digits.length === max.length && digits > max)) return null;
  return Number(digits);
}

/** Patrón "contiene" ya escapado */
export function containsPattern(input: string): string {
  return `%${escapeLike(input)}%`;
}

/**
 * Si la búsqueda parece un RUT (con puntos, guion o K), devuelve la forma en que
 * se guarda: el RUT normalizado si es válido ("12.345.678-5" → "12345678-5"),
 * o, si es parcial, el texto sin puntos ni espacios y con K mayúscula
 * ("12.345" → "12345"). null si no parece RUT o si no cambia nada.
 */
export function rutSearchVariant(q: string): string | null {
  const full = normalizeRut(q);
  if (full) return full === q ? null : full;
  if (!/^[0-9][0-9.\s]*(-[0-9kK]?)?$/.test(q)) return null;
  const partial = q.replace(/[.\s]/g, '').toUpperCase();
  return partial && partial !== q ? partial : null;
}
