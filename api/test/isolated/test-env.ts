/**
 * Lectura y validación de api/.env.test para la suite e2e aislada.
 *
 * Reglas (se niega a seguir si no se cumplen):
 * - api/.env.test existe y define todas las claves que la API necesita, para que
 *   @nestjs/config NO complete las faltantes desde api/.env (dev).
 * - APP_ENV = test (en el archivo y, si viene definida, también en el entorno).
 * - DATABASE_URL y DATABASE_MIGRATION_URL apuntan a la base omnisalud_test, con
 *   los roles omnisalud_app y omnisalud_owner respectivamente.
 *
 * Nunca imprime valores: los errores solo nombran claves.
 */
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parse } from 'dotenv';

export const TEST_DB_NAME = 'omnisalud_test';
export const TEST_APP_ENV = 'test';
export const ENV_TEST_PATH = resolve(__dirname, '..', '..', '.env.test');

/** Claves que la API lee (envSchema) y que .env.test debe traer explícitas */
const API_KEYS = ['APP_ENV', 'PORT', 'DATABASE_URL', 'JWT_SECRET', 'JWT_TTL_SECONDS'] as const;
/** Solo para fixtures y migraciones; nunca se copia a process.env */
export const OWNER_URL_KEY = 'DATABASE_MIGRATION_URL';

export interface TestEnv {
  /** Variables para process.env de la API (sin la URL del dueño) */
  api: Record<(typeof API_KEYS)[number], string>;
  /** URL del dueño: solo para fixtures, con conexión directa */
  ownerUrl: string;
}

function fail(msg: string): never {
  throw new Error(`[e2e aislado] ${msg}`);
}

function checkDbUrl(key: string, url: string, expectedUser: string): void {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    fail(`${key} no es una URL válida`);
  }
  if (!/^postgres(ql)?:$/.test(u.protocol)) fail(`${key} no es una URL de Postgres`);
  const db = decodeURIComponent(u.pathname.replace(/^\//, ''));
  if (db !== TEST_DB_NAME) fail(`${key} no apunta a la base ${TEST_DB_NAME}`);
  if (decodeURIComponent(u.username) !== expectedUser) {
    fail(`${key} debe usar el rol ${expectedUser}`);
  }
}

let cached: TestEnv | undefined;

export function loadTestEnv(): TestEnv {
  if (cached) return cached;
  if (!existsSync(ENV_TEST_PATH)) {
    fail('falta api/.env.test (copiar desde api/.env.test.example)');
  }
  const raw = parse(readFileSync(ENV_TEST_PATH));

  const missing = [...API_KEYS, OWNER_URL_KEY].filter((k) => !raw[k]);
  if (missing.length) fail(`faltan claves en api/.env.test: ${missing.join(', ')}`);

  if (raw.APP_ENV !== TEST_APP_ENV) fail(`APP_ENV de api/.env.test debe ser "${TEST_APP_ENV}"`);
  if (process.env.APP_ENV !== undefined && process.env.APP_ENV !== TEST_APP_ENV) {
    fail(`APP_ENV del entorno debe ser "${TEST_APP_ENV}" o no estar definida`);
  }

  checkDbUrl('DATABASE_URL', raw.DATABASE_URL, 'omnisalud_app');
  checkDbUrl(OWNER_URL_KEY, raw[OWNER_URL_KEY], 'omnisalud_owner');

  const api = Object.fromEntries(API_KEYS.map((k) => [k, raw[k]])) as TestEnv['api'];
  cached = { api, ownerUrl: raw[OWNER_URL_KEY] };
  return cached;
}
