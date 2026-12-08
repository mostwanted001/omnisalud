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
    `INSERT INTO clinics (name) VALUES ('Clínica Demo') RETURNING id`);
  const { rows: [user] } = await client.query(
    `INSERT INTO users (email, password_hash, full_name)
     VALUES ('admin@demo.cl', $1, 'Admin Demo') RETURNING id`, [hash]);
  await client.query(
    `INSERT INTO clinic_members (clinic_id, user_id, role) VALUES ($1, $2, 'admin')`,
    [clinic.id, user.id]);
  await client.query('COMMIT');
  console.log('Listo → admin@demo.cl / Demo2026!');
} catch (e) {
  await client.query('ROLLBACK');
  console.error('Error:', e.message);
  process.exitCode = 1;
} finally {
  await client.end();
}