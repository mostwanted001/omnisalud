import { ConflictException } from '@nestjs/common';
import { isUniqueViolation } from '../common/pg-errors';

/**
 * 23505 sobre uno de los índices indicados → 409 con su mensaje (genérico, sin datos de
 * la fila). Cualquier otro error se devuelve igual (termina en 500).
 */
export function mapUniqueViolation(err: unknown, messages: Record<string, string>): unknown {
  for (const [constraint, message] of Object.entries(messages)) {
    if (isUniqueViolation(err, constraint)) return new ConflictException(message);
  }
  return err;
}
