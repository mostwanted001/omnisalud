/** Búsqueda por texto con ILIKE: el texto del usuario se busca literal, sin comodines. */
import { sql, type SQL } from 'drizzle-orm';
import type { AnyPgColumn } from 'drizzle-orm/pg-core';

/**
 * Escapa los comodines de LIKE/ILIKE para buscar el texto literal.
 * Se usa junto con `ESCAPE '\'` explícito en la consulta. El orden importa:
 * primero la barra, para no duplicar las barras agregadas por % y _.
 */
export function escapeLike(input: string): string {
  return input.replace(/[\\%_]/g, (c) => `\\${c}`);
}

/** Patrón "contiene" ya escapado */
export function containsPattern(input: string): string {
  return `%${escapeLike(input)}%`;
}

/** ILIKE con ESCAPE explícito: el patrón ya viene escapado por escapeLike */
export const ilike = (col: AnyPgColumn | SQL, pattern: string): SQL =>
  sql`${col} ILIKE ${pattern} ESCAPE '\\'`;
