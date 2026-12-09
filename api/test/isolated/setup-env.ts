/**
 * setupFiles de jest-e2e-isolated.json: corre en cada archivo de test ANTES de
 * importar la app. Copia a process.env las variables de api/.env.test (pisando las
 * del shell) para que @nestjs/config no use las de api/.env (dev).
 *
 * La URL del dueño (DATABASE_MIGRATION_URL) no se copia, y si viene del shell se
 * borra: la API no recibe credenciales del dueño ni en tests (regla 3).
 */
import { loadTestEnv, OWNER_URL_KEY } from './test-env';

const env = loadTestEnv();
for (const [key, value] of Object.entries(env.api)) {
  process.env[key] = value;
}
delete process.env[OWNER_URL_KEY];
