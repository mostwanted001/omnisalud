/**
 * Utilidad para tests unitarios (no es una suite: el sufijo "-spec.ts" solo la deja
 * fuera del build). DatabaseService falso con el generador de SQL real de drizzle:
 * captura cada sentencia y responde con filas preparadas. No hay ninguna base detrás.
 */
import { drizzle } from 'drizzle-orm/pg-proxy';
import type { DatabaseService, Tx } from '../db/database.service';

/** Filas de una sentencia: cada fila es un arreglo, en el orden de las columnas pedidas */
export type Rows = unknown[][];

export interface CapturedQuery {
  sql: string;
  params: unknown[];
}

/** `results`: filas de cada sentencia, en orden. Una sentencia de más hace fallar el test. */
export function makeFakeDb(results: Rows[]) {
  const pending = [...results];
  const queries: CapturedQuery[] = [];
  const tx = drizzle((sql, params) => {
    queries.push({ sql: sql.replace(/\s+/g, ' ').trim(), params });
    const rows = pending.shift();
    if (!rows) return Promise.reject(new Error(`sentencia inesperada: ${sql}`));
    return Promise.resolve({ rows });
  }) as unknown as Tx;

  const withClinic = jest.fn((_ctx: unknown, fn: (t: Tx) => Promise<unknown>) => fn(tx));
  const db = { withClinic, withoutClinic: jest.fn() } as unknown as DatabaseService;
  /** Sentencias que escriben (insert, update, delete) */
  const writes = () => queries.filter((q) => /^(insert|update|delete)/i.test(q.sql));
  return { db, tx, withClinic, queries, writes, pending };
}
