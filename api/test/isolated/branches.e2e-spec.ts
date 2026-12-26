/**
 * Sucursales (e2e) contra omnisalud_test, siempre a través de la API (OMNI-28).
 * Correr con: npm run test:e2e:isolated
 *
 * - La conexión del dueño (fixtures.ts) solo prepara estado que la app no puede tocar
 *   (status de la clínica, rol) y verifica filas en la base; nunca reemplaza a la API.
 * - Cada describe termina borrando las sucursales que creó y con restoreFixtureState():
 *   clínicas active, roles originales y todos los miembros asignados solo a la Casa matriz.
 * - Tokens firmados con la clave real de la app (JwtService), salvo en los casos de login.
 * - Throttler: 100 requests/min por handler, IP e instancia de la app, y 5 logins/min →
 *   cada describe levanta su propia app.
 */
import { Test } from '@nestjs/testing';
import { INestApplication, NotFoundException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import request from 'supertest';
import { App } from 'supertest/types';
import { AppModule } from '../../src/app.module';
import { configureApp } from '../../src/app.setup';
import type { AuthUser } from '../../src/auth/auth.types';
import { BranchAccessService } from '../../src/branches/branch-access.service';
import { DatabaseService } from '../../src/db/database.service';
import { branches as branchesTable } from '../../src/db/schema';
import {
  CLINIC_A, CLINIC_B, MAIN_A, MAIN_B, USERS, type FixtureClinicStatus, type FixtureUser,
  deleteTestBranches, readAssignments, readBranchRows, restoreFixtureState, setClinicStatus, setMemberRole,
} from './fixtures';

// ---------------------------------------------------------------------------
// Infraestructura
// ---------------------------------------------------------------------------

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
/** UUID válido que no existe en ninguna tabla */
const GHOST = '9f1c2b3a-4d5e-4f60-8a7b-0c1d2e3f4a5b';

/** Levanta una app propia para el describe; al final la cierra y restaura las fixtures */
function useApp(): () => INestApplication<App> {
  let app: INestApplication<App>;
  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication<INestApplication<App>>({ logger: false });
    configureApp(app);
    await app.init();
  });
  afterAll(async () => {
    await app?.close();
    await deleteTestBranches();
    await restoreFixtureState();
  });
  return () => app;
}

function expectNoLeaks(body: unknown) {
  // El 400 de forbidNonWhitelisted repite el nombre de la propiedad que envió el cliente
  const text = JSON.stringify(body ?? '').replace(/property \w+ should not exist/g, '');
  expect(text).not.toMatch(/postgres|\brelation\b|syntax error|duplicate key|violates|\bconstraint\b|failed query|select /i);
  expect(text).not.toMatch(/\bat .+\.(t|j)s:\d+/);
  expect(text).not.toMatch(/clinic_id|is_main|is_active|member_branches|clinic_members|branches_[a-z_]+/);
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

let seq = 0;
const uniqueName = (tag = 'Sucursal') => `QA ${tag} ${String(++seq).padStart(3, '0')}`;

type Body = Record<string, unknown>;
interface BranchBody {
  id: string; name: string; isMain: boolean; isActive: boolean;
  address: string | null; commune: string | null; city: string | null; phone: string | null;
  createdAt: string; updatedAt: string;
}

// ---------------------------------------------------------------------------
// Requests
// ---------------------------------------------------------------------------

type AppOf = () => INestApplication<App>;
type Method = 'get' | 'post' | 'patch' | 'put';

/** Token firmado con la clave real de la app; el guard igual usa el rol vigente en la BD */
function tokenOf(app: AppOf, u: FixtureUser): string {
  return app().get(JwtService).sign({ sub: u.id, cid: u.clinicId, role: u.role });
}

function call(app: AppOf, method: Method, path: string, token: string | null, body?: Body): request.Test {
  let r = request(app().getHttpServer())[method](path);
  if (token !== null) r = r.set('Authorization', `Bearer ${token}`);
  return body === undefined ? r : r.send(body);
}

const as = (app: AppOf, u: FixtureUser) => {
  const token = tokenOf(app, u);
  return {
    list: (query = '') => call(app, 'get', `/branches${query}`, token),
    me: () => call(app, 'get', '/auth/me', token),
    post: (body: Body) => call(app, 'post', '/branches', token, body),
    patch: (id: string, body: Body) => call(app, 'patch', `/branches/${id}`, token, body),
    archive: (id: string) => call(app, 'patch', `/branches/${id}/archive`, token),
    unarchive: (id: string) => call(app, 'patch', `/branches/${id}/unarchive`, token),
    assign: (userId: string, branchIds: unknown) =>
      call(app, 'put', `/members/${userId}/branches`, token, { branchIds }),
  };
};

/** Crea una sucursal por la API (exige 201) */
async function createBranch(app: AppOf, u: FixtureUser, over: Body = {}): Promise<BranchBody> {
  const res = await as(app, u).post({ name: uniqueName(), ...over });
  expect(res.status).toBe(201);
  return res.body as BranchBody;
}

/** Reemplaza las asignaciones por la API (exige 200) */
async function setBranches(app: AppOf, admin: FixtureUser, userId: string, ids: string[]) {
  return (await as(app, admin).assign(userId, ids).expect(200)).body as { id: string }[];
}

const idsOf = (list: unknown) => (list as { id: string }[]).map((b) => b.id);
const sorted = (ids: readonly string[]) => [...ids].sort();
const session = (b: { id: string; name: string; isMain: boolean }) => ({ id: b.id, name: b.name, isMain: b.isMain });

/** Los tres roles sin permiso de administración */
const NON_ADMINS: [string, FixtureUser][] = [
  ['dentist', USERS.aToggle],
  ['assistant', USERS.aRoleChange],
  ['reception', USERS.aReception],
];

// ---------------------------------------------------------------------------
// Casos
// ---------------------------------------------------------------------------

describe('Sucursales (e2e) - aislamiento A/B', () => {
  const app = useApp();
  let a1: BranchBody;
  let b1: BranchBody;
  let bArchived: BranchBody;
  let bBefore: Record<string, unknown>[];

  beforeAll(async () => {
    a1 = await createBranch(app, USERS.aAdmin);
    b1 = await createBranch(app, USERS.bAdmin, { name: 'QA Exclusiva de B', address: 'Calle B 1' });
    bArchived = await createBranch(app, USERS.bAdmin, { name: 'QA Archivada de B' });
    await as(app, USERS.bAdmin).archive(bArchived.id).expect(200);
    await setBranches(app, USERS.aAdmin, USERS.aReception.id, [MAIN_A.id, a1.id]);
    bBefore = await readBranchRows(CLINIC_B.id);
    expect(sorted(bBefore.map((r) => r.id as string)))
      .toEqual(sorted([MAIN_B.id, b1.id, bArchived.id]));
  });

  // Después de cada intento, B debe seguir idéntica: filas completas y asignaciones
  afterEach(async () => {
    expect(await readBranchRows(CLINIC_B.id)).toEqual(bBefore);
    expect(await readAssignments(USERS.bAdmin.id)).toEqual([MAIN_B.id]);
    expect(await readAssignments(USERS.bReception.id)).toEqual([MAIN_B.id]);
  });

  it.each([
    ['PATCH', (id: string) => as(app, USERS.aAdmin).patch(id, { name: 'QA Hackeada' })],
    ['archive', (id: string) => as(app, USERS.aAdmin).archive(id)],
    ['unarchive', (id: string) => as(app, USERS.aAdmin).unarchive(id)],
  ])('%s de sucursales de B con admin de A → 404, mismo cuerpo que un id inexistente', async (_n, attempt) => {
    const ghost = await attempt(GHOST).expect(404);
    // Activa, archivada y principal: ni el estado ni el 409 de la principal se filtran
    for (const id of [b1.id, bArchived.id, MAIN_B.id]) {
      const res = await attempt(id).expect(404);
      expect(res.body).toEqual(ghost.body);
      expectNoLeaks(res.body);
    }
  });

  it.each(['', '?all=true'])('GET /branches%s con admin de A nunca trae sucursales de B', async (query) => {
    const res = await as(app, USERS.aAdmin).list(query).expect(200);
    expect(idsOf(res.body)).toEqual(expect.arrayContaining([MAIN_A.id, a1.id]));
    const text = JSON.stringify(res.body);
    for (const secret of [MAIN_B.id, b1.id, bArchived.id, b1.name, bArchived.name, 'Calle B 1', CLINIC_B.id]) {
      expect(text).not.toContain(secret);
    }
  });

  it('control: admin de B ve las suyas y ninguna de A', async () => {
    const res = await as(app, USERS.bAdmin).list('?all=true').expect(200);
    expect(sorted(idsOf(res.body))).toEqual(sorted([MAIN_B.id, b1.id, bArchived.id]));
  });

  it('PUT sobre un miembro que solo es de B → 404, igual que un usuario inexistente', async () => {
    for (const ids of [[a1.id], [], [b1.id]]) {
      const ghost = await as(app, USERS.aAdmin).assign(GHOST, ids).expect(404);
      const res = await as(app, USERS.aAdmin).assign(USERS.bReception.id, ids).expect(404);
      expect(res.body).toEqual(ghost.body);
      expectNoLeaks(res.body);
    }
  });

  it.each([
    ['solo una de B', () => [b1.id]],
    ['mixta [A, B]', () => [MAIN_A.id, b1.id]],
    ['mixta [B, A]', () => [b1.id, a1.id]],
    ['principal de B', () => [MAIN_B.id]],
    ['archivada de B', () => [a1.id, bArchived.id]],
  ])('PUT a un miembro de A con sucursales de B (%s) → 404 sin cambios parciales', async (_n, ids) => {
    const ghost = await as(app, USERS.aAdmin).assign(USERS.aReception.id, [GHOST]).expect(404);
    const res = await as(app, USERS.aAdmin).assign(USERS.aReception.id, ids()).expect(404);
    expect(res.body).toEqual(ghost.body);
    expectNoLeaks(res.body);
    expect(await readAssignments(USERS.aReception.id)).toEqual(sorted([MAIN_A.id, a1.id]));
  });

  it.each(['/branches', '/branches?all=true'])('token de admin de A con cid de B en GET %s → 401', async (path) => {
    const token = app().get(JwtService).sign({ sub: USERS.aAdmin.id, cid: CLINIC_B.id, role: 'admin' });
    const res = await call(app, 'get', path, token).expect(401);
    expectNoLeaks(res.body);
  });
});

describe('Sucursales (e2e) - autenticación y roles', () => {
  const app = useApp();
  let target: BranchBody;
  let before: Record<string, unknown>[];

  /** Todas las rutas del módulo, con un body válido: si el guard fallara, pasarían */
  const routes: [string, Method, () => string, Body | undefined][] = [
    ['GET /branches', 'get', () => '/branches', undefined],
    ['GET /branches?all=true', 'get', () => '/branches?all=true', undefined],
    ['POST /branches', 'post', () => '/branches', { name: 'QA No autorizada' }],
    ['PATCH /branches/:id', 'patch', () => `/branches/${target.id}`, { name: 'QA No autorizada' }],
    ['PATCH /branches/:id/archive', 'patch', () => `/branches/${target.id}/archive`, undefined],
    ['PATCH /branches/:id/unarchive', 'patch', () => `/branches/${target.id}/unarchive`, undefined],
    ['PUT /members/:userId/branches', 'put', () => `/members/${USERS.aReception.id}/branches`, { branchIds: [] }],
  ];
  const adminOnly = routes.slice(1);

  beforeAll(async () => {
    target = await createBranch(app, USERS.aAdmin);
    before = await readBranchRows(CLINIC_A.id);
  });

  afterEach(async () => {
    expect(await readBranchRows(CLINIC_A.id)).toEqual(before);
    expect(await readAssignments(USERS.aReception.id)).toEqual([MAIN_A.id]);
  });

  it.each(routes)('%s sin token, con token alterado o vencido → 401', async (_n, method, path, body) => {
    const good = tokenOf(app, USERS.aAdmin);
    const [h, p, s] = good.split('.');
    const mid = Math.floor(s.length / 2);
    const tampered = `${h}.${p}.${s.slice(0, mid)}${s[mid] === 'A' ? 'B' : 'A'}${s.slice(mid + 1)}`;
    const expired = app().get(JwtService).sign(
      { sub: USERS.aAdmin.id, cid: CLINIC_A.id, role: 'admin', iat: Math.floor(Date.now() / 1000) - 7200 },
      { expiresIn: 60 },
    );
    for (const token of [null, tampered, expired]) {
      const res = await call(app, method, path(), token, body).expect(401);
      expectNoLeaks(res.body);
    }
  });

  describe.each(NON_ADMINS)('%s', (_role, user) => {
    it.each(adminOnly)('%s → 403', async (_n, method, path, body) => {
      const res = await call(app, method, path(), tokenOf(app, user), body).expect(403);
      expectNoLeaks(res.body);
    });

    it('token con role "admin" pero otro rol en la BD → 403 en las mismas rutas', async () => {
      const token = app().get(JwtService).sign({ sub: user.id, cid: user.clinicId, role: 'admin' });
      for (const [, method, path, body] of adminOnly) {
        await call(app, method, path(), token, body).expect(403);
      }
    });

    it('GET /branches y ?all=false → 200 (control)', async () => {
      await as(app, user).list().expect(200);
      await as(app, user).list('?all=false').expect(200);
    });
  });
});

describe('Sucursales (e2e) - qué ve cada rol', () => {
  const app = useApp();
  let x: BranchBody;
  let y: BranchBody;
  let archived: BranchBody;

  beforeAll(async () => {
    x = await createBranch(app, USERS.aAdmin, { name: 'QA Ver X' });
    y = await createBranch(app, USERS.aAdmin, { name: 'QA Ver Y' });
    archived = await createBranch(app, USERS.aAdmin, { name: 'QA Ver Archivada' });
    await as(app, USERS.aAdmin).archive(archived.id).expect(200);
  });

  afterEach(async () => {
    await restoreFixtureState();
  });

  it.each(NON_ADMINS)('%s: solo ve las asignadas, y los cambios rigen con el mismo token', async (_r, user) => {
    const me = as(app, user); // un solo token para todo el caso
    const expectSees = async (expected: { id: string; name: string; isMain: boolean }[]) => {
      expect((await me.list().expect(200)).body.map(session)).toEqual(expected.map(session));
      expect((await me.me().expect(200)).body.branches).toEqual(expected.map(session));
    };
    const main = { ...MAIN_A, isMain: true };

    await expectSees([main]);
    // Asignar una más; la respuesta trae { id, name, isMain }, la principal primero
    expect(await setBranches(app, USERS.aAdmin, user.id, [y.id, MAIN_A.id])).toEqual([main, y].map(session));
    await expectSees([main, y]);
    // Reemplazar: pierde las anteriores
    expect(await setBranches(app, USERS.aAdmin, user.id, [x.id])).toEqual([session(x)]);
    await expectSees([x]);
    // Repetir la misma lista no cambia nada
    expect(await setBranches(app, USERS.aAdmin, user.id, [x.id])).toEqual([session(x)]);
    await expectSees([x]);
    // Sin ninguna
    expect(await setBranches(app, USERS.aAdmin, user.id, [])).toEqual([]);
    await expectSees([]);
    expect(await readAssignments(user.id)).toEqual([]);
  });

  it('admin sin ninguna asignación ve todas las activas; ?all=true suma las archivadas', async () => {
    expect(await setBranches(app, USERS.aAdmin, USERS.aAdmin.id, [])).toEqual([]);
    expect(await readAssignments(USERS.aAdmin.id)).toEqual([]);

    const rows = await readBranchRows(CLINIC_A.id);
    const allIds = rows.map((r) => r.id as string);
    const activeIds = rows.filter((r) => r.is_active).map((r) => r.id as string);
    expect(activeIds).toEqual(expect.arrayContaining([MAIN_A.id, x.id, y.id]));
    expect(activeIds).not.toContain(archived.id);

    const admin = as(app, USERS.aAdmin);
    const active = (await admin.list().expect(200)).body as BranchBody[];
    expect(sorted(idsOf(active))).toEqual(sorted(activeIds));
    expect(active[0].id).toBe(MAIN_A.id); // la principal, primero
    expect((await admin.me().expect(200)).body.branches).toEqual(active.map(session));

    const all = (await admin.list('?all=true').expect(200)).body as BranchBody[];
    expect(sorted(idsOf(all))).toEqual(sorted(allIds));
    expect(all.find((b) => b.id === archived.id)?.isActive).toBe(false);
  });

  it('un admin bajado a reception deja de ver todas con el mismo token', async () => {
    const token = as(app, USERS.aRoleChange);
    await setMemberRole(USERS.aRoleChange.id, 'admin');
    expect(idsOf((await token.list().expect(200)).body)).toEqual(expect.arrayContaining([x.id, y.id]));
    await setMemberRole(USERS.aRoleChange.id, 'reception');
    expect(idsOf((await token.list().expect(200)).body)).toEqual([MAIN_A.id]);
    await token.list('?all=true').expect(403);
  });

  it.each(['?all=yes', '?all=1', '?all=', `?clinicId=${CLINIC_B.id}`])('GET /branches%s → 400', async (query) => {
    expectNoLeaks((await as(app, USERS.aAdmin).list(query).expect(400)).body);
  });
});

describe('Sucursales (e2e) - crear y editar', () => {
  const app = useApp();
  const optionals = { address: 'Av. Inventada 123', commune: 'Comunaqa', city: 'Ciudadqa', phone: '+56 2 2345 6789' };
  let target: BranchBody;

  beforeAll(async () => {
    target = await createBranch(app, USERS.aAdmin, optionals);
  });

  const rowOf = async (id: string) => (await readBranchRows(CLINIC_A.id)).find((r) => r.id === id);

  it('POST → 201 con la forma exacta de Branch, trim aplicado y nunca principal', async () => {
    const res = await as(app, USERS.aAdmin).post({ name: '  QA Con espacios  ', ...optionals, city: '   ' }).expect(201);
    expect(res.body).toEqual({
      id: expect.stringMatching(UUID_RE),
      name: 'QA Con espacios',
      ...optionals,
      city: null, // solo espacios = vacío
      isMain: false,
      isActive: true,
      createdAt: expect.stringMatching(ISO_RE),
      updatedAt: expect.stringMatching(ISO_RE),
    });
    expect((await rowOf(res.body.id))?.clinic_id).toBe(CLINIC_A.id);
    const listed = (await as(app, USERS.aAdmin).list().expect(200)).body as BranchBody[];
    expect(listed.find((b) => b.id === res.body.id)).toEqual(res.body);
  });

  it('PATCH cambia solo lo enviado y updatedAt', async () => {
    await sleep(15);
    const name = uniqueName('Renombrada');
    const res = await as(app, USERS.aAdmin).patch(target.id, { name }).expect(200);
    expect(res.body).toEqual({ ...target, name, updatedAt: expect.stringMatching(ISO_RE) });
    expect(Date.parse(res.body.updatedAt)).toBeGreaterThan(Date.parse(target.updatedAt));
  });

  it('PATCH con null en los opcionales los vacía', async () => {
    const b = await createBranch(app, USERS.aAdmin, optionals);
    const nulls = { address: null, commune: null, city: null, phone: null };
    const res = await as(app, USERS.aAdmin).patch(b.id, nulls).expect(200);
    expect(res.body).toEqual({ ...b, ...nulls, updatedAt: expect.stringMatching(ISO_RE) });
    expect(await rowOf(b.id)).toMatchObject(nulls);
  });

  it('la Casa matriz se puede editar (y sigue siendo principal)', async () => {
    const res = await as(app, USERS.aAdmin).patch(MAIN_A.id, { commune: 'Comunaqa' }).expect(200);
    expect(res.body).toMatchObject({ id: MAIN_A.id, commune: 'Comunaqa', isMain: true, isActive: true });
  });

  const invalid: [string, Body][] = [
    ['name null', { name: null }],
    ['name vacío', { name: '' }],
    ['name solo espacios', { name: '   ' }],
    ['name numérico', { name: 123 }],
    ['name arreglo', { name: ['QA'] }],
    ['name de 101', { name: 'a'.repeat(101) }],
    ['name gigante (50 KB)', { name: 'a'.repeat(50_000) }],
    ['address de 201', { address: 'a'.repeat(201) }],
    ['commune de 101', { commune: 'a'.repeat(101) }],
    ['city de 101', { city: 'a'.repeat(101) }],
    // "+" y 20 dígitos: cumple el patrón de teléfono, así que lo rechaza solo el largo
    ['phone de 21', { phone: `+${'2'.repeat(20)}` }],
    ['phone con letras', { phone: 'llamar a QA' }],
    ['address numérico', { address: 1 }],
    ['isMain true', { isMain: true }],
    ['isMain false', { isMain: false }],
    ['isActive', { isActive: false }],
    ['clinicId', { clinicId: CLINIC_B.id }],
    ['clinic_id', { clinic_id: CLINIC_B.id }],
    ['id', { id: GHOST }],
    ['createdAt', { createdAt: '2000-01-01T00:00:00Z' }],
    ['updatedAt', { updatedAt: '2000-01-01T00:00:00Z' }],
  ];

  it.each(invalid)('POST con %s → 400 y no crea nada', async (_n, over) => {
    const before = await readBranchRows(CLINIC_A.id);
    const res = await as(app, USERS.aAdmin).post({ name: 'QA Inválida', ...over }).expect(400);
    expectNoLeaks(res.body);
    expect(await readBranchRows(CLINIC_A.id)).toEqual(before);
  });

  it.each(invalid)('PATCH con %s → 400 y no cambia nada', async (_n, over) => {
    const before = await rowOf(target.id);
    const res = await as(app, USERS.aAdmin).patch(target.id, { city: 'Otraqa', ...over }).expect(400);
    expectNoLeaks(res.body);
    expect(await rowOf(target.id)).toEqual(before);
  });

  it('PATCH con body vacío → 400 y POST sin name → 400', async () => {
    expectNoLeaks((await as(app, USERS.aAdmin).patch(target.id, {}).expect(400)).body);
    expectNoLeaks((await as(app, USERS.aAdmin).post({}).expect(400)).body);
  });

  it('largos máximos exactos → 201', async () => {
    const max = {
      name: 'n'.repeat(100), address: 'a'.repeat(200), commune: 'c'.repeat(100),
      city: 'd'.repeat(100), phone: '2'.repeat(20),
    };
    expect(await createBranch(app, USERS.aAdmin, max)).toMatchObject(max);
  });

  // Textos que son strings válidos en JavaScript pero que Postgres rechaza (OMNI-49):
  // deben terminar en 400, nunca en 500.
  it.each([
    ['salto de línea', 'QA\nlínea'],
    ['carácter NUL', 'QA\u0000nulo'],
    ['100 emojis con selector de variación (200 caracteres en Postgres)', '\u2764\uFE0F'.repeat(100)],
  ])('POST y PATCH con name = %s → 400 y nada cambia', async (_n, name) => {
    const before = await readBranchRows(CLINIC_A.id);
    for (const res of [
      await as(app, USERS.aAdmin).post({ name }),
      await as(app, USERS.aAdmin).patch(target.id, { name }),
    ]) {
      expectNoLeaks(res.body);
      expect(res.status).toBe(400);
    }
    expect(await readBranchRows(CLINIC_A.id)).toEqual(before);
  });

  it('name de exactamente 100 code points (emojis) → se guarda: DTO y Postgres cuentan igual', async () => {
    const hearts = String.fromCodePoint(0x2764, 0xfe0f).repeat(50);
    const b = await createBranch(app, USERS.aAdmin, { name: '😀'.repeat(100), city: hearts });
    expect(b).toMatchObject({ name: '😀'.repeat(100), city: hearts });
    expect((await as(app, USERS.aAdmin).patch(b.id, { name: hearts }).expect(200)).body.name).toBe(hearts);
  });

  it('id que no es UUID en la URL → 400', async () => {
    const admin = as(app, USERS.aAdmin);
    expectNoLeaks((await admin.patch('no-es-uuid', { name: 'QA' }).expect(400)).body);
    await admin.archive("1'%20OR%20'1'='1").expect(400);
    await admin.unarchive('no-es-uuid').expect(400);
    await admin.assign('no-es-uuid', []).expect(400);
  });
});

describe('Sucursales (e2e) - archivar y desarchivar', () => {
  const app = useApp();

  afterEach(async () => {
    await restoreFixtureState();
  });

  it('archivar la principal → 409 y sigue activa e intacta', async () => {
    const before = await readBranchRows(CLINIC_A.id);
    const res = await as(app, USERS.aAdmin).archive(MAIN_A.id).expect(409);
    expectNoLeaks(res.body);
    expect(await readBranchRows(CLINIC_A.id)).toEqual(before);
    expect(idsOf((await as(app, USERS.aAdmin).list().expect(200)).body)).toContain(MAIN_A.id);
  });

  it('archivar y desarchivar otra es idempotente: la segunda vez no mueve updatedAt', async () => {
    const admin = as(app, USERS.aAdmin);
    const b = await createBranch(app, USERS.aAdmin);

    // Desarchivar una que ya está activa tampoco la toca
    await sleep(15);
    expect((await admin.unarchive(b.id).expect(200)).body).toEqual(b);

    const a1 = await admin.archive(b.id).expect(200);
    expect(a1.body).toEqual({ ...b, isActive: false, updatedAt: expect.stringMatching(ISO_RE) });
    expect(Date.parse(a1.body.updatedAt)).toBeGreaterThan(Date.parse(b.updatedAt));
    await sleep(15);
    expect((await admin.archive(b.id).expect(200)).body).toEqual(a1.body);

    const u1 = await admin.unarchive(b.id).expect(200);
    expect(u1.body.isActive).toBe(true);
    expect(Date.parse(u1.body.updatedAt)).toBeGreaterThan(Date.parse(a1.body.updatedAt));
    await sleep(15);
    expect((await admin.unarchive(b.id).expect(200)).body).toEqual(u1.body);
  });

  it('archivar, hacer PUT y desarchivar conserva la asignación anterior', async () => {
    const admin = as(app, USERS.aAdmin);
    const dentist = as(app, USERS.aToggle);
    const x = await createBranch(app, USERS.aAdmin);
    const y = await createBranch(app, USERS.aAdmin);
    await setBranches(app, USERS.aAdmin, USERS.aToggle.id, [MAIN_A.id, x.id]);

    await admin.archive(x.id).expect(200);
    expect(idsOf((await dentist.list().expect(200)).body)).toEqual([MAIN_A.id]);
    expect(idsOf((await dentist.me().expect(200)).body.branches)).toEqual([MAIN_A.id]);

    // El PUT reemplaza solo las activas; la respuesta no menciona la archivada
    expect(await setBranches(app, USERS.aAdmin, USERS.aToggle.id, [y.id])).toEqual([session(y)]);
    expect(await readAssignments(USERS.aToggle.id)).toEqual(sorted([x.id, y.id]));

    await admin.unarchive(x.id).expect(200);
    expect(sorted(idsOf((await dentist.list().expect(200)).body))).toEqual(sorted([x.id, y.id]));

    // Igual con []: la archivada se conserva
    await admin.archive(x.id).expect(200);
    expect(await setBranches(app, USERS.aAdmin, USERS.aToggle.id, [])).toEqual([]);
    expect(await readAssignments(USERS.aToggle.id)).toEqual([x.id]);
  });
});

describe('Sucursales (e2e) - PUT /members/:userId/branches', () => {
  const app = useApp();
  const user = USERS.aReception;
  let x: BranchBody;
  let y: BranchBody;
  let archived: BranchBody;

  beforeAll(async () => {
    x = await createBranch(app, USERS.aAdmin);
    y = await createBranch(app, USERS.aAdmin);
    archived = await createBranch(app, USERS.aAdmin);
    await as(app, USERS.aAdmin).archive(archived.id).expect(200);
  });

  beforeEach(async () => {
    await setBranches(app, USERS.aAdmin, user.id, [MAIN_A.id, x.id]);
  });

  const uuids = (n: number) =>
    Array.from({ length: n }, (_, i) => `9f1c2b3a-4d5e-4f60-8a7b-${String(i).padStart(12, '0')}`);

  it.each([
    ['inexistente', () => [y.id, GHOST]],
    ['archivada', () => [y.id, archived.id]],
    ['100 ids inexistentes (el máximo permitido)', () => uuids(100)],
  ])('lista con una sucursal %s → 404 sin cambios parciales', async (_n, ids) => {
    const ghost = await as(app, USERS.aAdmin).assign(user.id, [GHOST]).expect(404);
    const res = await as(app, USERS.aAdmin).assign(user.id, ids()).expect(404);
    expect(res.body).toEqual(ghost.body);
    expectNoLeaks(res.body);
    expect(await readAssignments(user.id)).toEqual(sorted([MAIN_A.id, x.id]));
  });

  it.each([
    ['un no-UUID', () => ({ branchIds: [y.id, "1' OR '1'='1"] })],
    ['un número', () => ({ branchIds: [1] })],
    ['un null dentro', () => ({ branchIds: [y.id, null] })],
    ['duplicados', () => ({ branchIds: [y.id, y.id] })],
    ['duplicados que difieren en mayúsculas', () => ({ branchIds: [y.id, y.id.toUpperCase()] })],
    ['101 ids', () => ({ branchIds: uuids(101) })],
    ['branchIds null', () => ({ branchIds: null })],
    ['branchIds string', () => ({ branchIds: y.id })],
    ['sin branchIds', () => ({})],
    ['clinicId extra', () => ({ branchIds: [y.id], clinicId: CLINIC_B.id })],
    ['userId extra', () => ({ branchIds: [y.id], userId: USERS.bAdmin.id })],
  ])('%s → 400 sin cambios', async (_n, body) => {
    const res = await call(app, 'put', `/members/${user.id}/branches`, tokenOf(app, USERS.aAdmin), body()).expect(400);
    expectNoLeaks(res.body);
    expect(await readAssignments(user.id)).toEqual(sorted([MAIN_A.id, x.id]));
  });

  it('PUT a un miembro no toca las asignaciones de los demás', async () => {
    await setBranches(app, USERS.aAdmin, user.id, [y.id]);
    expect(await readAssignments(USERS.aToggle.id)).toEqual([MAIN_A.id]);
    expect(await readAssignments(USERS.bReception.id)).toEqual([MAIN_B.id]);
  });

  it('PUT simultáneos al mismo miembro: sin 500 y el final es exactamente una de las listas', async () => {
    const z = await createBranch(app, USERS.aAdmin);
    // Listas que se solapan: una mezcla de dos de ellas no es igual a ninguna
    const lists = [[MAIN_A.id, x.id], [y.id, z.id], [x.id, y.id], [z.id], [], [MAIN_A.id, z.id]].map(sorted);
    for (let round = 0; round < 5; round++) {
      const responses = await Promise.all(
        [...lists, ...lists].map((ids) => as(app, USERS.aAdmin).assign(user.id, ids)),
      );
      expect(responses.map((r) => r.status)).toEqual(Array(lists.length * 2).fill(200));
      // Cada respuesta refleja su propia lista, no la mezcla con otra
      responses.forEach((r, i) => expect(sorted(idsOf(r.body))).toEqual(lists[i % lists.length]));
      expect(lists).toContainEqual(await readAssignments(user.id));
    }
  });
});

describe('Sucursales (e2e) - login y /auth/me', () => {
  const app = useApp(); // exactamente 5 logins en esta app
  let extra: BranchBody;
  let archived: BranchBody;

  beforeAll(async () => {
    extra = await createBranch(app, USERS.aAdmin);
    archived = await createBranch(app, USERS.aAdmin);
    await as(app, USERS.aAdmin).archive(archived.id).expect(200);
  });

  afterEach(async () => {
    await restoreFixtureState();
  });

  const clinicA = (status: FixtureClinicStatus, trialEndsAt: string | null) => ({
    id: CLINIC_A.id, name: CLINIC_A.name, slug: CLINIC_A.slug, status, trialEndsAt,
    timezone: 'America/Santiago',
  });

  /** Login real y /auth/me con ese token: mismo clinic y mismas branches en ambos */
  async function expectSession(u: FixtureUser, clinic: object, branches: object[]) {
    const res = await request(app().getHttpServer())
      .post('/auth/login').send({ email: u.email, password: u.password }).expect(200);
    expect(res.body).toEqual({
      accessToken: expect.any(String),
      user: { id: u.id, fullName: u.fullName },
      role: u.role,
      clinic,
      branches,
    });
    const me = await call(app, 'get', '/auth/me', res.body.accessToken as string).expect(200);
    expect(me.body).toEqual({
      id: u.id, email: u.email, fullName: u.fullName, clinicId: u.clinicId, role: u.role, clinic, branches,
    });
  }

  it('admin: active, trialEndsAt null y todas las activas (sin las archivadas)', async () => {
    const active = ((await as(app, USERS.aAdmin).list().expect(200)).body as BranchBody[]).map(session);
    expect(idsOf(active)).toContain(extra.id);
    expect(idsOf(active)).not.toContain(archived.id);
    await expectSession(USERS.aAdmin, clinicA('active', null), active);
  });

  it('dentist en clínica trial con fecha: trialEndsAt en ISO y solo sus sucursales', async () => {
    const ends = '2031-03-04T05:06:07.000Z';
    await setClinicStatus(CLINIC_A.id, 'trial', new Date(ends));
    await setBranches(app, USERS.aAdmin, USERS.aToggle.id, [extra.id]);
    await expectSession(USERS.aToggle, clinicA('trial', ends), [session(extra)]);
  });

  it('reception sin sucursales, en clínica suspended: entra igual, con branches []', async () => {
    await setClinicStatus(CLINIC_A.id, 'suspended');
    await setBranches(app, USERS.aAdmin, USERS.aReception.id, []);
    await expectSession(USERS.aReception, clinicA('suspended', null), []);
  });

  it('assistant en clínica cancelled: entra igual, con la Casa matriz', async () => {
    await setClinicStatus(CLINIC_A.id, 'cancelled');
    await expectSession(USERS.aRoleChange, clinicA('cancelled', null), [session({ ...MAIN_A, isMain: true })]);
  });

  it('el estado de A no se refleja en B', async () => {
    await setClinicStatus(CLINIC_A.id, 'past_due');
    await expectSession(
      USERS.bAdmin,
      {
        id: CLINIC_B.id, name: CLINIC_B.name, slug: CLINIC_B.slug, status: 'active', trialEndsAt: null,
        timezone: 'America/Santiago',
      },
      [session({ ...MAIN_B, isMain: true })],
    );
  });

  it.each<FixtureClinicStatus>(['trial', 'active', 'past_due', 'suspended', 'cancelled'])(
    'status %s solo se informa: /auth/me y GET /branches responden 200 con el mismo token', async (status) => {
      const user = as(app, USERS.aReception);
      await setClinicStatus(CLINIC_A.id, status);
      expect((await user.me().expect(200)).body.clinic).toEqual(clinicA(status, null));
      expect(idsOf((await user.list().expect(200)).body)).toEqual([MAIN_A.id]);
    },
  );
});

// assertBranchAccess no tiene ruta todavía: se prueba el servicio real de la app, contra
// la base y como omnisalud_app.
describe('Sucursales (e2e) - BranchAccessService.assertBranchAccess', () => {
  const app = useApp();
  const ctxOf = (u: FixtureUser): AuthUser => ({ userId: u.id, clinicId: u.clinicId, role: u.role });
  let x: BranchBody;
  let archived: BranchBody;
  let b1: BranchBody;

  beforeAll(async () => {
    x = await createBranch(app, USERS.aAdmin);
    archived = await createBranch(app, USERS.aAdmin);
    b1 = await createBranch(app, USERS.bAdmin);
    // Todos tienen asignada la archivada: el rechazo es por estar archivada, no por faltar la fila
    for (const [, u] of NON_ADMINS) {
      await setBranches(app, USERS.aAdmin, u.id, [MAIN_A.id, archived.id]);
    }
    await as(app, USERS.aAdmin).archive(archived.id).expect(200);
  });

  /** Sin tx, el servicio abre la suya; con tx, usa la de withClinic que recibe */
  const modes: [string, (ctx: AuthUser, id: string) => Promise<void>][] = [
    ['sin tx', (ctx, id) => app().get(BranchAccessService).assertBranchAccess(ctx, id)],
    ['con la tx de withClinic', (ctx, id) =>
      app().get(DatabaseService).withClinic(ctx, (tx) =>
        app().get(BranchAccessService).assertBranchAccess(ctx, id, tx))],
  ];

  async function expectNotFound(p: Promise<void>) {
    const err: unknown = await p.then(() => undefined, (e: unknown) => e);
    expect(err).toBeInstanceOf(NotFoundException);
    // Mismo mensaje en todos los casos: no distingue el motivo
    expect((err as NotFoundException).message).toBe('Sucursal no encontrada');
  }

  describe.each(modes)('%s', (_m, assertAccess) => {
    it('admin: cualquier activa de su clínica', async () => {
      await expect(assertAccess(ctxOf(USERS.aAdmin), MAIN_A.id)).resolves.toBeUndefined();
      await expect(assertAccess(ctxOf(USERS.aAdmin), x.id)).resolves.toBeUndefined();
    });

    it('admin: archivada, de B o inexistente → NotFoundException', async () => {
      for (const id of [archived.id, b1.id, MAIN_B.id, GHOST]) {
        await expectNotFound(assertAccess(ctxOf(USERS.aAdmin), id));
      }
    });

    it.each(NON_ADMINS)('%s: solo las asignadas y activas', async (_r, u) => {
      await expect(assertAccess(ctxOf(u), MAIN_A.id)).resolves.toBeUndefined();
      for (const id of [x.id, archived.id, b1.id, MAIN_B.id, GHOST]) {
        await expectNotFound(assertAccess(ctxOf(u), id));
      }
    });
  });

  it('con tx usa ESA transacción: ve una sucursal aún no confirmada; sin tx, no', async () => {
    const ctx = ctxOf(USERS.aAdmin);
    const service = app().get(BranchAccessService);
    const rollback = new Error('rollback a propósito');
    let checked = false;
    await expect(
      app().get(DatabaseService).withClinic(ctx, async (tx) => {
        const [row] = await tx.insert(branchesTable)
          .values({ clinicId: ctx.clinicId, name: 'QA Sin confirmar' })
          .returning({ id: branchesTable.id });
        await service.assertBranchAccess(ctx, row.id, tx);
        await expectNotFound(service.assertBranchAccess(ctx, row.id));
        checked = true;
        throw rollback;
      }),
    ).rejects.toBe(rollback);
    expect(checked).toBe(true);
  });
});
