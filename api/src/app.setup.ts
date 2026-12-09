import { ValidationPipe, type INestApplication } from '@nestjs/common';
import { AllExceptionsFilter } from './common/all-exceptions.filter';
import { requestIdMiddleware } from './common/request-id';

/**
 * Configuración global de la app, compartida por main.ts y los tests e2e
 * para que ambos se comporten igual. No incluye listen ni el puerto.
 */
export function configureApp(app: INestApplication): void {
  app.enableShutdownHooks(); // cierra el pool de conexiones limpiamente al detener la API
  app.use(requestIdMiddleware); // x-request-id en todas las respuestas
  app.useGlobalFilters(new AllExceptionsFilter()); // errores sin detalles internos
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true }));
}
