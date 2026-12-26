/**
 * Lectura segura de errores de Postgres. Drizzle envuelve el error de pg en
 * DrizzleQueryError (cuyo `message` trae SQL y parámetros), así que solo se
 * leen `code` y `constraint` recorriendo la cadena de `cause`. Nunca el mensaje.
 */
export interface PgErrorInfo {
  code: string;
  constraint?: string;
}

export function findPgError(err: unknown): PgErrorInfo | undefined {
  let current: unknown = err;
  for (let depth = 0; depth < 5 && current && typeof current === 'object'; depth++) {
    const { code, constraint } = current as { code?: unknown; constraint?: unknown };
    if (typeof code === 'string' && /^[0-9A-Z]{5}$/.test(code)) {
      return { code, constraint: typeof constraint === 'string' ? constraint : undefined };
    }
    current = (current as { cause?: unknown }).cause;
  }
  return undefined;
}

/** true solo si es un 23P01 (exclusion_violation) sobre la constraint indicada */
export function isExclusionViolation(err: unknown, constraint: string): boolean {
  const pg = findPgError(err);
  return pg?.code === '23P01' && pg.constraint === constraint;
}

/** true solo si es un 23505 (unique_violation) sobre la constraint indicada */
export function isUniqueViolation(err: unknown, constraint: string): boolean {
  const pg = findPgError(err);
  return pg?.code === '23505' && pg.constraint === constraint;
}
