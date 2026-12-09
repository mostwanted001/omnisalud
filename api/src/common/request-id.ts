import { randomUUID } from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';

export const REQUEST_ID_HEADER = 'x-request-id';

// Solo se reutiliza un id entrante si es un UUID (36 caracteres, hex y guiones).
// Formato fijo: no permite inyectar saltos de línea ni texto arbitrario en los logs.
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Asigna un id de correlación a cada request y lo devuelve en `x-request-id`
 * en todas las respuestas (exitosas o no). Queda en `res.locals.requestId`
 * para que el filtro de excepciones lo use en el log.
 */
export function requestIdMiddleware(req: Request, res: Response, next: NextFunction): void {
  const incoming = req.headers[REQUEST_ID_HEADER];
  const id =
    typeof incoming === 'string' && UUID_RE.test(incoming) ? incoming.toLowerCase() : randomUUID();
  res.locals.requestId = id;
  res.setHeader(REQUEST_ID_HEADER, id);
  next();
}
