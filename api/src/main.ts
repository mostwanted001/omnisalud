import { NestFactory } from '@nestjs/core';
import { ConfigService } from '@nestjs/config';
import { AppModule } from './app.module';
import { configureApp } from './app.setup';
import type { Env } from './config/env';

async function bootstrap() {
  const app = await NestFactory.create(AppModule);
  configureApp(app);
  const config = app.get<ConfigService<Env, true>>(ConfigService);
  await app.listen(config.get('PORT', { infer: true }));
}
// Si el arranque falla, salir con código 1. No se imprime el error: podría incluir
// la URL de conexión u otros valores de configuración.
bootstrap().catch(() => {
  process.stderr.write('No se pudo iniciar la API\n');
  process.exit(1);
});
