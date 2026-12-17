/**
 * Fixtures de la suite e2e aislada (base omnisalud_test).
 *
 * - Se crean y limpian con la conexión del DUEÑO, directa a Postgres. Nunca a
 *   través de omnisalud_app: las pruebas en sí van siempre por la API (supertest).
 * - Idempotentes: seedFixtures() hace upsert por UUID fijo y deja todo en su
 *   estado inicial (clínicas active sin trial, membresías activas, roles originales,
 *   Casa matriz en A y en B con todos sus miembros asignados solo a ella).
 * - cleanupFixtures() borra SOLO filas de las fixtures, filtrando por UUID fijo, y
 *   falla si queda alguna.
 * - Antes de tocar nada verifican: api/.env.test válido, APP_ENV=test, y que la
 *   conexión real esté en omnisalud_test como omnisalud_owner.
 *
 * Datos inventados: clínicas, nombres, emails (.test, dominio reservado) y claves.
 */
import { Client } from 'pg';
import * as argon2 from 'argon2';
import { loadTestEnv, TEST_DB_NAME } from './test-env';

export type FixtureRole = 'admin' | 'dentist' | 'assistant' | 'reception';

export const CLINIC_A = {
  id: 'c11a0000-0000-4000-8000-00000000000a', name: 'QA Clínica A', slug: 'qa-clinica-a',
} as const;
export const CLINIC_B = {
  id: 'c11b0000-0000-4000-8000-00000000000b', name: 'QA Clínica B', slug: 'qa-clinica-b',
} as const;

/** Sucursal principal de cada clínica. Todos sus miembros parten asignados solo a ella. */
export const MAIN_A = {
  id: 'ba5a0000-0000-4000-8000-00000000000a', clinicId: CLINIC_A.id, name: 'Casa matriz',
} as const;
export const MAIN_B = {
  id: 'ba5b0000-0000-4000-8000-00000000000b', clinicId: CLINIC_B.id, name: 'Casa matriz',
} as const;

export type FixtureClinicStatus = 'trial' | 'active' | 'past_due' | 'suspended' | 'cancelled';

export interface FixtureUser {
  id: string;
  email: string;
  password: string;
  fullName: string;
  clinicId: string;
  /** Rol inicial de la membresía (seed y restore lo dejan así) */
  role: FixtureRole;
}

export const USERS = {
  /** Admin de A */
  aAdmin: {
    id: 'a0a00000-0000-4000-8000-000000000001',
    email: 'qa.a.admin@omnisalud.test',
    password: 'Fixture-A-Admin-2026!',
    fullName: 'QA Admin A',
    clinicId: CLINIC_A.id,
    role: 'admin',
  },
  /** Recepción de A */
  aReception: {
    id: 'a0a00000-0000-4000-8000-000000000002',
    email: 'qa.a.reception@omnisalud.test',
    password: 'Fixture-A-Recep-2026!',
    fullName: 'QA Recepción A',
    clinicId: CLINIC_A.id,
    role: 'reception',
  },
  /** Dentista de A cuya membresía (o usuario) los tests desactivan y reactivan */
  aToggle: {
    id: 'a0a00000-0000-4000-8000-000000000003',
    email: 'qa.a.toggle@omnisalud.test',
    password: 'Fixture-A-Toggle-2026!',
    fullName: 'QA Dentista A (toggle)',
    clinicId: CLINIC_A.id,
    role: 'dentist',
  },
  /** Asistente de A cuyo rol los tests cambian y restauran */
  aRoleChange: {
    id: 'a0a00000-0000-4000-8000-000000000004',
    email: 'qa.a.rolechange@omnisalud.test',
    password: 'Fixture-A-Role-2026!',
    fullName: 'QA Asistente A (rol)',
    clinicId: CLINIC_A.id,
    role: 'assistant',
  },
  /** Admin de B */
  bAdmin: {
    id: 'b0b00000-0000-4000-8000-000000000001',
    email: 'qa.b.admin@omnisalud.test',
    password: 'Fixture-B-Admin-2026!',
    fullName: 'QA Admin B',
    clinicId: CLINIC_B.id,
    role: 'admin',
  },
  /** Recepción de B */
  bReception: {
    id: 'b0b00000-0000-4000-8000-000000000002',
    email: 'qa.b.reception@omnisalud.test',
    password: 'Fixture-B-Recep-2026!',
    fullName: 'QA Recepción B',
    clinicId: CLINIC_B.id,
    role: 'reception',
  },
} as const satisfies Record<string, FixtureUser>;

const CLINIC_IDS = [CLINIC_A.id, CLINIC_B.id];
const USER_LIST: readonly FixtureUser[] = Object.values(USERS);
const USER_IDS = USER_LIST.map((u) => u.id);

function assertFixtureUser(userId: string): FixtureUser {
  const u = USER_LIST.find((x) => x.id === userId);
  if (!u) throw new Error('[fixtures] solo se pueden modificar usuarios de las fixtures');
  return u;
}

/**
 * Abre una conexión de dueño a omnisalud_test, verifica a dónde quedó conectada
 * realmente (no solo la URL) y ejecuta fn dentro de una transacción.
 */
async function connectOwner(): Promise<Client> {
  const { ownerUrl } = loadTestEnv(); // valida archivo, APP_ENV y nombre de la base en la URL
  const client = new Client({ connectionString: ownerUrl });
  await client.connect();
  try {
    const { rows } = await client.query<{ db: string; usr: string }>(
      'SELECT current_database() AS db, current_user AS usr',
    );
    if (rows[0]?.db !== TEST_DB_NAME) {
      throw new Error(`[fixtures] la conexión no está en ${TEST_DB_NAME}; no se toca nada`);
    }
    if (rows[0]?.usr !== 'omnisalud_owner') {
      throw new Error('[fixtures] la conexión no es omnisalud_owner; no se toca nada');
    }
    return client;
  } catch (e) {
    await client.end();
    throw e;
  }
}

async function withOwner<T>(fn: (c: Client) => Promise<T>): Promise<T> {
  const client = await connectOwner();
  try {
    await client.query('BEGIN');
    try {
      const result = await fn(client);
      await client.query('COMMIT');
      return result;
    } catch (e) {
      await client.query('ROLLBACK');
      throw e;
    }
  } finally {
    await client.end();
  }
}

/**
 * Crea o restablece la Casa matriz de A y de B y deja a cada usuario de las fixtures
 * asignado solo a la de su clínica. No toca otras sucursales creadas por los tests
 * (esas las borra cleanupFixtures).
 */
async function resetBranches(c: Client): Promise<void> {
  for (const b of [MAIN_A, MAIN_B]) {
    await c.query(
      `INSERT INTO branches (id, clinic_id, name, is_main) VALUES ($1, $2, $3, true)
       ON CONFLICT (id) DO UPDATE SET
         name = EXCLUDED.name, address = NULL, commune = NULL, city = NULL, phone = NULL,
         is_main = true, is_active = true`,
      [b.id, b.clinicId, b.name],
    );
  }
  await c.query(`DELETE FROM member_branches WHERE clinic_id = ANY($1::uuid[])`, [CLINIC_IDS]);
  for (const u of USER_LIST) {
    await c.query(
      `INSERT INTO member_branches (clinic_id, user_id, branch_id) VALUES ($1, $2, $3)`,
      [u.clinicId, u.id, u.clinicId === CLINIC_A.id ? MAIN_A.id : MAIN_B.id],
    );
  }
}

/** Crea o restablece clínicas A y B, sus usuarios, sucursales y asignaciones. Idempotente. */
export async function seedFixtures(): Promise<void> {
  // Hashes fuera de la transacción (argon2 es lento a propósito)
  const hashes = new Map<string, string>();
  for (const u of USER_LIST) {
    hashes.set(u.id, await argon2.hash(u.password, { type: argon2.argon2id }));
  }

  await withOwner(async (c) => {
    for (const clinic of [CLINIC_A, CLINIC_B]) {
      await c.query(
        `INSERT INTO clinics (id, name, slug, status) VALUES ($1, $2, $3, 'active')
         ON CONFLICT (id) DO UPDATE SET
           name = EXCLUDED.name, slug = EXCLUDED.slug, status = EXCLUDED.status,
           trial_ends_at = NULL`,
        [clinic.id, clinic.name, clinic.slug],
      );
    }
    for (const u of USER_LIST) {
      await c.query(
        `INSERT INTO users (id, email, password_hash, full_name, is_active)
         VALUES ($1, $2, $3, $4, true)
         ON CONFLICT (id) DO UPDATE SET
           email = EXCLUDED.email, password_hash = EXCLUDED.password_hash,
           full_name = EXCLUDED.full_name, is_active = true`,
        [u.id, u.email, hashes.get(u.id), u.fullName],
      );
      await c.query(
        `INSERT INTO clinic_members (clinic_id, user_id, role, is_active)
         VALUES ($1, $2, $3, true)
         ON CONFLICT (clinic_id, user_id) DO UPDATE SET role = EXCLUDED.role, is_active = true`,
        [u.clinicId, u.id, u.role],
      );
    }
    await resetBranches(c);
  });
}

/**
 * Deja clínicas, usuarios, membresías, Casa matriz y asignaciones de las fixtures en
 * su estado inicial sin recalcular hashes. Para afterEach/afterAll de tests que mutan.
 */
export async function restoreFixtureState(): Promise<void> {
  await withOwner(async (c) => {
    await c.query(
      `UPDATE clinics SET status = 'active', trial_ends_at = NULL WHERE id = ANY($1::uuid[])`,
      [CLINIC_IDS],
    );
    await c.query(`UPDATE users SET is_active = true WHERE id = ANY($1::uuid[])`, [USER_IDS]);
    for (const u of USER_LIST) {
      await c.query(
        `UPDATE clinic_members SET role = $3, is_active = true
         WHERE clinic_id = $1 AND user_id = $2`,
        [u.clinicId, u.id, u.role],
      );
    }
    await resetBranches(c);
  });
}

/**
 * Borra las sucursales de A y B creadas por los tests (todas menos las Casa matriz) y
 * sus asignaciones, para que un bloque de tests no altere lo que ve el siguiente.
 */
export async function deleteTestBranches(): Promise<void> {
  await withOwner(async (c) => {
    const params = [CLINIC_IDS, [MAIN_A.id, MAIN_B.id]];
    await c.query(
      `DELETE FROM member_branches WHERE clinic_id = ANY($1::uuid[]) AND branch_id <> ALL($2::uuid[])`, params,
    );
    await c.query(
      `DELETE FROM branches WHERE clinic_id = ANY($1::uuid[]) AND id <> ALL($2::uuid[])`, params,
    );
  });
}

/** Cambia el estado comercial de una clínica de las fixtures (la app no tiene permiso) */
export async function setClinicStatus(
  clinicId: string, status: FixtureClinicStatus, trialEndsAt: Date | null = null,
): Promise<void> {
  if (!CLINIC_IDS.some((id) => id === clinicId)) {
    throw new Error('[fixtures] solo se pueden modificar clínicas de las fixtures');
  }
  await withOwner(async (c) => {
    const r = await c.query(
      `UPDATE clinics SET status = $2, trial_ends_at = $3 WHERE id = $1`,
      [clinicId, status, trialEndsAt],
    );
    if (r.rowCount !== 1) throw new Error('[fixtures] clínica no encontrada');
  });
}

/** Solo lectura: filas completas de las sucursales de una clínica, para comparar antes/después */
export async function readBranchRows(clinicId: string): Promise<Record<string, unknown>[]> {
  return withOwner(async (c) => {
    const r = await c.query<Record<string, unknown>>(
      `SELECT * FROM branches WHERE clinic_id = $1 ORDER BY id`, [clinicId],
    );
    return r.rows;
  });
}

/** Solo lectura: ids de sucursales asignadas a un usuario (archivadas incluidas), ordenados */
export async function readAssignments(userId: string): Promise<string[]> {
  return withOwner(async (c) => {
    const r = await c.query<{ branch_id: string }>(
      `SELECT branch_id FROM member_branches WHERE user_id = $1 ORDER BY branch_id`, [userId],
    );
    return r.rows.map((x) => x.branch_id);
  });
}

/** Activa o desactiva la membresía de un usuario de las fixtures en su clínica */
export async function setMembershipActive(userId: string, active: boolean): Promise<void> {
  const u = assertFixtureUser(userId);
  await withOwner(async (c) => {
    const r = await c.query(
      `UPDATE clinic_members SET is_active = $3 WHERE clinic_id = $1 AND user_id = $2`,
      [u.clinicId, u.id, active],
    );
    if (r.rowCount !== 1) throw new Error('[fixtures] membresía no encontrada');
  });
}

/** Activa o desactiva un usuario de las fixtures (users.is_active) */
export async function setUserActive(userId: string, active: boolean): Promise<void> {
  const u = assertFixtureUser(userId);
  await withOwner(async (c) => {
    const r = await c.query(`UPDATE users SET is_active = $2 WHERE id = $1`, [u.id, active]);
    if (r.rowCount !== 1) throw new Error('[fixtures] usuario no encontrado');
  });
}

/** Cambia el rol de la membresía de un usuario de las fixtures en su clínica */
export async function setMemberRole(userId: string, role: FixtureRole): Promise<void> {
  const u = assertFixtureUser(userId);
  await withOwner(async (c) => {
    const r = await c.query(
      `UPDATE clinic_members SET role = $3 WHERE clinic_id = $1 AND user_id = $2`,
      [u.clinicId, u.id, role],
    );
    if (r.rowCount !== 1) throw new Error('[fixtures] membresía no encontrada');
  });
}

/**
 * Provoca un error REAL de Postgres en la consulta que la API haga sobre
 * clinic_members mientras corre `trigger`, sin cambiar esquema ni datos:
 * 1. el dueño toma LOCK ACCESS EXCLUSIVE sobre clinic_members (en omnisalud_test);
 * 2. se lanza `trigger` (un request a la API), cuya consulta queda esperando el lock;
 * 3. se termina SOLO ese backend: rol omnisalud_app, base omnisalud_test, esperando
 *    un lock que tiene esta conexión (pg_blocking_pids). Postgres le responde 57P01;
 * 4. ROLLBACK: el lock se suelta y no queda ningún cambio.
 * Devuelve lo que devuelva `trigger` y cuántos backends se terminaron (debe ser 1).
 */
export async function withAppQueryKilled<T>(
  trigger: () => Promise<T>,
): Promise<{ result: T; terminated: number }> {
  const owner = await connectOwner();
  try {
    await owner.query('BEGIN');
    await owner.query('LOCK TABLE clinic_members IN ACCESS EXCLUSIVE MODE');
    const ownerPid = (await owner.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')).rows[0].pid;

    const pending = trigger();
    let terminated = 0;
    for (let i = 0; i < 100 && terminated === 0; i++) {
      await new Promise((r) => setTimeout(r, 50));
      // Consulta de catálogo, no toca la tabla bloqueada
      const { rows } = await owner.query<{ ok: boolean }>(
        `SELECT pg_terminate_backend(pid) AS ok
         FROM pg_stat_activity
         WHERE datname = $1 AND usename = 'omnisalud_app'
           AND $2::int = ANY(pg_blocking_pids(pid))`,
        [TEST_DB_NAME, ownerPid],
      );
      terminated = rows.filter((r) => r.ok).length;
    }
    await owner.query('ROLLBACK');
    const result = await pending;
    return { result, terminated };
  } finally {
    await owner.end();
  }
}

/**
 * Borra solo filas de las fixtures, por UUID fijo, en orden de dependencias:
 * 1. pacientes de las clínicas A/B (los crean los tests vía API). Van primero por
 *    sus FKs a clinics, users y la compuesta (clinic_id, created_by) → clinic_members;
 * 2. asignaciones a sucursales (FKs a clinic_members y a branches) y luego sucursales,
 *    incluidas las que crean los tests vía API;
 * 3. membresías de las clínicas A/B o de los usuarios fixture;
 * 4. usuarios y clínicas.
 * Si en el futuro hay más tablas con FK a clinics/users, agregar aquí su limpieza
 * (siempre filtrando por clinic_id IN (A, B)) antes de borrar membresías y clínicas.
 *
 * DEPENDENCIA: patients, branches y member_branches tienen FORCE ROW LEVEL SECURITY y
 * sus políticas son solo TO omnisalud_app, así que un dueño NO superusuario no vería ni
 * borraría ninguna fila (el DELETE afectaría 0 filas sin error y luego fallaría la FK al
 * borrar membresías o clínicas). Hoy funciona porque omnisalud_owner es superusuario en
 * dev y los superusuarios ignoran RLS. Plan futuro (I-3, no implementado): un rol de
 * limpieza con BYPASSRLS solo en omnisalud_test. Por eso, tras borrar, se cuenta en cada
 * tabla y cualquier resto es un error (que además revierte toda la limpieza). Un rol
 * sujeto a RLS contaría 0 aunque hubiera filas: en ese caso fallan las FKs.
 */
export async function cleanupFixtures(): Promise<void> {
  await withOwner(async (c) => {
    const ofClinic = { where: 'clinic_id = ANY($1::uuid[])', params: [CLINIC_IDS] };
    const ofClinicOrUser = {
      where: '(clinic_id = ANY($1::uuid[]) OR user_id = ANY($2::uuid[]))',
      params: [CLINIC_IDS, USER_IDS],
    };
    // En orden de dependencias. Nombres de tabla y condiciones: constantes de este archivo.
    const steps = [
      { table: 'patients', ...ofClinic },
      { table: 'member_branches', ...ofClinicOrUser },
      { table: 'branches', ...ofClinic },
      { table: 'clinic_members', ...ofClinicOrUser },
      { table: 'users', where: 'id = ANY($1::uuid[])', params: [USER_IDS] },
      { table: 'clinics', where: 'id = ANY($1::uuid[])', params: [CLINIC_IDS] },
    ];
    for (const s of steps) {
      await c.query(`DELETE FROM ${s.table} WHERE ${s.where}`, s.params);
    }
    for (const s of steps) {
      const left = await c.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM ${s.table} WHERE ${s.where}`, s.params,
      );
      if (left.rows[0].n !== 0) {
        throw new Error(`[fixtures] quedaron filas de las fixtures en ${s.table} (ver I-3)`);
      }
    }
  });
}
