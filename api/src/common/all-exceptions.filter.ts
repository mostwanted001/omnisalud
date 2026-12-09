import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import type { Request, Response } from 'express';

const MAX_PATH_LOG = 200;

/**
 * Busca un código SQLSTATE de Postgres (5 caracteres) en el error o en su `cause`.
 * Drizzle envuelve el error de pg en DrizzleQueryError, cuyo `message` incluye
 * el SQL y los parámetros: por eso solo se extrae el código, nunca el mensaje.
 */
export function extractPgCode(err: unknown): string | undefined {
  let current: unknown = err;
  for (let depth = 0; depth < 5 && current && typeof current === 'object'; depth++) {
    const code = (current as { code?: unknown }).code;
    if (typeof code === 'string' && /^[0-9A-Z]{5}$/.test(code)) return code;
    current = (current as { cause?: unknown }).cause;
  }
  return undefined;
}

/**
 * Ruta para el log: el patrón de la ruta si Nest la resolvió (p. ej. `/patients/:id`,
 * así no quedan RUTs ni ids en el log), o el path sin query string, recortado y
 * sin caracteres de control (evita inyectar líneas falsas en el log).
 */
function routeForLog(req: Request): string {
  const pattern = (req.route as { path?: unknown } | undefined)?.path;
  const raw =
    typeof pattern === 'string'
      ? `${req.baseUrl ?? ''}${pattern}`
      : (req.originalUrl ?? req.url ?? '').split('?')[0];
  // eslint-disable-next-line no-control-regex
  return raw.replace(/[\u0000-\u001f\u007f]/g, '').slice(0, MAX_PATH_LOG);
}

/**
 * Filtro global.
 * - HttpException (400 de ValidationPipe, 401, 403, 429 del throttler...): conserva status y cuerpo.
 * - Cualquier otro error: 500 con mensaje genérico, sin detalles internos.
 * - Log: solo método, ruta, status, código de Postgres (si hay) e id de correlación.
 *   Nunca SQL, parámetros, body, mensaje ni stack.
 */
@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  private readonly logger = new Logger('HTTP');

  catch(exception: unknown, host: ArgumentsHost): void {
    const http = host.switchToHttp();
    const req = http.getRequest<Request>();
    const res = http.getResponse<Response>();

    let status: number;
    let body: unknown;
    if (exception instanceof HttpException) {
      status = exception.getStatus();
      const r = exception.getResponse();
      body = typeof r === 'string' ? { statusCode: status, message: r } : r;
    } else {
      status = HttpStatus.INTERNAL_SERVER_ERROR;
      body = { statusCode: status, message: 'Error interno del servidor' };
    }

    const requestId: string | undefined = res.locals?.requestId;
    const pgCode = exception instanceof HttpException ? undefined : extractPgCode(exception);
    const line =
      `${req.method} ${routeForLog(req)} ${status}` +
      (pgCode ? ` pg=${pgCode}` : '') +
      ` rid=${requestId ?? '-'}`;
    if (status >= 500) this.logger.error(line);
    else this.logger.warn(line);

    if (res.headersSent) return; // ya se empezó a responder: no se puede cambiar
    res.status(status).json(body);
  }
}
