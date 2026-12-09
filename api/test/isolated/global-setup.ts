/**
 * globalSetup de jest-e2e-isolated.json: deja las fixtures en su estado inicial
 * antes de toda la suite. Si api/.env.test o la base no son de test, falla aquí y
 * no corre ningún test.
 */
import { seedFixtures } from './fixtures';

export default async function globalSetup(): Promise<void> {
  await seedFixtures();
}
