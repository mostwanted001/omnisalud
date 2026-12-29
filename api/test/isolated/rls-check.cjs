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
const A_MAIN = 'ba5a0000-0000-4000-8000-00000000000a';
const B_MAIN = 'ba5b0000-0000-4000-8000-00000000000b';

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
  // 42501 tiene tres motivos; donde importa cuál, se exige el mensaje de Postgres
  const noPermission = (o) => denied(o) && o.msg.startsWith('permission denied for table ');
  const rlsViolation = (o) => denied(o) && o.msg.startsWith('new row violates row-level security policy');
  const notOwner = (o) => denied(o) && o.msg.startsWith('must be owner of table ');
  const code = (c5) => (o) => !o.ok && o.code === c5;
  const oneRow = (o) => o.ok && o.rowCount === 1;
  const noRows = (o) => o.ok && o.rowCount === 0;
  const ctxA = { clinic: A, user: A_ADMIN };

  // Sin app.clinic_id
  for (const t of ['clinics', 'clinic_members', 'users']) {
    await check(c, `sin contexto: SELECT count(*) FROM ${t} → 0`, null, `SELECT count(*) n FROM ${t}`, [], zero);
  }

  // Con A fijada
  await check(c, 'A: clinics visibles = solo A', ctxA, `SELECT id FROM clinics`, [],
    (o) => o.ok && o.rowCount === 1 && o.rows[0].id === A);
  await check(c, 'A: clinic_members todas de A (6)', ctxA, `SELECT DISTINCT clinic_id, count(*) OVER () n FROM clinic_members`, [],
    (o) => o.ok && o.rowCount === 1 && o.rows[0].clinic_id === A && Number(o.rows[0].n) === 6);
  await check(c, 'A: clinics WHERE id = B → 0', ctxA, `SELECT count(*) n FROM clinics WHERE id = $1`, [B], zero);
  await check(c, 'A: clinic_members WHERE clinic_id = B → 0', ctxA, `SELECT count(*) n FROM clinic_members WHERE clinic_id = $1`, [B], zero);
  await check(c, 'A: users de B → 0', ctxA, `SELECT count(*) n FROM users WHERE id = ANY($1::uuid[])`, [[B_ADMIN, B_RECEP]], zero);
  await check(c, 'A: users visibles no incluyen emails de B', ctxA, `SELECT count(*) n FROM users WHERE email LIKE 'qa.b.%'`, [], zero);

  // INSERT con clinic_id de B
  await check(c, 'A: INSERT clinic_members (clinic_id = B) → RLS 42501', ctxA,
    `INSERT INTO clinic_members (clinic_id, user_id, role) VALUES ($1, $2, 'admin')`, [B, A_ADMIN], denied);
  // Desde 0007 la app no tiene INSERT en clinics: se rechaza por permiso, antes que por RLS
  await check(c, 'A: INSERT clinics (id ≠ A) → 42501 por falta de permiso', ctxA,
    `INSERT INTO clinics (id, name, slug) VALUES ($1, 'QA intrusa', 'qa-intrusa')`, [NEW_CLINIC], noPermission);
  // Con app.clinic_id = id nuevo, la fila SÍ cumple la política: solo el REVOKE la detiene
  await check(c, 'INSERT clinics con app.clinic_id = id nuevo (RLS lo dejaría pasar) → 42501 por falta de permiso',
    { clinic: NEW_CLINIC, user: A_ADMIN },
    `INSERT INTO clinics (id, name, slug, status) VALUES ($1, 'QA intrusa', 'qa-intrusa', 'active')`, [NEW_CLINIC], noPermission);

  // UPDATE sobre B o hacia B
  await check(c, 'A: UPDATE clinic_members de B → 0 filas', ctxA,
    `UPDATE clinic_members SET role = 'reception' WHERE clinic_id = $1`, [B], noRows);
  await check(c, 'A: UPDATE clinics B → 0 filas', ctxA,
    `UPDATE clinics SET name = 'QA hackeada' WHERE id = $1`, [B], noRows);
  await check(c, 'A: UPDATE clinic_members SET clinic_id = B (mover fila de A a B) → RLS 42501', ctxA,
    `UPDATE clinic_members SET clinic_id = $1 WHERE clinic_id = $2 AND user_id = $3`, [B, A, A_RECEP], denied);
  // Columnas de clinics sin GRANT UPDATE (0007): identidad y estado comercial del tenant
  await check(c, 'A: UPDATE clinics SET id = B → 42501 por falta de permiso', ctxA,
    `UPDATE clinics SET id = $1 WHERE id = $2`, [B, A], noPermission);
  for (const [col, value] of [
    ['slug', `'qa-otro-slug'`], ['status', `'active'`],
    ['trial_ends_at', `now() + interval '10 years'`], ['created_at', 'now()'],
  ]) {
    await check(c, `A: UPDATE clinics SET ${col} de la propia → 42501 por falta de permiso`, ctxA,
      `UPDATE clinics SET ${col} = ${value} WHERE id = $1`, [A], noPermission);
  }
  await check(c, 'A: UPDATE clinics SET name de la propia → 1 fila (control)', ctxA,
    `UPDATE clinics SET name = 'QA renombrada' WHERE id = $1`, [A], oneRow);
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

  // ---------------------------------------------------------------------------
  // branches (FORCE RLS, UPDATE por columnas, sin DELETE/TRUNCATE) y
  // member_branches (FORCE RLS, sin UPDATE/TRUNCATE, con DELETE)
  // Precondición: la Casa matriz y las asignaciones de las fixtures existen en A y en B,
  // vistas cada una con su propio contexto; si no, los casos sobre B serían vacíos.
  // ---------------------------------------------------------------------------
  async function seen(ctx, main, member) {
    await c.query('BEGIN');
    try {
      await c.query(`SELECT set_config('app.clinic_id', $1, true), set_config('app.user_id', $2, true)`, [ctx.clinic, ctx.user]);
      const b = await c.query('SELECT 1 FROM branches WHERE id = $1 AND is_main AND is_active', [main]);
      const m = await c.query('SELECT 1 FROM member_branches WHERE user_id = $1 AND branch_id = $2', [member, main]);
      return b.rowCount === 1 && m.rowCount === 1;
    } finally {
      await c.query('ROLLBACK');
    }
  }
  const okA = await seen(ctxA, A_MAIN, A_RECEP);
  const okB = await seen(ctxB, B_MAIN, B_RECEP);
  results.push({ pass: okA && okB, name: 'branches: precondición, hay sucursal principal y asignación en A y en B (vistas con su propio contexto)', outcome: `A=${okA ? 'sí' : 'no'} B=${okB ? 'sí' : 'no'}` });

  if (okA && okB) {
    for (const t of ['branches', 'member_branches']) {
      await check(c, `${t} sin contexto: count(*) → 0`, null, `SELECT count(*) n FROM ${t}`, [], zero);
      await check(c, `${t} A: SELECT de B (por clinic_id) → 0`, ctxA, `SELECT count(*) n FROM ${t} WHERE clinic_id = $1`, [B], zero);
      await check(c, `${t} A: solo se ven filas de A (control)`, ctxA, `SELECT DISTINCT clinic_id FROM ${t}`, [],
        (o) => oneRow(o) && o.rows[0].clinic_id === A);
      await check(c, `${t}: RLS activado y forzado en el catálogo`, null,
        `SELECT relrowsecurity AND relforcerowsecurity AS ok FROM pg_class WHERE oid = $1::regclass`, [`public.${t}`],
        (o) => oneRow(o) && o.rows[0].ok === true);
      await check(c, `${t}: ALTER TABLE NO FORCE ROW LEVEL SECURITY → 42501 (no es dueño)`, null,
        `ALTER TABLE ${t} NO FORCE ROW LEVEL SECURITY`, [], notOwner);
      await check(c, `${t}: ALTER TABLE DISABLE ROW LEVEL SECURITY → 42501 (no es dueño)`, null,
        `ALTER TABLE ${t} DISABLE ROW LEVEL SECURITY`, [], notOwner);
      await check(c, `${t}: TRUNCATE → 42501`, ctxA, `TRUNCATE ${t} CASCADE`, [], noPermission);
    }

    // branches
    await check(c, 'branches A: SELECT de la principal de B (por id) → 0', ctxA, `SELECT count(*) n FROM branches WHERE id = $1`, [B_MAIN], zero);
    await check(c, 'branches A: INSERT con clinic_id = B → RLS 42501', ctxA,
      `INSERT INTO branches (clinic_id, name) VALUES ($1, 'QA intrusa')`, [B], rlsViolation);
    await check(c, 'branches A: INSERT propio → 1 fila (control, dentro del ROLLBACK)', ctxA,
      `INSERT INTO branches (clinic_id, name) VALUES ($1, 'QA propia')`, [A], oneRow);
    await check(c, 'branches A: INSERT de una segunda principal → 23505', ctxA,
      `INSERT INTO branches (clinic_id, name, is_main) VALUES ($1, 'QA principal 2', true)`, [A], code('23505'));
    await check(c, 'branches A: UPDATE name de B → 0 filas', ctxA,
      `UPDATE branches SET name = 'QA hackeada' WHERE id = $1`, [B_MAIN], noRows);
    await check(c, 'branches A: UPDATE is_active de B (archivar) → 0 filas', ctxA,
      `UPDATE branches SET is_active = false WHERE clinic_id = $1`, [B], noRows);
    for (const [col, value] of [
      ['id', 'gen_random_uuid()'], ['clinic_id', `'${B}'`], ['is_main', 'false'],
      ['created_at', 'now()'], ['updated_at', 'now()'],
    ]) {
      await check(c, `branches A: UPDATE SET ${col} de la propia → 42501 por falta de permiso`, ctxA,
        `UPDATE branches SET ${col} = ${value} WHERE id = $1`, [A_MAIN], noPermission);
    }
    await check(c, 'branches A: UPDATE name de la propia → 1 fila (control)', ctxA,
      `UPDATE branches SET name = 'QA renombrada' WHERE id = $1`, [A_MAIN], oneRow);
    await check(c, 'branches A: archivar la principal → 23514', ctxA,
      `UPDATE branches SET is_active = false WHERE id = $1`, [A_MAIN], code('23514'));
    await check(c, 'branches A: DELETE de la propia → 42501', ctxA, `DELETE FROM branches WHERE id = $1`, [A_MAIN], noPermission);
    await check(c, 'branches A: DELETE de B → 42501', ctxA, `DELETE FROM branches WHERE id = $1`, [B_MAIN], noPermission);

    // member_branches
    const assign = `INSERT INTO member_branches (clinic_id, user_id, branch_id) VALUES ($1, $2, $3)`;
    await check(c, 'member_branches A: INSERT con clinic_id = B → RLS 42501', ctxA, assign, [B, B_ADMIN, B_MAIN], rlsViolation);
    await check(c, 'member_branches A: sucursal de B a un miembro de A → 23503 (FK compuesta)', ctxA, assign, [A, A_RECEP, B_MAIN], code('23503'));
    await check(c, 'member_branches A: miembro de B en una sucursal de A → 23503 (FK compuesta)', ctxA, assign, [A, B_RECEP, A_MAIN], code('23503'));
    await check(c, 'member_branches A: UPDATE de la propia → 42501', ctxA,
      `UPDATE member_branches SET user_id = $1 WHERE user_id = $2`, [A_ADMIN, A_RECEP], noPermission);
    await check(c, 'member_branches A: DELETE de la propia → 1 fila (permitido, dentro del ROLLBACK)', ctxA,
      `DELETE FROM member_branches WHERE user_id = $1 AND branch_id = $2`, [A_RECEP, A_MAIN], oneRow);
    await check(c, 'member_branches A: DELETE de B → 0 filas', ctxA,
      `DELETE FROM member_branches WHERE clinic_id = $1`, [B], noRows);
    await check(c, 'member_branches sin contexto: DELETE de todo → 0 filas', null, `DELETE FROM member_branches`, [], noRows);
  }

  // ---------------------------------------------------------------------------
  // service_categories, services, price_lists y price_list_items (OMNI-53): FORCE RLS,
  // UPDATE por columnas, sin DELETE/TRUNCATE salvo DELETE en price_list_items.
  // Precondición: los datos que deja pricing.e2e-spec.ts (seedPricingSample) en A y en B,
  // vistos cada uno con su propio contexto; si no, los casos sobre B serían vacíos.
  // ---------------------------------------------------------------------------
  const A_DENTIST = 'a0a00000-0000-4000-8000-000000000005';
  const B_DENTIST = 'b0b00000-0000-4000-8000-000000000003';
  async function pricingIds(ctx) {
    await c.query('BEGIN');
    try {
      await c.query(`SELECT set_config('app.clinic_id', $1, true), set_config('app.user_id', $2, true)`, [ctx.clinic, ctx.user]);
      const id = async (sql) => (await c.query(sql)).rows[0]?.id;
      return {
        service_categories: await id(`SELECT id FROM service_categories ORDER BY sort_order LIMIT 1`),
        clinical: await id(`SELECT id FROM services WHERE name = 'QA RLS clínica' AND kind = 'clinical'`),
        lab: await id(`SELECT id FROM services WHERE name = 'QA RLS laboratorio' AND kind = 'laboratory'`),
        clinicList: await id(`SELECT id FROM price_lists WHERE is_default AND professional_id IS NULL`),
        price_lists: await id(`SELECT id FROM price_lists WHERE name = 'QA RLS arancel' AND professional_id IS NOT NULL`),
        price_list_items: await id(`SELECT id FROM price_list_items WHERE pricing_mode = 'vr'`),
        labItem: await id(`SELECT id FROM price_list_items WHERE pricing_mode = 'fixed'`),
      };
    } finally {
      await c.query('ROLLBACK');
    }
  }
  const a = await pricingIds(ctxA);
  const b = await pricingIds(ctxB);
  const complete = (x) => Object.values(x).every(Boolean);
  results.push({ pass: complete(a) && complete(b), name: 'aranceles: precondición, hay categoría, prestaciones, aranceles e ítems en A y en B (vistos con su propio contexto)', outcome: `A=${complete(a) ? 'sí' : 'no'} B=${complete(b) ? 'sí' : 'no'}` });

  if (complete(a) && complete(b)) {
    a.services = a.clinical;
    b.services = b.clinical;
    // INSERT por tabla; cada caso cambia solo lo que quiere romper
    const insertCategory = (clinic, name = 'QA RLS nueva') => [
      `INSERT INTO service_categories (clinic_id, name) VALUES ($1, $2)`, [clinic, name]];
    const insertService = (clinic, category, createdBy) => [
      `INSERT INTO services (clinic_id, category_id, name, kind, created_by) VALUES ($1, $2, 'QA RLS nueva', 'clinical', $3)`,
      [clinic, category, createdBy]];
    const insertList = (clinic, professional, isDefault = false) => [
      `INSERT INTO price_lists (clinic_id, name, professional_id, is_default) VALUES ($1, 'QA RLS nuevo', $2, $3)`,
      [clinic, professional, isDefault]];
    const insertItem = (clinic, list, service, mode = 'fixed') => [
      `INSERT INTO price_list_items (clinic_id, price_list_id, service_id, pricing_mode, price_clp, vr_units)
       VALUES ($1, $2, $3, $4::pricing_mode, $5, $6)`,
      [clinic, list, service, mode, mode === 'fixed' ? 1 : null, mode === 'vr' ? 1 : null]];

    // Por tabla: INSERT en B con datos coherentes de B, INSERT propio válido, columna
    // editable y columnas sin GRANT UPDATE con un valor del tipo correcto
    const uuid = 'gen_random_uuid()';
    const common = [['id', uuid], ['clinic_id', `'${B}'`], ['created_at', 'now()'], ['updated_at', 'now()']];
    const tables = [
      {
        t: 'service_categories', intoB: insertCategory(B), own: insertCategory(A),
        edit: `name = 'QA RLS editada'`, locked: common,
      },
      {
        t: 'services', intoB: insertService(B, b.service_categories, B_ADMIN),
        own: insertService(A, a.service_categories, A_ADMIN),
        edit: `name = 'QA RLS editada'`,
        locked: [...common, ['kind', `'laboratory'`], ['created_by', `'${A_RECEP}'`]],
      },
      {
        t: 'price_lists', intoB: insertList(B, B_DENTIST), own: insertList(A, A_DENTIST),
        edit: `name = 'QA RLS editado'`, locked: [...common, ['professional_id', 'NULL']],
      },
      {
        t: 'price_list_items', intoB: insertItem(B, b.clinicList, b.clinical), own: insertItem(A, a.clinicList, a.clinical),
        edit: 'vr_units = 2',
        locked: [...common, ['price_list_id', `'${a.clinicList}'`], ['service_id', `'${a.lab}'`]],
      },
    ];
    for (const { t, intoB, own, edit, locked } of tables) {
      await check(c, `${t} sin contexto: count(*) → 0`, null, `SELECT count(*) n FROM ${t}`, [], zero);
      await check(c, `${t} A: SELECT de B (por clinic_id) → 0`, ctxA, `SELECT count(*) n FROM ${t} WHERE clinic_id = $1`, [B], zero);
      await check(c, `${t} A: SELECT de B (por id) → 0`, ctxA, `SELECT count(*) n FROM ${t} WHERE id = $1`, [b[t]], zero);
      await check(c, `${t} A: solo se ven filas de A (control)`, ctxA, `SELECT DISTINCT clinic_id FROM ${t}`, [],
        (o) => oneRow(o) && o.rows[0].clinic_id === A);
      await check(c, `${t} B: no ve la fila de A`, ctxB, `SELECT count(*) n FROM ${t} WHERE id = $1`, [a[t]], zero);

      await check(c, `${t} A: INSERT con clinic_id = B → RLS 42501`, ctxA, ...intoB, rlsViolation);
      await check(c, `${t} sin contexto: INSERT en A → RLS 42501`, null, ...own, rlsViolation);
      await check(c, `${t} A: INSERT propio → 1 fila (control, dentro del ROLLBACK)`, ctxA, ...own, oneRow);

      await check(c, `${t} A: UPDATE de B (por id) → 0 filas`, ctxA, `UPDATE ${t} SET ${edit} WHERE id = $1`, [b[t]], noRows);
      await check(c, `${t} A: UPDATE de B (por clinic_id) → 0 filas`, ctxA, `UPDATE ${t} SET ${edit} WHERE clinic_id = $1`, [B], noRows);
      await check(c, `${t} A: UPDATE de la propia → 1 fila (control)`, ctxA, `UPDATE ${t} SET ${edit} WHERE id = $1`, [a[t]], oneRow);
      for (const [col, value] of locked) {
        await check(c, `${t} A: UPDATE SET ${col} de la propia → 42501 por falta de permiso`, ctxA,
          `UPDATE ${t} SET ${col} = ${value} WHERE id = $1`, [a[t]], noPermission);
      }

      const canDelete = t === 'price_list_items';
      await check(c, `${t} A: DELETE de la propia → ${canDelete ? '1 fila (permitido, dentro del ROLLBACK)' : '42501'}`, ctxA,
        `DELETE FROM ${t} WHERE id = $1`, [a[t]], canDelete ? oneRow : noPermission);
      await check(c, `${t} A: DELETE de B → ${canDelete ? '0 filas' : '42501'}`, ctxA,
        `DELETE FROM ${t} WHERE clinic_id = $1`, [B], canDelete ? noRows : noPermission);
      await check(c, `${t} sin contexto: DELETE de todo → ${canDelete ? '0 filas' : '42501'}`, null,
        `DELETE FROM ${t}`, [], canDelete ? noRows : noPermission);
      await check(c, `${t}: TRUNCATE → 42501`, ctxA, `TRUNCATE ${t} CASCADE`, [], noPermission);

      await check(c, `${t}: RLS activado y forzado en el catálogo`, null,
        `SELECT relrowsecurity AND relforcerowsecurity AS ok FROM pg_class WHERE oid = $1::regclass`, [`public.${t}`],
        (o) => oneRow(o) && o.rows[0].ok === true);
      await check(c, `${t}: ALTER TABLE NO FORCE ROW LEVEL SECURITY → 42501 (no es dueño)`, null,
        `ALTER TABLE ${t} NO FORCE ROW LEVEL SECURITY`, [], notOwner);
      await check(c, `${t}: ALTER TABLE DISABLE ROW LEVEL SECURITY → 42501 (no es dueño)`, null,
        `ALTER TABLE ${t} DISABLE ROW LEVEL SECURITY`, [], notOwner);
    }

    // FKs compuestas: una fila de A no puede apuntar a nada de B
    await check(c, 'services A: categoría de B → 23503', ctxA, ...insertService(A, b.service_categories, A_ADMIN), code('23503'));
    await check(c, 'services A: autor de B → 23503', ctxA, ...insertService(A, a.service_categories, B_ADMIN), code('23503'));
    await check(c, 'services A: UPDATE a una categoría de B → 23503', ctxA,
      `UPDATE services SET category_id = $1 WHERE id = $2`, [b.service_categories, a.clinical], code('23503'));
    await check(c, 'price_lists A: profesional de B → 23503', ctxA, ...insertList(A, B_DENTIST), code('23503'));
    await check(c, 'price_list_items A: arancel de B → 23503', ctxA, ...insertItem(A, b.clinicList, a.clinical), code('23503'));
    await check(c, 'price_list_items A: prestación de B → 23503', ctxA, ...insertItem(A, a.clinicList, b.clinical), code('23503'));

    // Laboratorio por V.R. (trigger price_list_items_laboratory)
    await check(c, 'price_list_items A: INSERT de laboratorio por V.R. → 23514', ctxA,
      ...insertItem(A, a.clinicList, a.lab, 'vr'), (o) => code('23514')(o) && o.msg.includes('laboratorio'));
    await check(c, 'price_list_items A: UPDATE de laboratorio a V.R. → 23514', ctxA,
      `UPDATE price_list_items SET pricing_mode = 'vr', price_clp = NULL, vr_units = 1 WHERE id = $1`, [a.labItem],
      (o) => code('23514')(o) && o.msg.includes('laboratorio'));

    // Un solo por defecto por ámbito
    await check(c, 'price_lists A: segundo por defecto de la clínica → 23505', ctxA, ...insertList(A, null, true), code('23505'));
    await check(c, 'price_lists A: segundo por defecto del mismo profesional → 23505', ctxA,
      `INSERT INTO price_lists (clinic_id, name, professional_id, is_default)
       VALUES ($1, 'QA RLS 1', $2, true), ($1, 'QA RLS 2', $2, true)`, [A, A_DENTIST], code('23505'));

    // La app no siembra clínicas
    for (const [who, clinic] of [['propia', A], ['de B', B]]) {
      await check(c, `create_clinic_pricing_defaults sobre la clínica ${who} → 42501`, ctxA,
        `SELECT create_clinic_pricing_defaults($1)`, [clinic],
        (o) => denied(o) && o.msg.startsWith('permission denied for function '));
    }
  }

  // ---------------------------------------------------------------------------
  // chairs, professional_schedules, schedule_blocks y schedule_block_deletions (OMNI-57):
  // FORCE RLS; UPDATE por columnas en las dos primeras y ninguno en las otras; DELETE solo en
  // schedule_blocks; el registro de quitados solo admite INSERT.
  // Precondición: los datos que deja scheduling.e2e-spec.ts (seedSchedulingSample).
  // ---------------------------------------------------------------------------
  async function schedulingIds(ctx, main) {
    await c.query('BEGIN');
    try {
      await c.query(`SELECT set_config('app.clinic_id', $1, true), set_config('app.user_id', $2, true)`, [ctx.clinic, ctx.user]);
      const id = async (table) => (await c.query(`SELECT id FROM ${table} WHERE branch_id = $1 LIMIT 1`, [main])).rows[0]?.id;
      return {
        chairs: await id('chairs'),
        professional_schedules: await id('professional_schedules'),
        schedule_blocks: await id('schedule_blocks'),
      };
    } finally {
      await c.query('ROLLBACK');
    }
  }
  const sa = await schedulingIds(ctxA, A_MAIN);
  const sb = await schedulingIds(ctxB, B_MAIN);
  results.push({ pass: complete(sa) && complete(sb), name: 'agenda: precondición, hay sillón, horario y bloqueo en A y en B (vistos con su propio contexto)', outcome: `A=${complete(sa) ? 'sí' : 'no'} B=${complete(sb) ? 'sí' : 'no'}` });

  if (complete(sa) && complete(sb)) {
    const insertChair = (clinic, branch, name = 'QA RLS sillón') => [
      `INSERT INTO chairs (clinic_id, branch_id, name) VALUES ($1, $2, $3)`, [clinic, branch, name]];
    const insertSchedule = (clinic, branch, professional, start = '15:00', end = '18:00') => [
      `INSERT INTO professional_schedules (clinic_id, branch_id, professional_id, weekday, start_time, end_time)
       VALUES ($1, $2, $3, 1, $4, $5)`, [clinic, branch, professional, start, end]];
    const insertBlock = (clinic, branch, createdBy, professional = null, chair = null) => [
      `INSERT INTO schedule_blocks (clinic_id, branch_id, starts_at, ends_at, reason, created_by, professional_id, chair_id)
       VALUES ($1, $2, '2026-10-12T03:00Z', '2026-10-13T03:00Z', 'QA RLS', $3, $4, $5)`,
      [clinic, branch, createdBy, professional, chair]];

    const uuid = 'gen_random_uuid()';
    const common = [['id', uuid], ['clinic_id', `'${B}'`], ['branch_id', `'${A_MAIN}'`], ['created_at', 'now()']];
    const tables = [
      {
        t: 'chairs', intoB: insertChair(B, B_MAIN), own: insertChair(A, A_MAIN),
        edit: `name = 'QA RLS editado'`, locked: [...common, ['updated_at', 'now()']], canDelete: false,
      },
      {
        t: 'professional_schedules', intoB: insertSchedule(B, B_MAIN, B_DENTIST), own: insertSchedule(A, A_MAIN, A_DENTIST),
        edit: `end_time = '12:00'`,
        locked: [...common, ['updated_at', 'now()'], ['professional_id', `'${A_ADMIN}'`]], canDelete: false,
      },
      {
        t: 'schedule_blocks', intoB: insertBlock(B, B_MAIN, B_ADMIN), own: insertBlock(A, A_MAIN, A_ADMIN),
        edit: null, canDelete: true,
        locked: [
          ...common, ['starts_at', 'starts_at'], ['ends_at', 'ends_at'], ['reason', `'x'`],
          ['professional_id', 'NULL'], ['chair_id', 'NULL'], ['created_by', `'${A_RECEP}'`],
        ],
      },
    ];
    for (const { t, intoB, own, edit, locked, canDelete } of tables) {
      await check(c, `${t} sin contexto: count(*) → 0`, null, `SELECT count(*) n FROM ${t}`, [], zero);
      await check(c, `${t} A: SELECT de B (por clinic_id) → 0`, ctxA, `SELECT count(*) n FROM ${t} WHERE clinic_id = $1`, [B], zero);
      await check(c, `${t} A: SELECT de B (por id) → 0`, ctxA, `SELECT count(*) n FROM ${t} WHERE id = $1`, [sb[t]], zero);
      await check(c, `${t} A: solo se ven filas de A (control)`, ctxA, `SELECT DISTINCT clinic_id FROM ${t}`, [],
        (o) => oneRow(o) && o.rows[0].clinic_id === A);
      await check(c, `${t} B: no ve la fila de A`, ctxB, `SELECT count(*) n FROM ${t} WHERE id = $1`, [sa[t]], zero);

      await check(c, `${t} A: INSERT con clinic_id = B → RLS 42501`, ctxA, ...intoB, rlsViolation);
      await check(c, `${t} sin contexto: INSERT en A → RLS 42501`, null, ...own, rlsViolation);
      await check(c, `${t} A: INSERT propio → 1 fila (control, dentro del ROLLBACK)`, ctxA, ...own, oneRow);

      if (edit) {
        await check(c, `${t} A: UPDATE de B (por id) → 0 filas`, ctxA, `UPDATE ${t} SET ${edit} WHERE id = $1`, [sb[t]], noRows);
        await check(c, `${t} A: UPDATE de B (por clinic_id) → 0 filas`, ctxA, `UPDATE ${t} SET ${edit} WHERE clinic_id = $1`, [B], noRows);
        await check(c, `${t} A: UPDATE de la propia → 1 fila (control)`, ctxA, `UPDATE ${t} SET ${edit} WHERE id = $1`, [sa[t]], oneRow);
      }
      for (const [col, value] of locked) {
        await check(c, `${t} A: UPDATE SET ${col} de la propia → 42501 por falta de permiso`, ctxA,
          `UPDATE ${t} SET ${col} = ${value} WHERE id = $1`, [sa[t]], noPermission);
      }

      await check(c, `${t} A: DELETE de la propia → ${canDelete ? '1 fila (permitido, dentro del ROLLBACK)' : '42501'}`, ctxA,
        `DELETE FROM ${t} WHERE id = $1`, [sa[t]], canDelete ? oneRow : noPermission);
      await check(c, `${t} A: DELETE de B → ${canDelete ? '0 filas' : '42501'}`, ctxA,
        `DELETE FROM ${t} WHERE clinic_id = $1`, [B], canDelete ? noRows : noPermission);
      await check(c, `${t} sin contexto: DELETE de todo → ${canDelete ? '0 filas' : '42501'}`, null,
        `DELETE FROM ${t}`, [], canDelete ? noRows : noPermission);
    }

    for (const t of ['chairs', 'professional_schedules', 'schedule_blocks', 'schedule_block_deletions']) {
      await check(c, `${t}: TRUNCATE → 42501`, ctxA, `TRUNCATE ${t} CASCADE`, [], noPermission);
      await check(c, `${t}: RLS activado y forzado en el catálogo`, null,
        `SELECT relrowsecurity AND relforcerowsecurity AS ok FROM pg_class WHERE oid = $1::regclass`, [`public.${t}`],
        (o) => oneRow(o) && o.rows[0].ok === true);
      await check(c, `${t}: ALTER TABLE NO FORCE ROW LEVEL SECURITY → 42501 (no es dueño)`, null,
        `ALTER TABLE ${t} NO FORCE ROW LEVEL SECURITY`, [], notOwner);
      await check(c, `${t}: ALTER TABLE DISABLE ROW LEVEL SECURITY → 42501 (no es dueño)`, null,
        `ALTER TABLE ${t} DISABLE ROW LEVEL SECURITY`, [], notOwner);
    }

    // FKs compuestas: una fila de A no puede apuntar a nada de B, ni un bloqueo a un sillón
    // de otra sucursal de la misma clínica
    await check(c, 'chairs A: sucursal de B → 23503', ctxA, ...insertChair(A, B_MAIN), code('23503'));
    await check(c, 'professional_schedules A: sucursal de B → 23503', ctxA, ...insertSchedule(A, B_MAIN, A_DENTIST), code('23503'));
    await check(c, 'professional_schedules A: profesional de B → 23503', ctxA, ...insertSchedule(A, A_MAIN, B_DENTIST), code('23503'));
    await check(c, 'schedule_blocks A: sucursal de B → 23503', ctxA, ...insertBlock(A, B_MAIN, A_ADMIN), code('23503'));
    await check(c, 'schedule_blocks A: profesional de B → 23503', ctxA, ...insertBlock(A, A_MAIN, A_ADMIN, B_DENTIST), code('23503'));
    await check(c, 'schedule_blocks A: sillón de B → 23503', ctxA, ...insertBlock(A, A_MAIN, A_ADMIN, null, sb.chairs), code('23503'));
    await check(c, 'schedule_blocks A: autor de B → 23503', ctxA, ...insertBlock(A, A_MAIN, B_ADMIN), code('23503'));
    await check(c, 'schedule_blocks A: sillón de otra sucursal de A → 23503', ctxA,
      `WITH b AS (INSERT INTO branches (clinic_id, name) VALUES ('${A}', 'QA RLS otra') RETURNING id)
       INSERT INTO schedule_blocks (clinic_id, branch_id, starts_at, ends_at, reason, created_by, chair_id)
       SELECT '${A}', b.id, now(), now() + interval '1 hour', 'QA RLS', '${A_ADMIN}', '${sa.chairs}' FROM b`, [], code('23503'));
    await check(c, 'schedule_blocks A: sillón propio → 1 fila (control)', ctxA, ...insertBlock(A, A_MAIN, A_ADMIN, null, sa.chairs), oneRow);
    await check(c, 'schedule_blocks A: profesional y sillón a la vez → 23514', ctxA,
      ...insertBlock(A, A_MAIN, A_ADMIN, A_DENTIST, sa.chairs), code('23514'));

    // Tramos que se cruzan (la muestra tiene lunes de 09:00 a 13:00)
    await check(c, 'professional_schedules A: tramo que se cruza → 23P01', ctxA,
      ...insertSchedule(A, A_MAIN, A_DENTIST, '12:30', '15:00'), code('23P01'));
    await check(c, 'professional_schedules A: tramo contiguo → 1 fila', ctxA,
      ...insertSchedule(A, A_MAIN, A_DENTIST, '13:00', '15:00'), oneRow);

    // Siembra del sillón al crear una sucursal, con el rol de la app
    await check(c, 'chairs A: crear una sucursal siembra "Sillón 1"', ctxA,
      `INSERT INTO branches (clinic_id, name) VALUES ('${A}', 'QA RLS siembra');
       SELECT c.name FROM chairs c JOIN branches b ON b.id = c.branch_id WHERE b.name = 'QA RLS siembra'`, [],
      (o) => oneRow(o) && o.rows[0].name === 'Sillón 1');

    // Registro de bloqueos quitados
    const log = `INSERT INTO schedule_block_deletions
      (clinic_id, block_id, branch_id, starts_at, ends_at, block_created_by, deleted_by)
      VALUES ($1, gen_random_uuid(), $2, now(), now(), $3, $4)`;
    await check(c, 'schedule_block_deletions A: SELECT → 42501', ctxA, `SELECT count(*) n FROM schedule_block_deletions`, [], noPermission);
    await check(c, 'schedule_block_deletions A: UPDATE → 42501', ctxA, `UPDATE schedule_block_deletions SET deleted_at = now()`, [], noPermission);
    await check(c, 'schedule_block_deletions A: DELETE → 42501', ctxA, `DELETE FROM schedule_block_deletions`, [], noPermission);
    await check(c, 'schedule_block_deletions A: INSERT en B → RLS 42501', ctxA, log, [B, B_MAIN, B_ADMIN, A_ADMIN], rlsViolation);
    await check(c, 'schedule_block_deletions A: INSERT a nombre de otro → RLS 42501', ctxA, log, [A, A_MAIN, A_ADMIN, A_RECEP], rlsViolation);
    await check(c, 'schedule_blocks A: DELETE sin app.user_id → falla (no se puede registrar el autor)', ctxA,
      `SELECT set_config('app.user_id', '', true); DELETE FROM schedule_blocks WHERE id = '${sa.schedule_blocks}'`, [], (o) => !o.ok);
  }

  // ---------------------------------------------------------------------------
  // appointments y appointment_status_history (OMNI-32): FORCE RLS; UPDATE por columnas y sin
  // DELETE en las citas; el historial solo admite INSERT.
  // Precondición: la cita que deja seedAppointmentSample (2-nov-2026, 13:00 a 13:30 UTC).
  // ---------------------------------------------------------------------------
  async function appointmentOf(ctx) {
    await c.query('BEGIN');
    try {
      await c.query(`SELECT set_config('app.clinic_id', $1, true), set_config('app.user_id', $2, true)`, [ctx.clinic, ctx.user]);
      return (await c.query(`SELECT id, patient_id, chair_id FROM appointments WHERE starts_at = '2026-11-02T13:00Z'`)).rows[0];
    } finally {
      await c.query('ROLLBACK');
    }
  }
  const qa = await appointmentOf(ctxA);
  const qb = await appointmentOf(ctxB);
  results.push({ pass: Boolean(qa && qb), name: 'citas: precondición, hay una cita en A y en B (vistas con su propio contexto)', outcome: `A=${qa ? 'sí' : 'no'} B=${qb ? 'sí' : 'no'}` });

  if (qa && qb) {
    const t = 'appointments';
    const COLS = `INSERT INTO appointments (clinic_id, branch_id, patient_id, professional_id, chair_id, created_by, starts_at, ends_at, status, cancellation_reason, channel)`;
    const insert = (over = {}) => {
      const v = {
        clinic: A, branch: A_MAIN, patient: qa.patient_id, professional: A_DENTIST, chair: qa.chair_id, author: A_ADMIN,
        start: '2026-11-02T15:00Z', end: '2026-11-02T15:30Z', status: 'scheduled', reason: null, ...over,
      };
      return [`${COLS} VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 'phone')`, Object.values(v)];
    };
    const intoB = insert({ clinic: B, branch: B_MAIN, patient: qb.patient_id, professional: B_DENTIST, chair: qb.chair_id, author: B_ADMIN });

    await check(c, `${t} sin contexto: count(*) → 0`, null, `SELECT count(*) n FROM ${t}`, [], zero);
    await check(c, `${t} A: SELECT de B (por clinic_id) → 0`, ctxA, `SELECT count(*) n FROM ${t} WHERE clinic_id = $1`, [B], zero);
    await check(c, `${t} A: SELECT de B (por id) → 0`, ctxA, `SELECT count(*) n FROM ${t} WHERE id = $1`, [qb.id], zero);
    await check(c, `${t} B: no ve la fila de A`, ctxB, `SELECT count(*) n FROM ${t} WHERE id = $1`, [qa.id], zero);
    await check(c, `${t} A: INSERT con clinic_id = B → RLS 42501`, ctxA, ...intoB, rlsViolation);
    await check(c, `${t} sin contexto: INSERT en A → RLS 42501`, null, ...insert(), rlsViolation);
    await check(c, `${t} A: INSERT propio → 1 fila (control, dentro del ROLLBACK)`, ctxA, ...insert(), oneRow);
    await check(c, `${t} A: UPDATE de B (por id) → 0 filas`, ctxA, `UPDATE ${t} SET notes = 'x' WHERE id = $1`, [qb.id], noRows);
    await check(c, `${t} A: UPDATE de B (por clinic_id) → 0 filas`, ctxA, `UPDATE ${t} SET notes = 'x' WHERE clinic_id = $1`, [B], noRows);
    await check(c, `${t} A: UPDATE de las columnas editables de la propia → 1 fila (control)`, ctxA,
      `UPDATE ${t} SET professional_id = professional_id, chair_id = chair_id, starts_at = starts_at, ends_at = ends_at,
         status = 'cancelled', cancellation_reason = 'clinic', channel = 'email', notes = 'x' WHERE id = $1`, [qa.id], oneRow);
    for (const col of ['id', 'clinic_id', 'branch_id', 'patient_id', 'created_by', 'created_at', 'updated_at']) {
      await check(c, `${t} A: UPDATE SET ${col} de la propia → 42501 por falta de permiso`, ctxA,
        `UPDATE ${t} SET ${col} = ${col} WHERE id = $1`, [qa.id], noPermission);
    }
    await check(c, `${t} A: DELETE de la propia → 42501`, ctxA, `DELETE FROM ${t} WHERE id = $1`, [qa.id], noPermission);

    for (const table of ['appointments', 'appointment_status_history']) {
      await check(c, `${table}: TRUNCATE → 42501`, ctxA, `TRUNCATE ${table} CASCADE`, [], noPermission);
      await check(c, `${table}: RLS activado y forzado en el catálogo`, null,
        `SELECT relrowsecurity AND relforcerowsecurity AS ok FROM pg_class WHERE oid = $1::regclass`, [`public.${table}`],
        (o) => oneRow(o) && o.rows[0].ok === true);
      await check(c, `${table}: ALTER TABLE DISABLE ROW LEVEL SECURITY → 42501 (no es dueño)`, null,
        `ALTER TABLE ${table} DISABLE ROW LEVEL SECURITY`, [], notOwner);
    }

    // FKs compuestas: una cita de A no puede apuntar a nada de B, ni a un sillón de otra sucursal
    const foreign = {
      branch: B_MAIN, patient: qb.patient_id, professional: B_DENTIST, chair: qb.chair_id, author: B_ADMIN,
    };
    for (const [key, value] of Object.entries(foreign)) {
      await check(c, `${t} A: ${key} de B → 23503`, ctxA, ...insert({ [key]: value }), code('23503'));
    }
    await check(c, `${t} A: sillón de otra sucursal de A → 23503`, ctxA,
      `WITH b AS (INSERT INTO branches (clinic_id, name) VALUES ('${A}', 'QA RLS otra') RETURNING id)
       ${COLS} SELECT '${A}', b.id, '${qa.patient_id}', '${A_DENTIST}', '${qa.chair_id}', '${A_ADMIN}',
         now(), now() + interval '1 hour', 'scheduled', NULL, 'phone' FROM b`, [], code('23503'));

    // Traslape: la muestra ocupa a A_DENTIST y su sillón de 13:00 a 13:30
    const overlap = { start: '2026-11-02T13:15Z', end: '2026-11-02T13:45Z' };
    await check(c, `${t} A: traslape → 23P01`, ctxA, ...insert(overlap), code('23P01'));
    await check(c, `${t} A: traslape solo del sillón → 23P01`, ctxA, ...insert({ ...overlap, professional: A_ADMIN }), code('23P01'));
    await check(c, `${t} A: traslape de una cancelada → 1 fila`, ctxA,
      ...insert({ ...overlap, status: 'cancelled', reason: 'patient' }), oneRow);
    await check(c, `${t} A: contigua → 1 fila`, ctxA, ...insert({ start: '2026-11-02T13:30Z', end: '2026-11-02T14:00Z' }), oneRow);
    await check(c, `${t} A: cancelada sin motivo → 23514`, ctxA, ...insert({ status: 'cancelled' }), code('23514'));
    await check(c, `${t} A: motivo sin cancelar → 23514`, ctxA, ...insert({ reason: 'patient' }), code('23514'));

    // Historial
    const h = 'appointment_status_history';
    const log = `INSERT INTO ${h} (clinic_id, appointment_id, to_status, channel, changed_by) VALUES ($1, $2, 'confirmed', 'phone', $3)`;
    await check(c, `${h} A: SELECT → 42501`, ctxA, `SELECT count(*) n FROM ${h}`, [], noPermission);
    await check(c, `${h} A: UPDATE → 42501`, ctxA, `UPDATE ${h} SET changed_at = now()`, [], noPermission);
    await check(c, `${h} A: DELETE → 42501`, ctxA, `DELETE FROM ${h}`, [], noPermission);
    await check(c, `${h} A: INSERT en B → RLS 42501`, ctxA, log, [B, qb.id, A_ADMIN], rlsViolation);
    await check(c, `${h} A: INSERT a nombre de otro → RLS 42501`, ctxA, log, [A, qa.id, A_RECEP], rlsViolation);
    await check(c, `${h} A: INSERT sobre una cita de B → 23503`, ctxA, log, [A, qb.id, A_ADMIN], code('23503'));
    await check(c, `${t} A: cambiar el estado sin app.user_id → falla (no se puede registrar el autor)`, ctxA,
      `SELECT set_config('app.user_id', '', true); UPDATE ${t} SET status = 'confirmed' WHERE id = '${qa.id}'`, [], (o) => !o.ok);
  }

  await c.end();
  for (const r of results) console.log(`${r.pass ? 'PASA ' : 'FALLA'} | ${r.name} | ${r.outcome}`);
  const passed = results.filter((r) => r.pass).length;
  console.log(`\n${passed}/${results.length} pasan`);
  if (passed !== results.length) process.exitCode = 1;
})().catch((e) => { console.error('error:', e.code ?? '', e.message.split('\n')[0]); process.exitCode = 1; });
