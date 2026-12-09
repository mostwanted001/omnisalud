/**
 * Configuración de drizzle-kit.
 *
 * Carga explícitamente el archivo de entorno indicado por DOTENV_CONFIG_PATH
 * (por defecto `.env`, relativo a api/) con `override: true`, para que una
 * DATABASE_MIGRATION_URL exportada en el shell no gane sobre el archivo.
 *
 * Si el archivo es `.env.test`, exige que la URL apunte a la base omnisalud_test
 * con el rol omnisalud_owner.
 *
 * Nunca imprime valores: los errores solo nombran claves y reglas.
 */
import { existsSync } from 'node:fs';
import { basename, resolve } from 'node:path';
import { config } from 'dotenv';
import { defineConfig } from 'drizzle-kit';

const URL_KEY = 'DATABASE_MIGRATION_URL';
const TEST_ENV_FILE = '.env.test';
const TEST_DB_NAME = 'omnisalud_test';
const OWNER_ROLE = 'omnisalud_owner';

function fail(msg: string): never {
  throw new Error(`[drizzle.config] ${msg}`);
}

const envFile = process.env.DOTENV_CONFIG_PATH ?? '.env';
const envPath = resolve(__dirname, envFile);
const envName = basename(envPath);

if (!existsSync(envPath)) fail(`no existe el archivo de entorno ${envName}`);

const loaded = config({ path: envPath, override: true, quiet: true });
if (loaded.error) fail(`no se pudo cargar el archivo de entorno ${envName}`);

const migrationUrl = process.env[URL_KEY];
if (!migrationUrl) fail(`falta ${URL_KEY} en ${envName}`);

if (envName === TEST_ENV_FILE) {
  let u: URL;
  try {
    u = new URL(migrationUrl);
  } catch {
    fail(`${URL_KEY} de ${envName} no es una URL válida`);
  }
  if (!/^postgres(ql)?:$/.test(u.protocol)) {
    fail(`${URL_KEY} de ${envName} no es una URL de Postgres`);
  }
  if (decodeURIComponent(u.username) !== OWNER_ROLE) {
    fail(`${URL_KEY} de ${envName} debe usar el rol ${OWNER_ROLE}`);
  }
  if (decodeURIComponent(u.pathname.replace(/^\//, '')) !== TEST_DB_NAME) {
    fail(`${URL_KEY} de ${envName} debe apuntar a la base ${TEST_DB_NAME}`);
  }
}

export default defineConfig({
  dialect: 'postgresql',
  schema: './src/db/schema.ts',
  out: './drizzle',
  dbCredentials: { url: migrationUrl },
  strict: true,
  verbose: true,
});
