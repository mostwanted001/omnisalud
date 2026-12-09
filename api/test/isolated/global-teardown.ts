/**
 * globalTeardown de jest-e2e-isolated.json: borra solo las filas de las fixtures.
 * Con KEEP_FIXTURES=1 las deja (útil para inspeccionar con psql tras una falla).
 */
import { cleanupFixtures } from './fixtures';

export default async function globalTeardown(): Promise<void> {
  if (process.env.KEEP_FIXTURES === '1') return;
  await cleanupFixtures();
}
