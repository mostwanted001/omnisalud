import { ValidationPipe, type INestApplication } from '@nestjs/common';

/**
 * Configuración global de la app, compartida por main.ts y los tests e2e
 * para que ambos se comporten igual. No incluye listen ni el puerto.
 */
export function configureApp(app: INestApplication): void {
  app.enableShutdownHooks(); // cierra el pool de conexiones limpiamente al detener la API
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true }));
}
