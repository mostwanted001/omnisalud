import 'dotenv/config';
import pg from 'pg';
import argon2 from 'argon2';

if (process.env.APP_ENV && process.env.APP_ENV !== 'dev') {
  throw new Error('El seed solo corre en dev');
}

const client = new pg.Client({ connectionString: process.env.DATABASE_MIGRATION_URL });
await client.connect();
const hash = await argon2.hash('Demo2026!', { type: argon2.argon2id });

try {
  await client.query('BEGIN');
  const { rows: [clinic] } = await client.query(
    `INSERT INTO clinics (name, slug, status) VALUES ('Clínica Demo', 'demo', 'active') RETURNING id`);
  const { rows: [user] } = await client.query(
    `INSERT INTO users (email, password_hash, full_name)
     VALUES ('admin@demo.cl', $1, 'Admin Demo') RETURNING id`, [hash]);
  await client.query(
    `INSERT INTO clinic_members (clinic_id, user_id, role) VALUES ($1, $2, 'admin')`,
    [clinic.id, user.id]);
  // Igual que el backfill de 0009. branches y member_branches tienen FORCE RLS: el rol de
  // DATABASE_MIGRATION_URL debe poder saltarlo (en dev, omnisalud_owner es superusuario).
  const { rows: [branch] } = await client.query(
    `INSERT INTO branches (clinic_id, name, is_main) VALUES ($1, 'Casa matriz', true) RETURNING id`,
    [clinic.id]);
  await client.query(
    `INSERT INTO member_branches (clinic_id, user_id, branch_id) VALUES ($1, $2, $3)`,
    [clinic.id, user.id, branch.id]);
  await client.query('COMMIT');
  console.log('Listo → admin@demo.cl / Demo2026!');
} catch (e) {
  await client.query('ROLLBACK');
  console.error('Error:', e.message);
  process.exitCode = 1;
} finally {
  await client.end();
}