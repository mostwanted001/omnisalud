import { ValidationPipe, type INestApplication } from '@nestjs/common';
import { AllExceptionsFilter } from './common/all-exceptions.filter';
import { requestIdMiddleware } from './common/request-id';

/**
 * ValidationPipe global (también lo usan los tests unitarios de DTOs).
 * transform: el controlador recibe la instancia del DTO ya validada, con los @Transform
 * aplicados (trim, normalización de RUT, números de la query) y los valores por defecto.
 * Sin conversión implícita: solo convierte lo que el DTO declara con @Type/@Transform.
 */
export function createValidationPipe(): ValidationPipe {
  return new ValidationPipe({
    whitelist: true,
    forbidNonWhitelisted: true,
    transform: true,
    transformOptions: { enableImplicitConversion: false },
  });
}

/**
 * Configuración global de la app, compartida por main.ts y los tests e2e
 * para que ambos se comporten igual. No incluye listen ni el puerto.
 */
export function configureApp(app: INestApplication): void {
  app.enableShutdownHooks(); // cierra el pool de conexiones limpiamente al detener la API
  app.use(requestIdMiddleware); // x-request-id en todas las respuestas
  app.useGlobalFilters(new AllExceptionsFilter()); // errores sin detalles internos
  app.useGlobalPipes(createValidationPipe());
}
