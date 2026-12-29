/**
 * Base de la agenda (e2e) contra omnisalud_test, siempre a través de la API (OMNI-57):
 * sillones, horarios, bloqueos, GET /members y GET /availability.
 * Correr con: npm run test:e2e:isolated
 *
 * - La conexión del dueño (fixtures.ts) solo prepara estado que la app no puede tocar y lee
 *   filas para comparar (también el registro de bloqueos quitados, que la app no puede leer).
 * - Todo request pasa por hit(): además del status, revisa que la respuesta no traiga
 *   clinicId/createdBy en ningún nivel, ids de clínica ni detalles internos.
 * - Throttler: 100 requests/min por handler, IP e instancia de la app → cada describe
 *   levanta su propia app y parte con la agenda en estado inicial.
 * - Al terminar deja en A y B los datos que necesita rls-check.cjs (KEEP_FIXTURES=1).
 */
import { Test } from '@nestjs/testing';
import { INestApplication } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import request from 'supertest';
import { App } from 'supertest/types';
import { AppModule } from '../../src/app.module';
import { configureApp } from '../../src/app.setup';
import {
  CLINIC_A, CLINIC_B, MAIN_A, MAIN_B, USERS, type FixtureRole, type FixtureUser,
  deleteTestBranches, readSchedulingRows, resetScheduling, restoreFixtureState, seedAppointmentSample, seedSchedulingSample,
  setClinicTimezone, setMemberRole, setMembershipActive, setUserActive,
} from './fixtures';

type AppOf = () => INestApplication<App>;
type Method = 'get' | 'post' | 'patch' | 'delete' | 'put';
type Body = Record<string, unknown>;
type Req = [method: Method, path: string, body?: Body];
interface Row { id: string; [k: string]: any }

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
/** UUID válido que no existe en ninguna tabla */
const GHOST = '9f1c2b3a-4d5e-4f60-8a7b-0c1d2e3f4a5b';

/** App propia para el describe, con la agenda de A y B en estado inicial */
function useApp({ reset = true } = {}): AppOf {
  let app: INestApplication<App>;
  beforeAll(async () => {
    if (reset) await resetScheduling();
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

afterAll(async () => {
  await resetScheduling();
  await seedSchedulingSample();
  await seedAppointmentSample(); // resetScheduling también borra las citas
});

// Los datos de contacto de /members los descarta su propia prueba, que exige la forma exacta
const FORBIDDEN_KEYS = ['clinicId', 'clinic_id', 'createdBy', 'created_by'];

function keysOf(value: unknown): string[] {
  if (Array.isArray(value)) return value.flatMap(keysOf);
  if (value === null || typeof value !== 'object') return [];
  return Object.entries(value).flatMap(([k, v]) => [k, ...keysOf(v)]);
}

/** Revisión común a toda respuesta, exitosa o no */
function audit(body: unknown) {
  expect(keysOf(body).filter((k) => FORBIDDEN_KEYS.includes(k))).toEqual([]);
  // El 400 de forbidNonWhitelisted repite el nombre de la propiedad que envió el cliente
  const text = JSON.stringify(body ?? '').replace(/property \w+ should not exist/g, '');
  expect(text).not.toContain(CLINIC_A.id);
  expect(text).not.toContain(CLINIC_B.id);
  expect(text).not.toMatch(/postgres|\brelation\b|syntax error|duplicate key|violates|\bconstraint\b|failed query|select /i);
  expect(text).not.toMatch(/\bat .+\.(t|j)s:\d+/);
  expect(text).not.toMatch(/clinic_id|created_by|professional_|schedule_|chairs_|btree|gist/);
}

function tokenOf(app: AppOf, u: FixtureUser): string {
  return app().get(JwtService).sign({ sub: u.id, cid: u.clinicId, role: u.role });
}

async function send(app: AppOf, token: string | null, [method, path, body]: Req): Promise<request.Response> {
  let r = request(app().getHttpServer())[method](path);
  if (token !== null) r = r.set('Authorization', `Bearer ${token}`);
  const res = await (body === undefined ? r : r.send(body));
  audit(res.body);
  return res;
}

/** Envía, revisa y exige el status; devuelve el cuerpo */
async function hit(app: AppOf, u: FixtureUser, req: Req, status: number): Promise<any> {
  const res = await send(app, tokenOf(app, u), req);
  const at = `${u.role} ${req[0]} ${req[1].slice(0, 160)}`;
  expect({ at, status: res.status, message: res.status === status ? null : res.body })
    .toEqual({ at, status, message: null });
  return res.body;
}

const as = (app: AppOf, u: FixtureUser) => ({
  get: (path: string, status = 200) => hit(app, u, ['get', path], status),
  post: (path: string, body: Body, status = 201) => hit(app, u, ['post', path, body], status),
  patch: (path: string, body?: Body, status = 200) => hit(app, u, ['patch', path, body], status),
  put: (path: string, body: Body, status = 200) => hit(app, u, ['put', path, body], status),
  del: (path: string, status = 204) => hit(app, u, ['delete', path], status),
  /** Sin exigir status: para requests simultáneos */
  raw: (...req: Req) => send(app, tokenOf(app, u), req),
});

const ROLES: [FixtureRole, FixtureUser][] = [
  ['admin', USERS.aAdmin],
  ['dentist', USERS.aDentist1],
  ['reception', USERS.aReception],
  ['assistant', USERS.aRoleChange],
];
const NON_ADMINS = ROLES.slice(1);
const D1 = USERS.aDentist1;
const D2 = USERS.aDentist2;

const chairsOf = (branchId: string) => `/branches/${branchId}/chairs`;
const idsOf = (list: unknown) => (list as Row[]).map((x) => x.id);
const statusesOf = (all: request.Response[]) => all.map((r) => r.status).sort((x, y) => x - y);

let seq = 0;
const uniqueName = (tag: string) => `QA ${tag} ${String(++seq).padStart(4, '0')}`;

const newBranch = (app: AppOf, u: FixtureUser): Promise<Row> =>
  as(app, u).post('/branches', { name: uniqueName('Sucursal') });
const newChair = (app: AppOf, u: FixtureUser, branchId: string, over: Body = {}): Promise<Row> =>
  as(app, u).post(chairsOf(branchId), { name: uniqueName('Sillón'), ...over });

const schedule = (over: Body = {}): Body =>
  ({ branchId: MAIN_A.id, professionalId: D1.id, weekday: 1, startTime: '09:00', endTime: '13:00', ...over });
const newSchedule = (app: AppOf, u: FixtureUser, over: Body = {}): Promise<Row> =>
  as(app, u).post('/schedules', schedule(over));

/** Lunes 2 de marzo de 2026, de 10:00 a 11:00 en Santiago (UTC-3) */
const block = (over: Body = {}): Body => ({
  branchId: MAIN_A.id, startsAt: '2026-03-02T10:00:00-03:00', endsAt: '2026-03-02T11:00:00-03:00',
  reason: 'QA motivo', ...over,
});
const newBlock = (app: AppOf, u: FixtureUser, over: Body = {}): Promise<Row> =>
  as(app, u).post('/schedule-blocks', block(over));
const blocksPath = (over: Record<string, string> = {}) =>
  `/schedule-blocks?${new URLSearchParams({ branchId: MAIN_A.id, from: '2026-03-02', to: '2026-03-08', ...over }).toString()}`;
const availabilityPath = (over: Record<string, string> = {}) =>
  `/availability?${new URLSearchParams({
    branchId: MAIN_A.id, professionalId: D1.id, from: '2026-03-02', to: '2026-03-02', ...over,
  }).toString()}`;

/** Franjas como [inicio, fin] sin segundos */
const windowsOf = (body: { windows: { startsAt: string; endsAt: string }[] }) =>
  body.windows.map((w) => [w.startsAt.slice(0, 16), w.endsAt.slice(0, 16)]);

async function expectUnchanged(clinicId: string, fn: () => Promise<unknown>) {
  const before = await readSchedulingRows(clinicId);
  await fn();
  expect(await readSchedulingRows(clinicId)).toEqual(before);
}

// ---------------------------------------------------------------------------
// Siembra. Primero: mira lo que dejó el trigger al crear las sucursales en globalSetup.
// ---------------------------------------------------------------------------

describe('Agenda (e2e) - siembra del sillón', () => {
  const app = useApp({ reset: false });

  it.each([['A', USERS.aAdmin, MAIN_A], ['B', USERS.bAdmin, MAIN_B]] as const)(
    'Casa matriz de %s: nace con un único "Sillón 1"', async (_n, admin, main) => {
      expect(await as(app, admin).get(chairsOf(main.id))).toEqual([{
        id: expect.stringMatching(UUID_RE), branchId: main.id, name: 'Sillón 1', sortOrder: 10, isActive: true,
        createdAt: expect.stringMatching(ISO_RE), updatedAt: expect.stringMatching(ISO_RE),
      }]);
    },
  );

  it('una sucursal creada por la API nace con "Sillón 1"', async () => {
    const branch = await newBranch(app, USERS.aAdmin);
    const list = await as(app, USERS.aAdmin).get(chairsOf(branch.id));
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ name: 'Sillón 1', branchId: branch.id, isActive: true });
  });
});

// ---------------------------------------------------------------------------
// Autenticación y roles
// ---------------------------------------------------------------------------

describe('Agenda (e2e) - autenticación y roles', () => {
  const app = useApp();
  let chair: Row;
  let sched: Row;
  let blocked: Row;

  beforeAll(async () => {
    chair = await newChair(app, USERS.aAdmin, MAIN_A.id);
    sched = await newSchedule(app, USERS.aAdmin);
    blocked = await newBlock(app, USERS.aAdmin);
  });

  const reads = (): Req[] => [
    ['get', chairsOf(MAIN_A.id)],
    ['get', `/schedules?branchId=${MAIN_A.id}`],
    ['get', blocksPath()],
    ['get', availabilityPath()],
    ['get', '/members'],
  ];
  /** Con body válido: si el guard fallara, pasarían */
  const adminOnly = (): Req[] => [
    ['post', chairsOf(MAIN_A.id), { name: 'QA No autorizado' }],
    ['patch', `${chairsOf(MAIN_A.id)}/${chair.id}`, { name: 'QA No autorizado' }],
    ['patch', `${chairsOf(MAIN_A.id)}/${chair.id}/archive`],
    ['patch', `${chairsOf(MAIN_A.id)}/${chair.id}/unarchive`],
    ['post', '/schedules', schedule({ weekday: 5 })],
    ['patch', `/schedules/${sched.id}`, { weekday: 5 }],
    ['patch', `/schedules/${sched.id}/archive`],
    ['patch', `/schedules/${sched.id}/unarchive`],
  ];
  const blockWrites = (): Req[] => [
    ['post', '/schedule-blocks', block()],
    ['delete', `/schedule-blocks/${blocked.id}`],
  ];

  it('sin token → 401 en todas las rutas', async () => {
    await expectUnchanged(CLINIC_A.id, async () => {
      for (const req of [...reads(), ...adminOnly(), ...blockWrites()]) {
        expect((await send(app, null, req)).status).toBe(401);
      }
    });
  });

  it.each(ROLES)('%s: puede ver todo', async (_r, u) => {
    for (const [, path] of reads()) await as(app, u).get(path);
  });

  it.each(NON_ADMINS)('%s: no cambia sillones ni horarios (403)', async (_r, u) => {
    await expectUnchanged(CLINIC_A.id, async () => {
      for (const req of adminOnly()) await hit(app, u, req, 403);
    });
  });

  it.each(ROLES.slice(2))('%s: no crea ni quita bloqueos (403)', async (_r, u) => {
    await expectUnchanged(CLINIC_A.id, async () => {
      for (const req of blockWrites()) await hit(app, u, req, 403);
    });
  });
});

// ---------------------------------------------------------------------------
// Aislamiento entre clínicas y entre sucursales
// ---------------------------------------------------------------------------

describe('Agenda (e2e) - aislamiento', () => {
  const app = useApp();
  let bChair: Row;
  let bSchedule: Row;
  let bBlock: Row;
  let other: Row; // sucursal de A que solo ve el admin
  let otherChair: Row;
  let otherSchedule: Row;
  let otherBlock: Row;

  beforeAll(async () => {
    const b = { branchId: MAIN_B.id };
    bChair = await newChair(app, USERS.bAdmin, MAIN_B.id);
    bSchedule = await newSchedule(app, USERS.bAdmin, { ...b, professionalId: USERS.bDentist.id });
    bBlock = await newBlock(app, USERS.bAdmin, b);
    other = await newBranch(app, USERS.aAdmin);
    otherChair = await newChair(app, USERS.aAdmin, other.id);
    otherSchedule = await newSchedule(app, USERS.aAdmin, { branchId: other.id, professionalId: USERS.aAdmin.id });
    otherBlock = await newBlock(app, USERS.aAdmin, { branchId: other.id });
  });

  it('admin de A sobre recursos de B → 404, igual que un id inexistente, y B no cambia', async () => {
    const attempts: [string, (id: string) => Req][] = [
      [MAIN_B.id, (id) => ['get', chairsOf(id)]],
      [MAIN_B.id, (id) => ['post', chairsOf(id), { name: 'QA intruso' }]],
      [bChair.id, (id) => ['patch', `${chairsOf(MAIN_A.id)}/${id}`, { name: 'QA intruso' }]],
      [bChair.id, (id) => ['patch', `${chairsOf(MAIN_A.id)}/${id}/archive`]],
      [bChair.id, (id) => ['patch', `${chairsOf(MAIN_B.id)}/${id}/archive`]],
      [MAIN_B.id, (id) => ['get', `/schedules?branchId=${id}`]],
      [MAIN_B.id, (id) => ['post', '/schedules', schedule({ branchId: id })]],
      [USERS.bDentist.id, (id) => ['post', '/schedules', schedule({ professionalId: id })]],
      [bSchedule.id, (id) => ['patch', `/schedules/${id}`, { weekday: 2 }]],
      [bSchedule.id, (id) => ['patch', `/schedules/${id}/archive`]],
      [bSchedule.id, (id) => ['patch', `/schedules/${id}/unarchive`]],
      [MAIN_B.id, (id) => ['get', blocksPath({ branchId: id })]],
      [MAIN_B.id, (id) => ['post', '/schedule-blocks', block({ branchId: id })]],
      [USERS.bDentist.id, (id) => ['post', '/schedule-blocks', block({ professionalId: id })]],
      [bChair.id, (id) => ['post', '/schedule-blocks', block({ chairId: id })]],
      [bBlock.id, (id) => ['delete', `/schedule-blocks/${id}`]],
      [MAIN_B.id, (id) => ['get', availabilityPath({ branchId: id })]],
      [USERS.bDentist.id, (id) => ['get', availabilityPath({ professionalId: id })]],
    ];
    await expectUnchanged(CLINIC_B.id, async () => {
      await expectUnchanged(CLINIC_A.id, async () => {
        for (const [id, req] of attempts) {
          expect(await hit(app, USERS.aAdmin, req(id), 404)).toEqual(await hit(app, USERS.aAdmin, req(GHOST), 404));
        }
      });
    });
  });

  it('los listados de A nunca traen datos de B', async () => {
    const admin = as(app, USERS.aAdmin);
    const text = JSON.stringify([
      await admin.get(chairsOf(MAIN_A.id)), await admin.get(`/schedules?branchId=${MAIN_A.id}`),
      await admin.get(blocksPath()), await admin.get('/members'),
      // Filtrar por un profesional de B no trae nada suyo
      await admin.get(`/schedules?branchId=${MAIN_A.id}&professionalId=${USERS.bDentist.id}`),
    ]);
    for (const secret of [bChair.id, bSchedule.id, bBlock.id, MAIN_B.id, USERS.bDentist.id, USERS.bDentist.fullName]) {
      expect(text).not.toContain(secret);
    }
  });

  it.each(NON_ADMINS)('%s: una sucursal no asignada → 404 en toda lectura', async (_r, u) => {
    const user = as(app, u);
    await user.get(chairsOf(other.id), 404);
    await user.get(`/schedules?branchId=${other.id}`, 404);
    await user.get(blocksPath({ branchId: other.id }), 404);
    await user.get(availabilityPath({ branchId: other.id }), 404);
  });

  it('dentist: no crea ni quita bloqueos en una sucursal no asignada (404)', async () => {
    await as(app, D1).post('/schedule-blocks', block({ branchId: other.id }), 404);
    await as(app, D1).del(`/schedule-blocks/${otherBlock.id}`, 404);
  });

  it('el sillón de otra sucursal de la misma clínica → 404 por esta', async () => {
    const admin = as(app, USERS.aAdmin);
    await admin.patch(`${chairsOf(MAIN_A.id)}/${otherChair.id}`, { name: 'QA cruzado' }, 404);
    await admin.post('/schedule-blocks', block({ chairId: otherChair.id }), 404);
  });

  it('sucursal archivada → 404 también para el admin, y vuelve al desarchivarla', async () => {
    const admin = as(app, USERS.aAdmin);
    await admin.patch(`/branches/${other.id}/archive`);
    await admin.get(chairsOf(other.id), 404);
    await admin.patch(`/schedules/${otherSchedule.id}`, { weekday: 3 }, 404);
    await admin.del(`/schedule-blocks/${otherBlock.id}`, 404);
    await admin.patch(`/branches/${other.id}/unarchive`);
    expect(idsOf(await admin.get(chairsOf(other.id)))).toContain(otherChair.id);
  });
});

// ---------------------------------------------------------------------------
// Sillones
// ---------------------------------------------------------------------------

describe('Agenda (e2e) - sillones', () => {
  const app = useApp();
  let branch: Row;
  let first: Row;

  beforeEach(async () => {
    branch = await newBranch(app, USERS.aAdmin);
    [first] = await as(app, USERS.aAdmin).get(chairsOf(branch.id));
  });

  it('crear, editar y ordenar', async () => {
    const admin = as(app, USERS.aAdmin);
    const second = await admin.post(chairsOf(branch.id), { name: '  Box 2  ' });
    expect(second).toMatchObject({ name: 'Box 2', sortOrder: 20, isActive: true, branchId: branch.id });
    const edited = await admin.patch(`${chairsOf(branch.id)}/${second.id}`, { name: 'Box A', sortOrder: 1 });
    expect(edited).toMatchObject({ id: second.id, name: 'Box A', sortOrder: 1 });
    expect(idsOf(await admin.get(chairsOf(branch.id)))).toEqual([second.id, first.id]);
    await admin.patch(`${chairsOf(branch.id)}/${second.id}`, {}, 400);
  });

  it('nombre repetido entre activos → 409 (sin distinguir mayúsculas); en otra sucursal, no', async () => {
    const admin = as(app, USERS.aAdmin);
    await admin.post(chairsOf(branch.id), { name: 'SILLÓN 1' }, 409);
    const second = await newChair(app, USERS.aAdmin, branch.id);
    await admin.patch(`${chairsOf(branch.id)}/${second.id}`, { name: 'sillón 1' }, 409);
    // Archivado libera el nombre, y desarchivarlo choca
    await admin.patch(`${chairsOf(branch.id)}/${first.id}/archive`);
    await admin.patch(`${chairsOf(branch.id)}/${second.id}`, { name: 'Sillón 1' });
    await admin.patch(`${chairsOf(branch.id)}/${first.id}/unarchive`, undefined, 409);
  });

  it('archivar es idempotente; el último activo no se archiva (409)', async () => {
    const admin = as(app, USERS.aAdmin);
    await admin.patch(`${chairsOf(branch.id)}/${first.id}/archive`, undefined, 409);
    const second = await newChair(app, USERS.aAdmin, branch.id);
    const archived = await admin.patch(`${chairsOf(branch.id)}/${first.id}/archive`);
    expect(await admin.patch(`${chairsOf(branch.id)}/${first.id}/archive`)).toEqual(archived);
    expect(idsOf(await admin.get(chairsOf(branch.id)))).toEqual([second.id]);
    expect(idsOf(await admin.get(`${chairsOf(branch.id)}?archived=true`))).toEqual([first.id]);
  });

  it('archivar todos a la vez: siempre queda uno activo', async () => {
    const admin = as(app, USERS.aAdmin);
    const all = [first, ...await Promise.all([1, 2, 3].map(() => newChair(app, USERS.aAdmin, branch.id)))];
    const res = await Promise.all(all.map((c) => admin.raw('patch', `${chairsOf(branch.id)}/${c.id}/archive`)));
    expect(statusesOf(res)).toEqual([200, 200, 200, 409]);
    expect(await admin.get(chairsOf(branch.id))).toHaveLength(1);
  });
});

// ---------------------------------------------------------------------------
// Horarios
// ---------------------------------------------------------------------------

describe('Agenda (e2e) - horarios', () => {
  const app = useApp();
  beforeEach(resetScheduling);

  it('crear: forma exacta, intervalo 15 por defecto y varios tramos contiguos', async () => {
    const morning = await newSchedule(app, USERS.aAdmin);
    expect(morning).toEqual({
      id: expect.stringMatching(UUID_RE), branchId: MAIN_A.id, professionalId: D1.id, weekday: 1,
      startTime: '09:00', endTime: '13:00', slotMinutes: 15, isActive: true,
      createdAt: expect.stringMatching(ISO_RE), updatedAt: expect.stringMatching(ISO_RE),
    });
    const afternoon = await newSchedule(app, USERS.aAdmin, { startTime: '13:00', endTime: '18:00', slotMinutes: 30 });
    expect(await as(app, D1).get(`/schedules?branchId=${MAIN_A.id}&professionalId=${D1.id}`))
      .toEqual([morning, afternoon]);
  });

  it('tramo que se cruza → 409 al crear, editar y desarchivar', async () => {
    const admin = as(app, USERS.aAdmin);
    const first = await newSchedule(app, USERS.aAdmin);
    for (const over of [
      {}, { startTime: '12:45', endTime: '15:00' }, { startTime: '08:00', endTime: '09:15' },
      { startTime: '10:00', endTime: '11:00' }, { startTime: '08:00', endTime: '20:00' },
    ]) await admin.post('/schedules', schedule(over), 409);

    const later = await newSchedule(app, USERS.aAdmin, { startTime: '15:00', endTime: '18:00' });
    await admin.patch(`/schedules/${later.id}`, { startTime: '12:00' }, 409);
    await admin.patch(`/schedules/${first.id}/archive`);
    await admin.patch(`/schedules/${later.id}`, { startTime: '12:00' });
    await admin.patch(`/schedules/${first.id}/unarchive`, undefined, 409);
  });

  it('no hay cruce con otro día, otro profesional ni otra sucursal', async () => {
    const other = await newBranch(app, USERS.aAdmin);
    await as(app, USERS.aAdmin).put(`/members/${D1.id}/branches`, { branchIds: [MAIN_A.id, other.id] });
    await newSchedule(app, USERS.aAdmin);
    await newSchedule(app, USERS.aAdmin, { weekday: 2 });
    await newSchedule(app, USERS.aAdmin, { professionalId: D2.id });
    await newSchedule(app, USERS.aAdmin, { branchId: other.id });
  });

  it('tramos iguales simultáneos: uno gana y el resto 409, nunca 500', async () => {
    for (let weekday = 1; weekday <= 5; weekday++) {
      const res = await Promise.all(
        Array.from({ length: 8 }, () => as(app, USERS.aAdmin).raw('post', '/schedules', schedule({ weekday }))),
      );
      expect(statusesOf(res)).toEqual([201, ...Array(7).fill(409)]);
    }
  });

  it('solo dentist o admin activos (404) y con acceso a la sucursal (409)', async () => {
    const admin = as(app, USERS.aAdmin);
    await admin.post('/schedules', schedule({ professionalId: USERS.aReception.id }), 404);
    await admin.post('/schedules', schedule({ professionalId: USERS.aRoleChange.id }), 404);
    const other = await newBranch(app, USERS.aAdmin);
    await admin.post('/schedules', schedule({ branchId: other.id }), 409);
    await newSchedule(app, USERS.aAdmin, { branchId: other.id, professionalId: USERS.aAdmin.id });
    await setMembershipActive(D2.id, false);
    await admin.post('/schedules', schedule({ professionalId: D2.id }), 404);
    await setMembershipActive(D2.id, true);
  });

  it.each([
    ['fin igual al inicio', { endTime: '09:00' }],
    ['fin anterior', { endTime: '08:00' }],
    ['24:00', { endTime: '24:00' }],
    ['con segundos', { startTime: '09:00:00' }],
    ['día 0', { weekday: 0 }],
    ['día 8', { weekday: 8 }],
    ['intervalo 4', { slotMinutes: 4 }],
    ['intervalo 121', { slotMinutes: 121 }],
    ['intervalo que no cabe', { endTime: '09:10' }],
    ['isActive', { isActive: false }],
    ['clinicId', { clinicId: CLINIC_B.id }],
  ])('%s → 400, al crear y al editar', async (_l, over) => {
    const existing = await newSchedule(app, USERS.aAdmin);
    await expectUnchanged(CLINIC_A.id, async () => {
      await as(app, USERS.aAdmin).post('/schedules', schedule(over), 400);
      await as(app, USERS.aAdmin).patch(`/schedules/${existing.id}`, over, 400);
    });
  });

  it('editar: solo lo enviado; branchId y professionalId son inmutables; archivar es idempotente', async () => {
    const admin = as(app, USERS.aAdmin);
    const s = await newSchedule(app, USERS.aAdmin);
    expect(await admin.patch(`/schedules/${s.id}`, { endTime: '14:00' }))
      .toEqual({ ...s, endTime: '14:00', updatedAt: expect.stringMatching(ISO_RE) });
    await admin.patch(`/schedules/${s.id}`, { professionalId: D2.id }, 400);
    await admin.patch(`/schedules/${s.id}`, { branchId: MAIN_A.id }, 400);
    await admin.patch(`/schedules/${s.id}`, {}, 400);
    const archived = await admin.patch(`/schedules/${s.id}/archive`);
    expect(await admin.patch(`/schedules/${s.id}/archive`)).toEqual(archived);
    expect(await admin.get(`/schedules?branchId=${MAIN_A.id}`)).toEqual([]);
    expect(idsOf(await admin.get(`/schedules?branchId=${MAIN_A.id}&archived=true`))).toEqual([s.id]);
    await admin.get('/schedules', 400);
  });
});

// ---------------------------------------------------------------------------
// Bloqueos
// ---------------------------------------------------------------------------

describe('Agenda (e2e) - bloqueos', () => {
  const app = useApp();
  let chairId: string;
  beforeEach(async () => {
    await resetScheduling();
    chairId = (await as(app, USERS.aAdmin).get(chairsOf(MAIN_A.id)))[0].id;
  });

  it('admin: de sucursal, de sillón y de profesional; no los dos últimos a la vez', async () => {
    expect(await newBlock(app, USERS.aAdmin)).toEqual({
      id: expect.stringMatching(UUID_RE), branchId: MAIN_A.id,
      startsAt: '2026-03-02T13:00:00.000Z', endsAt: '2026-03-02T14:00:00.000Z',
      reason: 'QA motivo', professionalId: null, chairId: null, createdAt: expect.stringMatching(ISO_RE),
    });
    expect(await newBlock(app, USERS.aAdmin, { chairId })).toMatchObject({ chairId, professionalId: null });
    expect(await newBlock(app, USERS.aAdmin, { professionalId: D1.id })).toMatchObject({ professionalId: D1.id });
    await as(app, USERS.aAdmin).post('/schedule-blocks', block({ chairId, professionalId: D1.id }), 400);
  });

  it('dentist: solo suyos; el professionalId se fuerza y chairId → 403', async () => {
    expect(await newBlock(app, D1, { professionalId: D2.id })).toMatchObject({ professionalId: D1.id });
    expect(await newBlock(app, D1)).toMatchObject({ professionalId: D1.id });
    await as(app, D1).post('/schedule-blocks', block({ chairId }), 403);
  });

  it('dentist: quita solo los que creó él mismo; el admin, cualquiera', async () => {
    const own = await newBlock(app, D1);
    const byAdmin = await newBlock(app, USERS.aAdmin, { professionalId: D1.id });
    const ofBranch = await newBlock(app, USERS.aAdmin);
    const ofOther = await newBlock(app, D2);

    for (const b of [byAdmin, ofBranch, ofOther]) await as(app, D1).del(`/schedule-blocks/${b.id}`, 403);
    await as(app, D1).del(`/schedule-blocks/${own.id}`);
    await as(app, D1).del(`/schedule-blocks/${own.id}`, 404);
    expect(idsOf(await as(app, USERS.aAdmin).get(blocksPath())).sort())
      .toEqual(idsOf([byAdmin, ofBranch, ofOther]).sort());
    for (const b of [byAdmin, ofBranch, ofOther]) await as(app, USERS.aAdmin).del(`/schedule-blocks/${b.id}`);
    expect(await as(app, USERS.aAdmin).get(blocksPath())).toEqual([]);
  });

  it('un admin bajado a dentist ya no quita el bloqueo de sucursal que creó', async () => {
    await setMemberRole(USERS.aRoleChange.id, 'admin');
    const b = await newBlock(app, USERS.aRoleChange);
    await setMemberRole(USERS.aRoleChange.id, 'dentist');
    await as(app, USERS.aRoleChange).del(`/schedule-blocks/${b.id}`, 403);
    await setMemberRole(USERS.aRoleChange.id, 'assistant');
  });

  it('quitar deja registro de quién, sin el motivo; un intento rechazado no', async () => {
    const own = await newBlock(app, D1);
    const byAdmin = await newBlock(app, USERS.aAdmin, { professionalId: D1.id });
    await as(app, D1).del(`/schedule-blocks/${byAdmin.id}`, 403);
    expect((await readSchedulingRows(CLINIC_A.id)).schedule_block_deletions).toEqual([]);

    await as(app, USERS.aAdmin).del(`/schedule-blocks/${own.id}`);
    const log = (await readSchedulingRows(CLINIC_A.id)).schedule_block_deletions;
    expect(log).toEqual([expect.objectContaining({
      clinic_id: CLINIC_A.id, block_id: own.id, branch_id: MAIN_A.id, professional_id: D1.id,
      block_created_by: D1.id, deleted_by: USERS.aAdmin.id, deleted_at: expect.any(Date),
    })]);
    expect(JSON.stringify(log)).not.toContain('QA motivo');
  });

  it('dos solicitudes simultáneas para quitar el mismo: 204 y 404, un solo registro', async () => {
    const b = await newBlock(app, USERS.aAdmin);
    const admin = as(app, USERS.aAdmin);
    const res = await Promise.all([1, 2].map(() => admin.raw('delete', `/schedule-blocks/${b.id}`)));
    expect(statusesOf(res)).toEqual([204, 404]);
    expect((await readSchedulingRows(CLINIC_A.id)).schedule_block_deletions).toHaveLength(1);
  });

  it('el motivo de un bloqueo de profesional solo lo ven él y el admin', async () => {
    const personal = await newBlock(app, USERS.aAdmin, { professionalId: D1.id, reason: 'QA reservado' });
    const general = await newBlock(app, USERS.aAdmin, { reason: 'QA feriado' });
    const seen = async (u: FixtureUser) => {
      const list = (await as(app, u).get(blocksPath())) as Row[];
      return [personal, general].map((b) => list.find((x) => x.id === b.id)?.reason);
    };
    for (const u of [USERS.aAdmin, D1]) expect(await seen(u)).toEqual(['QA reservado', 'QA feriado']);
    for (const u of [D2, USERS.aReception, USERS.aRoleChange]) expect(await seen(u)).toEqual([null, 'QA feriado']);
  });

  it('listar: rango en días locales con ambos extremos, y filtro por profesional', async () => {
    const at = (startsAt: string, endsAt: string, over: Body = {}) =>
      newBlock(app, USERS.aAdmin, { startsAt, endsAt, ...over });
    // Límites del 2 al 3 de marzo en Santiago: [02 03:00Z, 04 03:00Z)
    await at('2026-03-01T20:00Z', '2026-03-02T03:00Z'); // termina justo antes
    await at('2026-03-04T03:00Z', '2026-03-04T04:00Z'); // empieza justo después
    const inside = [
      await at('2026-03-01T20:00Z', '2026-03-02T03:01Z'),
      await at('2026-03-02T15:00Z', '2026-03-02T16:00Z', { chairId }),
      await at('2026-03-03T15:00Z', '2026-03-03T16:00Z', { professionalId: D1.id }),
      await at('2026-03-04T02:59Z', '2026-03-04T05:00Z', { professionalId: D2.id }),
    ];
    const range = { from: '2026-03-02', to: '2026-03-03' };
    expect(idsOf(await as(app, USERS.aAdmin).get(blocksPath(range)))).toEqual(idsOf(inside));
    expect(idsOf(await as(app, USERS.aAdmin).get(blocksPath({ ...range, professionalId: D1.id }))))
      .toEqual(idsOf(inside.slice(0, 3)));
  });

  it.each([
    ['sin zona', { startsAt: '2026-03-02T10:00' }],
    ['fin igual al inicio', { endsAt: '2026-03-02T10:00:00-03:00' }],
    ['más de 366 días', { endsAt: '2027-03-04T10:00:00-03:00' }],
    ['año fuera de rango', { endsAt: '9999-03-04T10:00:00Z' }],
    ['motivo vacío', { reason: '  ' }],
    ['motivo de 201', { reason: 'a'.repeat(201) }],
    ['motivo con NUL', { reason: `a${String.fromCodePoint(0)}b` }],
    ['createdBy', { createdBy: D2.id }],
  ])('crear, %s → 400 y no crea nada', async (_l, over) => {
    await expectUnchanged(CLINIC_A.id, () => as(app, USERS.aAdmin).post('/schedule-blocks', block(over), 400));
  });

  it('consultas inválidas → 400; no hay edición (404)', async () => {
    const admin = as(app, USERS.aAdmin);
    await admin.get(blocksPath({ from: '2026-03-09' }), 400);
    await admin.get(blocksPath({ from: '2026-02-30' }), 400);
    await admin.get(blocksPath({ to: '2027-03-03' }), 400);
    await admin.get('/schedule-blocks', 400);
    const b = await newBlock(app, USERS.aAdmin);
    await admin.patch(`/schedule-blocks/${b.id}`, { reason: 'x' }, 404);
  });
});

// ---------------------------------------------------------------------------
// Disponibilidad
// ---------------------------------------------------------------------------

describe('Agenda (e2e) - disponibilidad', () => {
  const app = useApp();
  let chairId: string;
  const FULL = [['2026-03-02T12:00', '2026-03-02T16:00']];
  const SPLIT = [['2026-03-02T12:00', '2026-03-02T13:00'], ['2026-03-02T14:00', '2026-03-02T16:00']];
  const available = async (over: Record<string, string> = {}) =>
    windowsOf(await as(app, USERS.aReception).get(availabilityPath(over)));

  beforeEach(async () => {
    await resetScheduling();
    chairId = (await as(app, USERS.aAdmin).get(chairsOf(MAIN_A.id)))[0].id;
    await newSchedule(app, USERS.aAdmin);
  });

  it('sin bloqueos: el horario, en ISO, con intervalo y zona', async () => {
    expect(await as(app, USERS.aReception).get(availabilityPath())).toEqual({
      timezone: 'America/Santiago',
      windows: [{ startsAt: '2026-03-02T12:00:00.000Z', endsAt: '2026-03-02T16:00:00.000Z', slotMinutes: 15 }],
    });
    expect(await available({ from: '2026-03-03', to: '2026-03-08' })).toEqual([]);
  });

  it('bloqueo de sucursal y del profesional restan; el de otro profesional, no', async () => {
    await newBlock(app, D2);
    expect(await available()).toEqual(FULL);
    const own = await newBlock(app, D1);
    expect(await available()).toEqual(SPLIT);
    await as(app, D1).del(`/schedule-blocks/${own.id}`);
    expect(await available()).toEqual(FULL);
    await newBlock(app, USERS.aAdmin);
    expect(await available()).toEqual(SPLIT);
  });

  it('bloqueo de sillón: resta si es el único; con otro libre, no', async () => {
    await newBlock(app, USERS.aAdmin, { chairId });
    expect(await available()).toEqual(SPLIT);
    const second = await newChair(app, USERS.aAdmin, MAIN_A.id);
    expect(await available()).toEqual(FULL);
    await newBlock(app, USERS.aAdmin, { chairId: second.id });
    expect(await available()).toEqual(SPLIT);
  });

  it('cambios de hora de abril y septiembre: la hora local se mantiene', async () => {
    expect(await available({ from: '2026-03-30', to: '2026-04-06' })).toEqual([
      ['2026-03-30T12:00', '2026-03-30T16:00'], ['2026-04-06T13:00', '2026-04-06T17:00'],
    ]);
    expect(await available({ from: '2026-08-31', to: '2026-09-07' })).toEqual([
      ['2026-08-31T13:00', '2026-08-31T17:00'], ['2026-09-07T12:00', '2026-09-07T16:00'],
    ]);
  });

  it('usa la zona de la clínica', async () => {
    await setClinicTimezone(CLINIC_A.id, 'Pacific/Easter');
    expect(await available()).toEqual([['2026-03-02T14:00', '2026-03-02T18:00']]);
    await restoreFixtureState();
  });

  it('un horario archivado no cuenta', async () => {
    const [s] = await as(app, USERS.aAdmin).get(`/schedules?branchId=${MAIN_A.id}`);
    await as(app, USERS.aAdmin).patch(`/schedules/${s.id}/archive`);
    expect(await available()).toEqual([]);
  });

  it.each([
    ['inactivo en la clínica', () => setMembershipActive(D1.id, false)],
    ['usuario desactivado', () => setUserActive(D1.id, false)],
    ['cambió a recepción', () => setMemberRole(D1.id, 'reception')],
    ['perdió la sucursal', () => as(app, USERS.aAdmin).put(`/members/${D1.id}/branches`, { branchIds: [] })],
  ])('profesional %s → sin franjas', async (_l, change) => {
    await change();
    expect(await available()).toEqual([]);
    await restoreFixtureState();
    expect(await available()).toEqual(FULL);
  });

  it('consultas inválidas → 400; 31 días es el máximo', async () => {
    const reception = as(app, USERS.aReception);
    await reception.get(availabilityPath({ from: '2026-03-01', to: '2026-03-31' }));
    await reception.get(availabilityPath({ from: '2026-03-01', to: '2026-04-01' }), 400);
    await reception.get(availabilityPath({ from: '2026-03-03' }), 400);
    await reception.get(availabilityPath({ from: 'hoy' }), 400);
    await reception.get(availabilityPath({ professionalId: 'x' }), 400);
    await reception.get(`/availability?branchId=${MAIN_A.id}`, 400);
  });
});

// ---------------------------------------------------------------------------
// GET /members
// ---------------------------------------------------------------------------

describe('Agenda (e2e) - GET /members', () => {
  const app = useApp();
  const session = (b: { id: string; name: string }, isMain: boolean) => ({ id: b.id, name: b.name, isMain });

  it.each(ROLES)('%s: los 6 miembros activos de su clínica, por nombre, con la forma exacta', async (_r, u) => {
    const members = await as(app, u).get('/members');
    const ofA = Object.values(USERS).filter((x) => x.clinicId === CLINIC_A.id);
    expect(members).toHaveLength(6);
    expect(members).toEqual(expect.arrayContaining(ofA.map((x) => ({
      userId: x.id, fullName: x.fullName, role: x.role, branches: [session(MAIN_A, true)],
    }))));
  });

  it('un admin tiene todas las activas; los demás, solo las asignadas; nunca una archivada', async () => {
    const admin = as(app, USERS.aAdmin);
    const second = await newBranch(app, USERS.aAdmin);
    const archived = await newBranch(app, USERS.aAdmin);
    await admin.put(`/members/${D1.id}/branches`, { branchIds: [second.id, archived.id] });
    await admin.patch(`/branches/${archived.id}/archive`);
    const members = (await admin.get('/members')) as { userId: string; branches: Row[] }[];
    const branchesOf = (id: string) => members.find((m) => m.userId === id)?.branches;
    expect(branchesOf(USERS.aAdmin.id)).toEqual([session(MAIN_A, true), session(second as any, false)]);
    expect(branchesOf(D1.id)).toEqual([session(second as any, false)]);
    expect(branchesOf(D2.id)).toEqual([session(MAIN_A, true)]);
  });

  it('no incluye membresías ni usuarios inactivos', async () => {
    await setMembershipActive(D1.id, false);
    await setUserActive(D2.id, false);
    const ids = ((await as(app, USERS.aAdmin).get('/members')) as { userId: string }[]).map((m) => m.userId);
    expect(ids).toHaveLength(4);
    expect(ids).not.toContain(D1.id);
    expect(ids).not.toContain(D2.id);
  });
});
