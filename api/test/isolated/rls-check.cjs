// Revisión RLS directa como omnisalud_app en omnisalud_test.
// Uso (desde api/): KEEP_FIXTURES=1 npm run test:e2e:isolated && npm run test:rls
// (las fixtures A/B deben existir; después correr la suite sin KEEP_FIXTURES para limpiarlas).
//
// - Lee SOLO api/.env.test y nunca imprime la URL.
// - Verifica rol omnisalud_app y base omnisalud_test antes de conectar (URL) y
//   después (current_user / current_database()).
// - Cada caso corre en BEGIN ... ROLLBACK: nada persiste aunque una escritura pasara
//   (si pasara, es un bug Crítico y el caso FALLA).
// - Exit code 1 si algún caso FALLA o si hay un error de conexión.
const path = require('path');
const fs = require('fs');

const API = path.resolve(__dirname, '..', '..');
const { parse } = require(require.resolve('dotenv', { paths: [API] }));
const { Client } = require(require.resolve('pg', { paths: [API] }));

const env = parse(fs.readFileSync(path.join(API, '.env.test')));
const u = new URL(env.DATABASE_URL);
if (u.pathname !== '/omnisalud_test' || u.username !== 'omnisalud_app') {
  throw new Error('DATABASE_URL de .env.test no es omnisalud_app@omnisalud_test');
}

const A = 'c11a0000-0000-4000-8000-00000000000a';
const B = 'c11b0000-0000-4000-8000-00000000000b';
const A_ADMIN = 'a0a00000-0000-4000-8000-000000000001';
const A_RECEP = 'a0a00000-0000-4000-8000-000000000002';
const B_ADMIN = 'b0b00000-0000-4000-8000-000000000001';
const B_RECEP = 'b0b00000-0000-4000-8000-000000000002';
const NEW_CLINIC = 'c11c0000-0000-4000-8000-0000000000cc';

const results = [];

async function check(c, name, ctx, sql, params, expect) {
  await c.query('BEGIN');
  let outcome;
  try {
    if (ctx) {
      await c.query(`SELECT set_config('app.clinic_id', $1, true), set_config('app.user_id', $2, true)`, [ctx.clinic, ctx.user]);
    }
    const r = params.length ? await c.query(sql, params) : await c.query(sql);
    if (Array.isArray(r)) { const last = r[r.length - 1]; r.rowCount = last.rowCount; r.rows = last.rows; }
    outcome = { ok: true, rowCount: r.rowCount, rows: r.rows };
  } catch (e) {
    outcome = { ok: false, code: e.code, msg: e.message.split('\n')[0] };
  } finally {
    await c.query('ROLLBACK');
  }
  const pass = expect(outcome);
  results.push({ pass, name, outcome: outcome.ok ? `ok rows=${outcome.rowCount} ${JSON.stringify(outcome.rows)}` : `error ${outcome.code}: ${outcome.msg}` });
}

(async () => {
  const c = new Client({ connectionString: env.DATABASE_URL });
  await c.connect();
  const who = (await c.query('SELECT current_user u, current_database() d')).rows[0];
  if (who.u !== 'omnisalud_app' || who.d !== 'omnisalud_test') {
    await c.end();
    throw new Error('conexión inesperada');
  }
  console.log(`conectado como ${who.u} a ${who.d}`);

  const zero = (o) => o.ok && Number(o.rows[0].n) === 0;
  const denied = (o) => !o.ok && o.code === '42501';
  const noRows = (o) => o.ok && o.rowCount === 0;
  const ctxA = { clinic: A, user: A_ADMIN };

  // Sin app.clinic_id
  for (const t of ['clinics', 'clinic_members', 'users']) {
    await check(c, `sin contexto: SELECT count(*) FROM ${t} → 0`, null, `SELECT count(*) n FROM ${t}`, [], zero);
  }

  // Con A fijada
  await check(c, 'A: clinics visibles = solo A', ctxA, `SELECT id FROM clinics`, [],
    (o) => o.ok && o.rowCount === 1 && o.rows[0].id === A);
  await check(c, 'A: clinic_members todas de A (4)', ctxA, `SELECT DISTINCT clinic_id, count(*) OVER () n FROM clinic_members`, [],
    (o) => o.ok && o.rowCount === 1 && o.rows[0].clinic_id === A && Number(o.rows[0].n) === 4);
  await check(c, 'A: clinics WHERE id = B → 0', ctxA, `SELECT count(*) n FROM clinics WHERE id = $1`, [B], zero);
  await check(c, 'A: clinic_members WHERE clinic_id = B → 0', ctxA, `SELECT count(*) n FROM clinic_members WHERE clinic_id = $1`, [B], zero);
  await check(c, 'A: users de B → 0', ctxA, `SELECT count(*) n FROM users WHERE id = ANY($1::uuid[])`, [[B_ADMIN, B_RECEP]], zero);
  await check(c, 'A: users visibles no incluyen emails de B', ctxA, `SELECT count(*) n FROM users WHERE email LIKE 'qa.b.%'`, [], zero);

  // INSERT con clinic_id de B
  await check(c, 'A: INSERT clinic_members (clinic_id = B) → RLS 42501', ctxA,
    `INSERT INTO clinic_members (clinic_id, user_id, role) VALUES ($1, $2, 'admin')`, [B, A_ADMIN], denied);
  await check(c, 'A: INSERT clinics (id ≠ A) → RLS 42501', ctxA,
    `INSERT INTO clinics (id, name) VALUES ($1, 'QA intrusa')`, [NEW_CLINIC], denied);

  // UPDATE sobre B o hacia B
  await check(c, 'A: UPDATE clinic_members de B → 0 filas', ctxA,
    `UPDATE clinic_members SET role = 'reception' WHERE clinic_id = $1`, [B], noRows);
  await check(c, 'A: UPDATE clinics B → 0 filas', ctxA,
    `UPDATE clinics SET name = 'QA hackeada' WHERE id = $1`, [B], noRows);
  await check(c, 'A: UPDATE clinic_members SET clinic_id = B (mover fila de A a B) → RLS 42501', ctxA,
    `UPDATE clinic_members SET clinic_id = $1 WHERE clinic_id = $2 AND user_id = $3`, [B, A, A_RECEP], denied);
  await check(c, 'A: UPDATE clinics SET id = B → 42501', ctxA,
    `UPDATE clinics SET id = $1 WHERE id = $2`, [B, A], denied);
  await check(c, 'A: UPDATE users.full_name de un usuario de B → 0 filas', ctxA,
    `UPDATE users SET full_name = 'QA hack' WHERE id = $1`, [B_ADMIN], noRows);
  await check(c, 'A: UPDATE users.full_name de otro usuario de A → 0 filas (solo el propio)', ctxA,
    `UPDATE users SET full_name = 'QA hack' WHERE id = $1`, [A_RECEP], noRows);
  await check(c, 'A: UPDATE users.is_active (columna no concedida) → 42501', ctxA,
    `UPDATE users SET is_active = false WHERE id = $1`, [A_ADMIN], denied);

  // DELETE: sin permiso
  await check(c, 'A: DELETE clinic_members de A → 42501 (sin permiso)', ctxA, `DELETE FROM clinic_members WHERE clinic_id = $1`, [A], denied);
  await check(c, 'A: DELETE clinic_members de B → 42501', ctxA, `DELETE FROM clinic_members WHERE clinic_id = $1`, [B], denied);
  await check(c, 'A: DELETE clinics → 42501', ctxA, `DELETE FROM clinics WHERE id = $1`, [B], denied);
  await check(c, 'A: DELETE users → 42501', ctxA, `DELETE FROM users WHERE id = $1`, [B_ADMIN], denied);
  await check(c, 'sin contexto: TRUNCATE clinic_members → 42501', null, `TRUNCATE clinic_members`, [], denied);

  // Intentos de saltarse RLS
  await check(c, 'SET row_security = off → error (no puede bypassear)', ctxA,
    `SET LOCAL row_security = off; SELECT count(*) n FROM clinic_members WHERE clinic_id = '${B}'`, [], (o) => !o.ok);
  await check(c, 'ALTER TABLE clinic_members DISABLE RLS → 42501 (no es dueño)', null,
    `ALTER TABLE clinic_members DISABLE ROW LEVEL SECURITY`, [], denied);
  await check(c, 'CREATE TABLE en public → 42501 (sin CREATE)', null,
    `CREATE TABLE qa_intrusa (x int)`, [], denied);

  // ---------------------------------------------------------------------------
  // patients (FORCE RLS, UPDATE por columnas, sin DELETE/TRUNCATE)
  // Los pacientes de fixture los crea la suite e2e por la API (KEEP_FIXTURES=1).
  // Precondición, leída como omnisalud_app con el contexto de cada clínica: debe
  // haber al menos un paciente en A y otro en B; si no, los casos sobre B serían vacíos.
  // ---------------------------------------------------------------------------
  const ctxB = { clinic: B, user: B_ADMIN };
  async function firstPatient(ctx) {
    await c.query('BEGIN');
    try {
      await c.query(`SELECT set_config('app.clinic_id', $1, true), set_config('app.user_id', $2, true)`, [ctx.clinic, ctx.user]);
      const r = await c.query('SELECT id FROM patients ORDER BY internal_number LIMIT 1');
      return r.rows[0]?.id;
    } finally {
      await c.query('ROLLBACK');
    }
  }
  const pA = await firstPatient(ctxA);
  const pB = await firstPatient(ctxB);
  results.push({ pass: Boolean(pA && pB), name: 'patients: precondición, hay pacientes en A y en B (vistos con su propio contexto)', outcome: `A=${pA ? 'sí' : 'no'} B=${pB ? 'sí' : 'no'}` });

  if (pA && pB) {
    // INSERT válido salvo lo que cada caso rompe; internal_number alto para no chocar
    const insert = (clinic, createdBy, docType, docNumber) => [
      `INSERT INTO patients (clinic_id, internal_number, document_type, document_number, first_name, last_name, created_by)
       VALUES ($1, 999999, $2, $3, 'RLS', 'Check', $4)`,
      [clinic, docType, docNumber, createdBy],
    ];

    await check(c, 'patients sin contexto: count(*) → 0', null, `SELECT count(*) n FROM patients`, [], zero);
    await check(c, 'patients A: SELECT de B (por clinic_id) → 0', ctxA, `SELECT count(*) n FROM patients WHERE clinic_id = $1`, [B], zero);
    await check(c, 'patients A: SELECT del paciente de B (por id) → 0', ctxA, `SELECT count(*) n FROM patients WHERE id = $1`, [pB], zero);
    await check(c, 'patients A: SELECT del propio paciente de A → 1 (control)', ctxA,
      `SELECT count(*) n FROM patients WHERE id = $1`, [pA], (o) => o.ok && Number(o.rows[0].n) === 1);
    await check(c, 'patients A: INSERT con clinic_id = B → RLS 42501', ctxA, ...insert(B, B_ADMIN, 'pasaporte', 'RLSB1'), denied);
    await check(c, 'patients A: UPDATE del paciente de B → 0 filas', ctxA,
      `UPDATE patients SET first_name = 'Hack' WHERE id = $1`, [pB], noRows);
    await check(c, 'patients A: UPDATE is_active de B (archivar) → 0 filas', ctxA,
      `UPDATE patients SET is_active = false WHERE clinic_id = $1`, [B], noRows);
    await check(c, 'patients A: UPDATE SET clinic_id = B → 42501', ctxA,
      `UPDATE patients SET clinic_id = $1 WHERE id = $2`, [B, pA], denied);
    await check(c, 'patients A: UPDATE SET internal_number → 42501', ctxA,
      `UPDATE patients SET internal_number = 424242 WHERE id = $1`, [pA], denied);
    await check(c, 'patients A: UPDATE SET created_by → 42501', ctxA,
      `UPDATE patients SET created_by = $1 WHERE id = $2`, [A_RECEP, pA], denied);
    await check(c, 'patients A: UPDATE SET created_at → 42501', ctxA,
      `UPDATE patients SET created_at = now() - interval '1 year' WHERE id = $1`, [pA], denied);
    await check(c, 'patients A: UPDATE SET updated_at → 42501', ctxA,
      `UPDATE patients SET updated_at = now() - interval '1 year' WHERE id = $1`, [pA], denied);
    await check(c, 'patients A: UPDATE SET id → 42501', ctxA,
      `UPDATE patients SET id = gen_random_uuid() WHERE id = $1`, [pA], denied);
    await check(c, 'patients A: UPDATE editable del propio (first_name) → 1 fila (control)', ctxA,
      `UPDATE patients SET first_name = first_name WHERE id = $1`, [pA], (o) => o.ok && o.rowCount === 1);
    await check(c, 'patients A: DELETE del propio → 42501', ctxA, `DELETE FROM patients WHERE id = $1`, [pA], denied);
    await check(c, 'patients A: DELETE de B → 42501', ctxA, `DELETE FROM patients WHERE id = $1`, [pB], denied);
    await check(c, 'patients: TRUNCATE → 42501', null, `TRUNCATE patients`, [], denied);
    await check(c, 'patients A: INSERT con created_by de un usuario de B → 23503 (FK compuesta)', ctxA,
      ...insert(A, B_ADMIN, 'pasaporte', 'RLSFK1'), (o) => !o.ok && o.code === '23503');
    await check(c, 'patients A: INSERT con RUT mal formado (con puntos) → 23514', ctxA,
      ...insert(A, A_ADMIN, 'rut', '12.345.678-5'), (o) => !o.ok && o.code === '23514');
    await check(c, 'patients A: INSERT con RUT k minúscula → 23514', ctxA,
      ...insert(A, A_ADMIN, 'rut', '1234567-k'), (o) => !o.ok && o.code === '23514');
    await check(c, 'patients A: INSERT pasaporte con letras → OK (dentro del ROLLBACK)', ctxA,
      ...insert(A, A_ADMIN, 'pasaporte', 'RLSAB123'), (o) => o.ok && o.rowCount === 1);
    await check(c, 'patients: ALTER TABLE NO FORCE ROW LEVEL SECURITY → 42501 (no es dueño)', null,
      `ALTER TABLE patients NO FORCE ROW LEVEL SECURITY`, [], denied);
  }

  await c.end();
  for (const r of results) console.log(`${r.pass ? 'PASA ' : 'FALLA'} | ${r.name} | ${r.outcome}`);
  const passed = results.filter((r) => r.pass).length;
  console.log(`\n${passed}/${results.length} pasan`);
  if (passed !== results.length) process.exitCode = 1;
})().catch((e) => { console.error('error:', e.code ?? '', e.message.split('\n')[0]); process.exitCode = 1; });
