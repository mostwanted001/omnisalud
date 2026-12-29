/**
 * Importa los aranceles exportados de Dentalink a la clínica demo (OMNI-55). Solo dev.
 * Desde api/:
 *
 *   npm run import:aranceles -- <catalogo.csv> <precios.csv>              simula, no escribe
 *   npm run import:aranceles -- <catalogo.csv> <precios.csv> --importar   importa
 *
 * --elegir=5914,5811: ids de Dentalink que ganan cuando una prestación tiene varios precios
 * en un mismo arancel.
 */
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { HttpException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import { eq, sql } from 'drizzle-orm';
import { AppModule } from '../../src/app.module';
import type { AuthUser, Role } from '../../src/auth/auth.types';
import type { Env } from '../../src/config/env';
import { DatabaseService } from '../../src/db/database.service';
import { clinics } from '../../src/db/schema';
import { readInput } from './csv';
import { PricingImporter } from './importer';
import { formatReport } from './report';

const DEMO_CLINIC_SLUG = 'demo';
const DEMO_ADMIN_EMAIL = 'admin@demo.cl';

/** Error con un mensaje propio, seguro de mostrar */
class ImportError extends Error {}

/** Solo la base de dev local. El APP_ENV por defecto es dev, así que no basta con mirarlo. */
function assertDev(config: ConfigService<Env, true>): void {
  const { hostname, pathname } = new URL(config.get('DATABASE_URL', { infer: true }));
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(hostname) && pathname === '/omnisalud';
  if (config.get('APP_ENV', { infer: true }) !== 'dev' || !local) {
    throw new ImportError('Este script solo corre en dev, contra la base local omnisalud');
  }
}

/** Contexto del admin de la clínica demo, con las mismas funciones auth_* del login */
async function demoAdmin(db: DatabaseService): Promise<AuthUser> {
  const memberships = await db.withoutClinic(async (d) => {
    const users = await d.execute<{ id: string }>(
      sql`SELECT id FROM auth_find_user(${DEMO_ADMIN_EMAIL}) WHERE is_active`);
    if (users.rows.length !== 1) return [];
    const userId = users.rows[0].id;
    const found = await d.execute<{ clinic_id: string; role: Role }>(
      sql`SELECT clinic_id, role FROM auth_user_clinics(${userId})`);
    return found.rows.map((r) => ({ userId, clinicId: r.clinic_id, role: r.role }));
  });
  for (const ctx of memberships.filter((m) => m.role === 'admin')) {
    const [clinic] = await db.withClinic(ctx, (tx) =>
      tx.select({ slug: clinics.slug }).from(clinics).where(eq(clinics.id, ctx.clinicId)));
    if (clinic?.slug === DEMO_CLINIC_SLUG) return ctx;
  }
  throw new ImportError('No existe la clínica demo con su admin: corre scripts/seed-dev.mjs');
}

async function main(): Promise<void> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { importar: { type: 'boolean', default: false }, elegir: { type: 'string', default: '' } },
  });
  if (positionals.length !== 2) {
    throw new ImportError('Uso: npm run import:aranceles -- <catalogo.csv> <precios.csv> [--elegir=<ids>] [--importar]');
  }
  const [catalogCsv, pricesCsv] = positionals.map((p) => readFileSync(p, 'utf8'));
  const input = readInput(catalogCsv, pricesCsv);
  const chosen = new Set(values.elegir.split(',').map((s) => s.trim()).filter(Boolean));

  const app = await NestFactory.createApplicationContext(AppModule, { logger: ['error'], abortOnError: false });
  try {
    assertDev(app.get<ConfigService<Env, true>>(ConfigService));
    const importer = new PricingImporter(app, await demoAdmin(app.get(DatabaseService)));
    const plan = await importer.plan(input, chosen);
    console.log(`${values.importar ? 'IMPORTACIÓN' : 'SIMULACIÓN: no se escribe nada'}\n\n${formatReport(plan)}`);
    const blocked = plan.errors.length > 0 || plan.resolved.conflicts.length > 0;
    if (blocked) console.log('\nNo se puede importar hasta resolver los errores y los precios por decidir.');
    if (!values.importar || blocked) {
      if (values.importar) process.exitCode = 1;
      return;
    }
    await importer.apply(plan);
    console.log(`\nIMPORTADO. Estado final:\n\n${formatReport(await importer.plan(input, chosen))}`);
  } finally {
    await app.close();
  }
}

main().catch((err: unknown) => {
  // Otros errores pueden traer la URL de conexión o la consulta: solo se muestra su código
  const { code } = (err ?? {}) as { code?: unknown };
  const known = err instanceof ImportError || err instanceof HttpException;
  console.error(known ? `Error: ${err.message}` : `Error inesperado${typeof code === 'string' ? ` (${code})` : ''}`);
  console.error('Si estaba importando, vuelve a ejecutarlo: completa lo que falte sin repetir nada.');
  process.exitCode = 1;
});
