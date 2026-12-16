/**
 * globalSetup de jest-e2e-isolated.json: parte de cero antes de toda la suite.
 * Primero borra lo que haya quedado de las fixtures (p. ej. pacientes de una corrida
 * con KEEP_FIXTURES=1), así los correlativos de A y B vuelven a empezar en 1; luego
 * crea clínicas, usuarios y membresías. Si api/.env.test o la base no son de test,
 * falla aquí y no corre ningún test.
 */
import { cleanupFixtures, seedFixtures } from './fixtures';

export default async function globalSetup(): Promise<void> {
  await cleanupFixtures();
  await seedFixtures();
}
