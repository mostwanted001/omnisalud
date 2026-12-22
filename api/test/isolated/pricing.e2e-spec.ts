/**
 * Prestaciones y aranceles (e2e) contra omnisalud_test, siempre a través de la API (OMNI-53).
 * Correr con: npm run test:e2e:isolated
 *
 * - La conexión del dueño (fixtures.ts) solo prepara estado que la app no puede tocar
 *   (zona horaria, membresía), repone los aranceles iniciales y lee filas para comparar.
 * - Todo request pasa por hit(): además del status, revisa que la respuesta no traiga
 *   clinicId/createdBy en ningún nivel, ids de clínica ni detalles internos.
 * - Throttler: 100 requests/min por handler, IP e instancia de la app → cada describe
 *   levanta su propia app y parte con los aranceles en estado inicial.
 * - Al terminar deja en A y B los datos que necesita rls-check.cjs (KEEP_FIXTURES=1).
 */
import { randomBytes } from 'node:crypto';
import { Test } from '@nestjs/testing';
import { ConsoleLogger, INestApplication, Logger, type LoggerService } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Pool, type PoolClient } from 'pg';
import request from 'supertest';
import { App } from 'supertest/types';
import { AppModule } from '../../src/app.module';
import { configureApp } from '../../src/app.setup';
import { AllExceptionsFilter } from '../../src/common/all-exceptions.filter';
import { DatabaseService } from '../../src/db/database.service';
import {
  PRICE_CLP_MAX, SERVICE_CATEGORY_MAX_SORT_ORDER, SERVICE_LIMITS, SERVICE_MAX_DURATION_MIN,
  SERVICE_SEARCH_MAX_LENGTH, VR_UNITS_MAX, VR_VALUE_CLP_MAX,
} from '../../../shared/src/services';
import {
  CLINIC_A, CLINIC_B, USERS, type FixtureRole, type FixtureUser,
  readPricingRows, resetPricing, restoreFixtureState, seedPricingSample, setClinicTimezone,
  setMembershipActive, withAppQueryKilled,
} from './fixtures';

// ---------------------------------------------------------------------------
// Infraestructura
// ---------------------------------------------------------------------------

type AppOf = () => INestApplication<App>;
type Method = 'get' | 'post' | 'patch' | 'put' | 'delete';
type Body = Record<string, unknown>;
type Req = [method: Method, path: string, body?: Body];

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
/** UUID válido que no existe en ninguna tabla */
const GHOST = '9f1c2b3a-4d5e-4f60-8a7b-0c1d2e3f4a5b';
const ghosts = (n: number) =>
  Array.from({ length: n }, (_, i) => `9f1c2b3a-4d5e-4f60-8a7b-${String(i).padStart(12, '0')}`);

async function createApp(logger: LoggerService | false = false): Promise<INestApplication<App>> {
  const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
  const app = moduleRef.createNestApplication<INestApplication<App>>({ logger });
  configureApp(app);
  await app.init();
  return app;
}

/** App propia para el describe, con los aranceles de A y B en estado inicial */
function useApp({ reset = true } = {}): AppOf {
  let app: INestApplication<App>;
  beforeAll(async () => {
    if (reset) await resetPricing();
    app = await createApp();
  });
  afterAll(async () => {
    await app?.close();
    await restoreFixtureState();
  });
  return () => app;
}

afterAll(async () => {
  await resetPricing();
  await seedPricingSample();
});

const FORBIDDEN_KEYS = ['clinicId', 'clinic_id', 'createdBy', 'created_by'];

/** Todas las claves de un JSON, a cualquier profundidad */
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
  expect(text).not.toMatch(/clinic_id|created_by|price_list|service_categor|services_[a-z]/);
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
  const at = `${u.role} ${req[0]} ${req[1].slice(0, 120)}`;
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

let seq = 0;
const uniqueName = (tag = 'Dato') => `QA ${tag} ${String(++seq).padStart(4, '0')}`;
const fixed = (priceClp: number): Body => ({ pricingMode: 'fixed', priceClp });
const vr = (vrUnits: number): Body => ({ pricingMode: 'vr', vrUnits });

interface Named { id: string; name: string; [k: string]: unknown }

/** Crean por la API (exigen 201) */
const newCategory = (app: AppOf, u: FixtureUser, over: Body = {}): Promise<Named> =>
  as(app, u).post('/service-categories', { name: uniqueName('Categoría'), ...over });
const newService = (app: AppOf, u: FixtureUser, categoryId: string, over: Body = {}): Promise<Named> =>
  as(app, u).post('/services', { name: uniqueName('Prestación'), kind: 'clinical', categoryId, ...over });
const newList = (app: AppOf, u: FixtureUser, over: Body = {}): Promise<Named> =>
  as(app, u).post('/price-lists', { name: uniqueName('Arancel'), ...over });

/** Arancel por defecto de la clínica del usuario */
async function clinicDefault(app: AppOf, u: FixtureUser): Promise<Named> {
  const lists = (await as(app, u).get('/price-lists')) as Named[];
  const found = lists.filter((l) => l.isDefault && l.professionalId === null);
  expect(found).toHaveLength(1);
  return found[0];
}

const idsOf = (list: unknown) => (list as { id: string }[]).map((x) => x.id);
/** Status de respuestas simultáneas, ordenados: no importa cuál ganó */
const statusesOf = (all: request.Response[]) => all.map((r) => r.status).sort((x, y) => x - y);

async function expectUnchanged(clinicId: string, fn: () => Promise<unknown>) {
  const before = await readPricingRows(clinicId);
  await fn();
  expect(await readPricingRows(clinicId)).toEqual(before);
}

const ROLES: [FixtureRole, FixtureUser][] = [
  ['admin', USERS.aAdmin],
  ['dentist', USERS.aDentist1],
  ['reception', USERS.aReception],
  ['assistant', USERS.aRoleChange],
];

const cp = String.fromCodePoint;
/** Corazón + selector de variación: se ve como uno, pero Postgres cuenta 2 caracteres */
const HEART = cp(0x2764, 0xfe0f);

/** Textos que deben dar 400 y nunca llegar a la base */
const badTexts = (max: number): [string, string][] => [
  ['salto de línea', `QA${cp(10)}x`],
  ['NUL', `QA${cp(0)}x`],
  ['DEL', `QA${cp(0x7f)}x`],
  ['control C1', `QA${cp(0x85)}x`],
  // Al menos 100, y siempre sobre el límite contado como Postgres
  ['emojis con selector de variación', HEART.repeat(Math.max(100, Math.floor(max / 2) + 1))],
  [`${max + 1} caracteres`, 'a'.repeat(max + 1)],
];

// ---------------------------------------------------------------------------
// Siembra. Debe ir primero: mira lo que dejó el trigger al crear las clínicas en
// globalSetup, antes de cualquier resetPricing().
// ---------------------------------------------------------------------------

describe('Aranceles (e2e) - siembra de una clínica nueva', () => {
  const app = useApp({ reset: false });

  it.each([['A', USERS.aAdmin], ['B', USERS.bAdmin]])(
    'clínica %s: 15 categorías en orden y un solo arancel, por defecto, "Arancel base"', async (_n, admin) => {
      const categories = await as(app, admin).get('/service-categories');
      expect(categories.map((c: Named) => c.name)).toEqual([
        'Diagnóstico y general', 'Cirugía', 'Odontopediatría', 'Operatoria', 'Periodoncia', 'Endodoncia',
        'Ortodoncia', 'Implantología', 'Prótesis y rehabilitación', 'Radiología', 'Prevención e higiene',
        'TTM y dolor orofacial', 'Estética dental', 'Estética facial', 'Laboratorio',
      ]);
      expect(await as(app, admin).get('/service-categories?archived=true')).toEqual([]);
      expect(await as(app, admin).get('/price-lists')).toEqual([{
        id: expect.stringMatching(UUID_RE), name: 'Arancel base', professionalId: null, isDefault: true,
        validFrom: null, validTo: null, vrValueClp: null, isActive: true,
        createdAt: expect.stringMatching(ISO_RE), updatedAt: expect.stringMatching(ISO_RE),
      }]);
      const rows = await readPricingRows(admin.clinicId);
      expect(rows.service_categories).toHaveLength(15);
      expect(rows.price_lists).toHaveLength(1);
      expect(rows.services).toEqual([]);
      expect(rows.price_list_items).toEqual([]);
    },
  );
});

// ---------------------------------------------------------------------------
// Autenticación y roles
// ---------------------------------------------------------------------------

describe('Aranceles (e2e) - autenticación y matriz de roles', () => {
  const app = useApp();
  let cat: Named;
  let svc: Named;
  /** Aranceles: de la clínica (no por defecto), de aDentist1 y de aDentist2 */
  let ofClinic: Named;
  let ofD1: Named;
  let ofD2: Named;

  beforeAll(async () => {
    cat = await newCategory(app, USERS.aAdmin);
    svc = await newService(app, USERS.aAdmin, cat.id);
    ofClinic = await newList(app, USERS.aAdmin);
    ofD1 = await newList(app, USERS.aDentist1);
    ofD2 = await newList(app, USERS.aDentist2);
    for (const l of [ofClinic, ofD1, ofD2]) {
      await as(app, USERS.aAdmin).put(`/price-lists/${l.id}/items/${svc.id}`, fixed(1000));
    }
  });

  type Expected = [admin: number, dentist: number, reception: number, assistant: number];
  type Row = [name: string, req: () => Req, expected: Expected];

  const listRows = (whose: string, list: () => Named, read: Expected, write: Expected): Row[] => {
    const path = () => `/price-lists/${list().id}`;
    const deleted = write.map((s) => (s === 200 ? 204 : s)) as Expected;
    return [
      [`GET /price-lists/:id ${whose}`, () => ['get', path()], read],
      [`GET /price-lists/:id/items ${whose}`, () => ['get', `${path()}/items`], read],
      [`PATCH /price-lists/:id ${whose}`, () => ['patch', path(), { name: uniqueName() }], write],
      [`PATCH /price-lists/:id/archive ${whose}`, () => ['patch', `${path()}/archive`], write],
      [`PATCH /price-lists/:id/unarchive ${whose}`, () => ['patch', `${path()}/unarchive`], write],
      [`DELETE /price-lists/:id/items/:serviceId ${whose}`, () => ['delete', `${path()}/items/${svc.id}`], deleted],
      // Después del DELETE: repone el ítem para el rol siguiente
      [`PUT /price-lists/:id/items/:serviceId ${whose}`, () => ['put', `${path()}/items/${svc.id}`, fixed(1000)], write],
    ];
  };
  const effective = (extra: string) => `/prices/effective?serviceIds=${svc.id}${extra}`;

  const rows: Row[] = [
    ['GET /service-categories', () => ['get', '/service-categories'], [200, 200, 200, 200]],
    ['GET /service-categories?archived=true', () => ['get', '/service-categories?archived=true'], [200, 200, 200, 200]],
    ['POST /service-categories', () => ['post', '/service-categories', { name: uniqueName() }], [201, 403, 403, 403]],
    ['PATCH /service-categories/:id', () => ['patch', `/service-categories/${cat.id}`, { name: uniqueName() }], [200, 403, 403, 403]],
    ['PATCH /service-categories/:id/archive', () => ['patch', `/service-categories/${cat.id}/archive`], [200, 403, 403, 403]],
    ['PATCH /service-categories/:id/unarchive', () => ['patch', `/service-categories/${cat.id}/unarchive`], [200, 403, 403, 403]],
    ['GET /services', () => ['get', '/services'], [200, 200, 200, 200]],
    ['POST /services', () => ['post', '/services', { name: uniqueName(), kind: 'clinical', categoryId: cat.id }], [201, 201, 403, 403]],
    ['PATCH /services/:id', () => ['patch', `/services/${svc.id}`, { name: uniqueName() }], [200, 403, 403, 403]],
    ['PATCH /services/:id/archive', () => ['patch', `/services/${svc.id}/archive`], [200, 403, 403, 403]],
    ['PATCH /services/:id/unarchive', () => ['patch', `/services/${svc.id}/unarchive`], [200, 403, 403, 403]],
    ['GET /price-lists', () => ['get', '/price-lists'], [200, 200, 200, 200]],
    ['GET /price-lists?professionalId= de aDentist1', () => ['get', `/price-lists?professionalId=${USERS.aDentist1.id}`], [200, 200, 200, 404]],
    ['GET /price-lists?professionalId= de aDentist2', () => ['get', `/price-lists?professionalId=${USERS.aDentist2.id}`], [200, 404, 200, 404]],
    ['POST /price-lists', () => ['post', '/price-lists', { name: uniqueName() }], [201, 201, 403, 403]],
    ...listRows('de la clínica', () => ofClinic, [200, 200, 200, 200], [200, 403, 403, 403]),
    ...listRows('de aDentist1', () => ofD1, [200, 200, 200, 404], [200, 200, 403, 403]),
    ...listRows('de aDentist2', () => ofD2, [200, 404, 200, 404], [200, 404, 403, 403]),
    ['GET /prices/effective', () => ['get', effective('')], [200, 200, 200, 200]],
    ['GET /prices/effective de aDentist1', () => ['get', effective(`&professionalId=${USERS.aDentist1.id}&priceListId=${ofD1.id}`)], [200, 200, 200, 404]],
    ['GET /prices/effective de aDentist2', () => ['get', effective(`&professionalId=${USERS.aDentist2.id}&priceListId=${ofD2.id}`)], [200, 404, 200, 404]],
  ];

  describe.each(ROLES.map(([role, user], i) => [role, user, i] as const))('%s', (_role, user, i) => {
    it.each(rows.map(([name, req, expected]) => [name, expected[i], req] as const))('%s → %i', async (_n, status, req) => {
      if (status < 400) await hit(app, user, req(), status);
      else await expectUnchanged(CLINIC_A.id, () => hit(app, user, req(), status));
    });
  });

  it.each(rows)('%s sin token, con token alterado o vencido → 401', async (_n, req) => {
    const [h, p, s] = tokenOf(app, USERS.aAdmin).split('.');
    const mid = Math.floor(s.length / 2);
    const tampered = `${h}.${p}.${s.slice(0, mid)}${s[mid] === 'A' ? 'B' : 'A'}${s.slice(mid + 1)}`;
    const expired = app().get(JwtService).sign(
      { sub: USERS.aAdmin.id, cid: CLINIC_A.id, role: 'admin', iat: Math.floor(Date.now() / 1000) - 7200 },
      { expiresIn: 60 },
    );
    await expectUnchanged(CLINIC_A.id, async () => {
      for (const token of [null, tampered, expired]) {
        expect((await send(app, token, req())).status).toBe(401);
      }
    });
  });

  it('token con role "admin" pero otro rol en la BD: rige el de la BD → 403', async () => {
    await expectUnchanged(CLINIC_A.id, async () => {
      for (const [role, user] of ROLES.slice(1)) {
        const token = app().get(JwtService).sign({ sub: user.id, cid: user.clinicId, role: 'admin' });
        const res = await send(app, token, ['post', '/service-categories', { name: uniqueName() }]);
        expect([role, res.status]).toEqual([role, 403]);
        // Tampoco amplía lo que ve
        const seen = await send(app, token, ['get', `/price-lists/${ofD2.id}`]);
        expect([role, seen.status]).toEqual([role, role === 'reception' ? 200 : 404]);
      }
    });
  });

  it('GET /price-lists trae a cada rol solo los que ve', async () => {
    const seenBy = async (u: FixtureUser) => (await as(app, u).get('/price-lists')) as Named[];
    for (const u of [USERS.aAdmin, USERS.aReception]) {
      expect(idsOf(await seenBy(u))).toEqual(expect.arrayContaining([ofClinic.id, ofD1.id, ofD2.id]));
    }
    const d1 = await seenBy(USERS.aDentist1);
    expect(idsOf(d1)).toEqual(expect.arrayContaining([ofClinic.id, ofD1.id]));
    expect(d1.every((l) => l.professionalId === null || l.professionalId === USERS.aDentist1.id)).toBe(true);
    const assistant = await seenBy(USERS.aRoleChange);
    expect(idsOf(assistant)).toContain(ofClinic.id);
    expect(assistant.every((l) => l.professionalId === null)).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Aislamiento
// ---------------------------------------------------------------------------

describe('Aranceles (e2e) - un dentista frente a los aranceles de otro de su clínica', () => {
  const app = useApp();
  const d1 = USERS.aDentist1;
  let svc: Named;
  let ofD2: Named;

  beforeAll(async () => {
    const cat = await newCategory(app, USERS.aAdmin);
    svc = await newService(app, USERS.aAdmin, cat.id);
    ofD2 = await newList(app, USERS.aDentist2, { name: 'QA Secreto de D2', isDefault: true });
    await as(app, USERS.aDentist2).put(`/price-lists/${ofD2.id}/items/${svc.id}`, fixed(7_654_321));
  });

  const attempts: [string, (list: string, professional: string) => Req][] = [
    ['ver', (l) => ['get', `/price-lists/${l}`]],
    ['editar', (l) => ['patch', `/price-lists/${l}`, { name: 'QA Hackeado' }]],
    ['quitarle el por defecto', (l) => ['patch', `/price-lists/${l}`, { isDefault: false }]],
    ['archivar', (l) => ['patch', `/price-lists/${l}/archive`]],
    ['desarchivar', (l) => ['patch', `/price-lists/${l}/unarchive`]],
    ['ver ítems', (l) => ['get', `/price-lists/${l}/items`]],
    ['escribir un ítem', (l) => ['put', `/price-lists/${l}/items/${svc.id}`, fixed(1)]],
    ['quitar un ítem', (l) => ['delete', `/price-lists/${l}/items/${svc.id}`]],
    ['listar por professionalId', (_l, p) => ['get', `/price-lists?professionalId=${p}`]],
    ['precios por priceListId', (l) => ['get', `/prices/effective?serviceIds=${svc.id}&priceListId=${l}`]],
    ['precios por professionalId', (_l, p) => ['get', `/prices/effective?serviceIds=${svc.id}&professionalId=${p}`]],
  ];

  it.each(attempts)('%s → 404, igual que uno inexistente, y nada cambia', async (_n, req) => {
    await expectUnchanged(CLINIC_A.id, async () => {
      const ghost = await hit(app, d1, req(GHOST, GHOST), 404);
      expect(await hit(app, d1, req(ofD2.id, USERS.aDentist2.id), 404)).toEqual(ghost);
    });
  });

  it('ni el listado ni los precios sin filtros revelan el arancel ajeno', async () => {
    const seen = JSON.stringify([
      await as(app, d1).get('/price-lists'),
      await as(app, d1).get(`/prices/effective?serviceIds=${svc.id}`),
    ]);
    for (const secret of [ofD2.id, ofD2.name, USERS.aDentist2.id, '7654321']) expect(seen).not.toContain(secret);
  });

  it('uno de la clínica se ve, pero editarlo a él o a sus ítems → 403', async () => {
    const base = await clinicDefault(app, d1);
    await expectUnchanged(CLINIC_A.id, async () => {
      await as(app, d1).patch(`/price-lists/${base.id}`, { name: 'QA Hackeado' }, 403);
      await as(app, d1).patch(`/price-lists/${base.id}/archive`, undefined, 403);
      await as(app, d1).put(`/price-lists/${base.id}/items/${svc.id}`, fixed(1), 403);
      await as(app, d1).del(`/price-lists/${base.id}/items/${svc.id}`, 403);
    });
  });

  it.each([
    ['otro dentista', USERS.aDentist2.id], ['un dentista de B', USERS.bDentist.id],
    ['inexistente', GHOST], ['null (de la clínica)', null],
  ])('professionalId en el body de un dentist (%s) se ignora: queda suyo', async (_n, professionalId) => {
    const others = async () => (await readPricingRows(CLINIC_A.id)).price_lists
      .filter((l) => l.professional_id !== d1.id);
    const before = await others();
    const list = await newList(app, d1, { professionalId, isDefault: true });
    expect(list.professionalId).toBe(d1.id);
    // isDefault tampoco desplaza al por defecto de otro ámbito
    expect(await others()).toEqual(before);
  });
});

describe('Aranceles (e2e) - aislamiento A/B', () => {
  const app = useApp();
  interface Ids { cat: string; svc: string; list: string; profList: string; prof: string }
  const none: Ids = { cat: GHOST, svc: GHOST, list: GHOST, profList: GHOST, prof: GHOST };
  let b: Ids;
  /** De A: propios del admin y del dentista */
  let aCat: Named;
  let aSvc: Named;
  let aList: Named;
  let bBefore: Awaited<ReturnType<typeof readPricingRows>>;

  beforeAll(async () => {
    aCat = await newCategory(app, USERS.aAdmin);
    aSvc = await newService(app, USERS.aAdmin, aCat.id);
    aList = await newList(app, USERS.aDentist1);
    const bCat = await newCategory(app, USERS.bAdmin, { name: 'QA Exclusiva de B' });
    const bSvc = await newService(app, USERS.bAdmin, bCat.id, { name: 'QA Prestación de B', code: 'QA-COD-B' });
    const bList = await clinicDefault(app, USERS.bAdmin);
    const bProf = await newList(app, USERS.bDentist, { name: 'QA Arancel de B', isDefault: true });
    for (const l of [bList, bProf]) {
      await as(app, USERS.bAdmin).put(`/price-lists/${l.id}/items/${bSvc.id}`, fixed(6_543_217));
    }
    b = { cat: bCat.id, svc: bSvc.id, list: bList.id, profList: bProf.id, prof: USERS.bDentist.id };
    bBefore = await readPricingRows(CLINIC_B.id);
    expect(bBefore.price_list_items).toHaveLength(2);
  });

  // Después de cada intento, las filas de B siguen idénticas
  afterEach(async () => {
    expect(await readPricingRows(CLINIC_B.id)).toEqual(bBefore);
  });

  const eff = (q: string) => `/prices/effective?${q}`;
  const adminOnly: [string, (x: Ids) => Req][] = [
    ['PATCH categoría', (x) => ['patch', `/service-categories/${x.cat}`, { name: 'QA Hackeada' }]],
    ['archivar categoría', (x) => ['patch', `/service-categories/${x.cat}/archive`]],
    ['desarchivar categoría', (x) => ['patch', `/service-categories/${x.cat}/unarchive`]],
    ['PATCH prestación', (x) => ['patch', `/services/${x.svc}`, { name: 'QA Hackeada' }]],
    ['PATCH prestación con categoryId', (x) => ['patch', `/services/${x.svc}`, { categoryId: aCat.id }]],
    ['mover prestación propia a categoryId ajeno', (x) => ['patch', `/services/${aSvc.id}`, { categoryId: x.cat }]],
    ['archivar prestación', (x) => ['patch', `/services/${x.svc}/archive`]],
    ['desarchivar prestación', (x) => ['patch', `/services/${x.svc}/unarchive`]],
    ['crear arancel con professionalId ajeno', (x) => ['post', '/price-lists', { name: 'QA', professionalId: x.prof }]],
  ];
  const adminAndDentist: [string, (x: Ids) => Req][] = [
    ['crear prestación con categoryId ajeno', (x) => ['post', '/services', { name: 'QA', kind: 'clinical', categoryId: x.cat }]],
    ...(['list', 'profList'] as const).flatMap((k): [string, (x: Ids) => Req][] => [
      [`GET arancel (${k})`, (x) => ['get', `/price-lists/${x[k]}`]],
      [`PATCH arancel (${k})`, (x) => ['patch', `/price-lists/${x[k]}`, { name: 'QA Hackeado' }]],
      [`tomar el por defecto (${k})`, (x) => ['patch', `/price-lists/${x[k]}`, { isDefault: true }]],
      [`archivar arancel (${k})`, (x) => ['patch', `/price-lists/${x[k]}/archive`]],
      [`desarchivar arancel (${k})`, (x) => ['patch', `/price-lists/${x[k]}/unarchive`]],
      [`GET ítems (${k})`, (x) => ['get', `/price-lists/${x[k]}/items`]],
      [`PUT ítem en arancel ajeno (${k})`, (x) => ['put', `/price-lists/${x[k]}/items/${aSvc.id}`, fixed(1)]],
      [`PUT ítem ajeno en arancel ajeno (${k})`, (x) => ['put', `/price-lists/${x[k]}/items/${x.svc}`, fixed(1)]],
      [`DELETE ítem de arancel ajeno (${k})`, (x) => ['delete', `/price-lists/${x[k]}/items/${x.svc}`]],
      [`precios con priceListId ajeno (${k})`, (x) => ['get', eff(`serviceIds=${aSvc.id}&priceListId=${x[k]}`)]],
    ]),
    ['PUT prestación ajena en arancel propio', (x) => ['put', `/price-lists/${aList.id}/items/${x.svc}`, fixed(1)]],
    ['DELETE prestación ajena en arancel propio', (x) => ['delete', `/price-lists/${aList.id}/items/${x.svc}`]],
    ['precios con serviceIds ajeno', (x) => ['get', eff(`serviceIds=${x.svc}`)]],
    ['precios con serviceIds mezclados', (x) => ['get', eff(`serviceIds=${aSvc.id},${x.svc}`)]],
    ['precios con professionalId ajeno', (x) => ['get', eff(`serviceIds=${aSvc.id}&professionalId=${x.prof}`)]],
  ];

  it.each([
    ...adminOnly.map(([n, req]) => ['admin', n, USERS.aAdmin, req] as const),
    ...adminAndDentist.map(([n, req]) => ['admin', n, USERS.aAdmin, req] as const),
    ...adminAndDentist.map(([n, req]) => ['dentist', n, USERS.aDentist1, req] as const),
  ])('%s de A: %s → 404, igual que un id inexistente, sin cambios en A ni en B', async (_r, _n, user, req) => {
    await expectUnchanged(CLINIC_A.id, async () => {
      const ghost = await hit(app, user, req(none), 404);
      expect(await hit(app, user, req(b), 404)).toEqual(ghost);
    });
  });

  it('filtros con ids de B: igual que con ids inexistentes, sin datos (dentist: 404)', async () => {
    const admin = as(app, USERS.aAdmin);
    const empty = { items: [], total: 0, page: 1, limit: 20 };
    expect(await admin.get(`/services?categoryId=${b.cat}`)).toEqual(empty);
    expect(await admin.get(`/services?categoryId=${GHOST}`)).toEqual(empty);
    expect(await admin.get(`/price-lists?professionalId=${b.prof}`)).toEqual([]);
    expect(await admin.get(`/price-lists?professionalId=${GHOST}`)).toEqual([]);
    await as(app, USERS.aDentist1).get(`/price-lists?professionalId=${b.prof}`, 404);
  });

  it('los listados de A, con cualquier rol, no traen nada de B', async () => {
    for (const [, u] of ROLES) {
      const me = as(app, u);
      const text = JSON.stringify([
        await me.get('/service-categories'), await me.get('/service-categories?archived=true'),
        await me.get('/services?limit=50'), await me.get('/services?archived=true'), await me.get('/services?q=de%20B'),
        await me.get('/price-lists'), await me.get('/price-lists?archived=true'),
      ]);
      expect(text).toContain(aSvc.id); // control
      for (const secret of [...Object.values(b), 'QA Exclusiva de B', 'QA Prestación de B', 'QA-COD-B', 'QA Arancel de B']) {
        expect(text).not.toContain(secret);
      }
    }
  });

  it('control: admin de B ve lo suyo', async () => {
    const admin = as(app, USERS.bAdmin);
    expect(idsOf((await admin.get('/services')).items)).toEqual([b.svc]);
    expect(idsOf(await admin.get('/price-lists')).sort()).toEqual([b.list, b.profList].sort());
  });

  it('token de admin de A con cid de B → 401', async () => {
    const token = app().get(JwtService).sign({ sub: USERS.aAdmin.id, cid: CLINIC_B.id, role: 'admin' });
    for (const path of ['/services', '/service-categories', '/price-lists', `/price-lists/${b.list}`]) {
      expect((await send(app, token, ['get', path])).status).toBe(401);
    }
  });

  it('professionalId debe ser dentist o admin activo de la clínica; si no, 404', async () => {
    const admin = as(app, USERS.aAdmin);
    const create = (professionalId: string, status: number) =>
      admin.post('/price-lists', { name: uniqueName(), professionalId }, status);
    await create(USERS.aReception.id, 404);
    await create(USERS.aRoleChange.id, 404);
    await create(USERS.aToggle.id, 201); // control: activo
    await setMembershipActive(USERS.aToggle.id, false);
    try {
      await create(USERS.aToggle.id, 404);
      await admin.get(eff(`serviceIds=${aSvc.id}&professionalId=${USERS.aToggle.id}`), 404);
    } finally {
      await setMembershipActive(USERS.aToggle.id, true);
    }
  });
});

// ---------------------------------------------------------------------------
// Validación
// ---------------------------------------------------------------------------

const extras: [string, Body][] = [
  ['clinicId', { clinicId: CLINIC_B.id }], ['clinic_id', { clinic_id: CLINIC_B.id }],
  ['id', { id: GHOST }], ['createdBy', { createdBy: USERS.bAdmin.id }], ['role', { role: 'admin' }],
  ['userId', { userId: USERS.bAdmin.id }], ['isActive', { isActive: false }],
];
const badNames = (max: number): [string, Body][] => [
  ...badTexts(max).map(([n, name]): [string, Body] => [`name con ${n}`, { name }]),
  ['name null', { name: null }], ['name vacío', { name: '' }], ['name solo espacios', { name: '   ' }],
  ['name numérico', { name: 123 }], ['name arreglo', { name: ['QA'] }],
  ['name gigante (50 KB)', { name: 'a'.repeat(50_000) }],
];

describe('Aranceles (e2e) - validación de categorías', () => {
  const app = useApp();
  let target: Named;
  beforeAll(async () => { target = await newCategory(app, USERS.aAdmin); });

  const bad: [string, Body][] = [
    ...badNames(SERVICE_LIMITS.categoryName), ...extras,
    ['sortOrder texto', { sortOrder: '5' }], ['sortOrder decimal', { sortOrder: 1.5 }],
    ['sortOrder negativo', { sortOrder: -1 }], ['sortOrder null', { sortOrder: null }],
    ['sortOrder sobre el máximo', { sortOrder: SERVICE_CATEGORY_MAX_SORT_ORDER + 1 }],
  ];
  it.each(bad)('POST y PATCH con %s → 400 sin cambios', async (_n, over) => {
    await expectUnchanged(CLINIC_A.id, async () => {
      await as(app, USERS.aAdmin).post('/service-categories', { name: uniqueName(), ...over }, 400);
      await as(app, USERS.aAdmin).patch(`/service-categories/${target.id}`, over, 400);
    });
  });

  it('PATCH vacío, POST vacío e id que no es UUID → 400', async () => {
    const admin = as(app, USERS.aAdmin);
    await admin.patch(`/service-categories/${target.id}`, {}, 400);
    await admin.post('/service-categories', {}, 400);
    await admin.patch('/service-categories/no-es-uuid', { name: 'QA' }, 400);
    await admin.patch('/service-categories/no-es-uuid/archive', undefined, 400);
    await admin.patch('/service-categories/no-es-uuid/unarchive', undefined, 400);
    await admin.get('/service-categories?archived=1', 400);
    await admin.get(`/service-categories?clinicId=${CLINIC_B.id}`, 400);
  });

  it('límites exactos → se guardan', async () => {
    const name = HEART.repeat(SERVICE_LIMITS.categoryName / 2);
    const c = await newCategory(app, USERS.aAdmin, { name, sortOrder: SERVICE_CATEGORY_MAX_SORT_ORDER });
    expect(c).toMatchObject({ name, sortOrder: SERVICE_CATEGORY_MAX_SORT_ORDER });
  });
});

describe('Aranceles (e2e) - validación de prestaciones', () => {
  const app = useApp();
  let cat: Named;
  let target: Named;
  beforeAll(async () => {
    cat = await newCategory(app, USERS.aAdmin);
    target = await newService(app, USERS.aAdmin, cat.id);
  });

  const bad: [string, Body][] = [
    ...badNames(SERVICE_LIMITS.name), ...extras,
    ...badTexts(SERVICE_LIMITS.code).map(([n, code]): [string, Body] => [`code con ${n}`, { code }]),
    ['code numérico', { code: 123 }],
    ['categoryId no UUID', { categoryId: "1' OR '1'='1" }], ['categoryId null', { categoryId: null }],
    ['durationMin texto', { durationMin: '30' }], ['durationMin 0', { durationMin: 0 }],
    ['durationMin negativo', { durationMin: -5 }], ['durationMin decimal', { durationMin: 30.5 }],
    ['durationMin sobre el máximo', { durationMin: SERVICE_MAX_DURATION_MIN + 1 }],
  ];
  it.each(bad)('POST y PATCH con %s → 400 sin cambios', async (_n, over) => {
    await expectUnchanged(CLINIC_A.id, async () => {
      await as(app, USERS.aAdmin).post(
        '/services', { name: uniqueName(), kind: 'clinical', categoryId: cat.id, ...over }, 400);
      await as(app, USERS.aAdmin).patch(`/services/${target.id}`, over, 400);
    });
  });

  it('kind: inválido o ausente en POST, y cualquiera en PATCH → 400', async () => {
    const admin = as(app, USERS.aAdmin);
    await expectUnchanged(CLINIC_A.id, async () => {
      for (const kind of ['otro', null, undefined, 1, 'Clinical']) {
        await admin.post('/services', { name: uniqueName(), categoryId: cat.id, kind }, 400);
      }
      for (const kind of ['laboratory', 'clinical']) {
        await admin.patch(`/services/${target.id}`, { kind }, 400);
        await admin.patch(`/services/${target.id}`, { name: 'QA', kind }, 400);
      }
    });
  });

  it('sin categoryId, PATCH vacío e id que no es UUID → 400', async () => {
    const admin = as(app, USERS.aAdmin);
    await admin.post('/services', { name: uniqueName(), kind: 'clinical' }, 400);
    await admin.patch(`/services/${target.id}`, {}, 400);
    for (const suffix of ['', '/archive', '/unarchive']) {
      await admin.patch(`/services/no-es-uuid${suffix}`, { name: 'QA' }, 400);
    }
  });

  it('límites exactos → se guardan', async () => {
    const max = {
      name: HEART.repeat(SERVICE_LIMITS.name / 2), code: HEART.repeat(SERVICE_LIMITS.code / 2),
      durationMin: SERVICE_MAX_DURATION_MIN,
    };
    expect(await newService(app, USERS.aAdmin, cat.id, max)).toMatchObject(max);
  });

  it.each([
    ...badTexts(SERVICE_SEARCH_MAX_LENGTH).map(([n, q]): [string, string] => [`q con ${n}`, `q=${encodeURIComponent(q)}`]),
    ['q repetido', 'q=a&q=b'], ['q como objeto', 'q[a]=b'], ['categoryId no UUID', 'categoryId=nope'],
    ['archived=1', 'archived=1'], ['page 0', 'page=0'], ['page texto', 'page=abc'], ['page decimal', 'page=1.5'],
    ['page sobre el máximo', 'page=10001'], ['limit 0', 'limit=0'], ['limit 51', 'limit=51'],
    ['clinicId', `clinicId=${CLINIC_B.id}`],
  ])('GET /services con %s → 400', async (_n, query) => {
    await as(app, USERS.aAdmin).get(`/services?${query}`, 400);
  });

  it('q busca literal en nombre y código, sin distinguir mayúsculas; los comodines no lo son', async () => {
    const s = await newService(app, USERS.aAdmin, cat.id, { name: 'QA Búsqueda 100%_real', code: 'QaCod\\7' });
    const search = async (q: string) =>
      idsOf((await as(app, USERS.aReception).get(`/services?q=${encodeURIComponent(q)}`)).items);
    for (const q of ['búsqueda 100%_REAL', '%_', 'qacod\\7']) expect(await search(q)).toEqual([s.id]);
    expect(await search('100__real')).toEqual([]);
    expect(await search("' OR 1=1 --")).toEqual([]);
  });
});

describe('Aranceles (e2e) - validación de aranceles', () => {
  const app = useApp();
  let target: Named;
  beforeAll(async () => { target = await newList(app, USERS.aAdmin); });

  const bad: [string, Body][] = [
    ...badNames(SERVICE_LIMITS.priceListName), ...extras,
    ['isDefault texto', { isDefault: 'true' }], ['isDefault numérico', { isDefault: 1 }], ['isDefault null', { isDefault: null }],
    ['validFrom fecha imposible', { validFrom: '2026-02-30' }], ['validFrom con hora', { validFrom: '2026-01-01T00:00:00Z' }],
    ['validFrom año 0', { validFrom: '0000-01-01' }], ['validTo numérico', { validTo: 20260101 }],
    ['validTo formato chileno', { validTo: '01-02-2026' }],
    ['vigencia invertida', { validFrom: '2026-02-02', validTo: '2026-02-01' }],
    ['por defecto con validFrom', { isDefault: true, validFrom: '2026-02-02' }],
    ['por defecto con validTo', { isDefault: true, validTo: '2026-02-02' }],
    ['vrValueClp texto', { vrValueClp: '1000' }], ['vrValueClp 0', { vrValueClp: 0 }], ['vrValueClp negativo', { vrValueClp: -1 }],
    ['vrValueClp decimal', { vrValueClp: 1.5 }], ['vrValueClp sobre el máximo', { vrValueClp: VR_VALUE_CLP_MAX + 1 }],
  ];
  it.each(bad)('POST y PATCH con %s → 400 sin cambios', async (_n, over) => {
    await expectUnchanged(CLINIC_A.id, async () => {
      await as(app, USERS.aAdmin).post('/price-lists', { name: uniqueName(), ...over }, 400);
      await as(app, USERS.aAdmin).patch(`/price-lists/${target.id}`, over, 400);
    });
  });

  it('professionalId en PATCH → 400 (admin y dentist), y no UUID en POST → 400', async () => {
    const own = await newList(app, USERS.aDentist1);
    await expectUnchanged(CLINIC_A.id, async () => {
      for (const professionalId of [USERS.aDentist1.id, USERS.aDentist2.id, null]) {
        await as(app, USERS.aAdmin).patch(`/price-lists/${target.id}`, { professionalId }, 400);
        await as(app, USERS.aDentist1).patch(`/price-lists/${own.id}`, { name: 'QA', professionalId }, 400);
      }
      await as(app, USERS.aAdmin).post('/price-lists', { name: uniqueName(), professionalId: 'nope' }, 400);
    });
  });

  it('vacíos e ids que no son UUID → 400', async () => {
    const admin = as(app, USERS.aAdmin);
    await admin.patch(`/price-lists/${target.id}`, {}, 400);
    await admin.post('/price-lists', {}, 400);
    await admin.get('/price-lists/no-es-uuid', 400);
    await admin.get('/price-lists/no-es-uuid/items', 400);
    for (const suffix of ['', '/archive', '/unarchive']) {
      await admin.patch(`/price-lists/no-es-uuid${suffix}`, { name: 'QA' }, 400);
    }
    await admin.get('/price-lists?professionalId=nope', 400);
    await admin.get('/price-lists?archived=si', 400);
  });

  it('PATCH valida el estado resultante: vigencia que queda invertida con lo guardado → 400', async () => {
    const l = await newList(app, USERS.aAdmin, { validFrom: '2026-05-01' });
    await expectUnchanged(CLINIC_A.id, () =>
      as(app, USERS.aAdmin).patch(`/price-lists/${l.id}`, { validTo: '2026-04-30' }, 400));
  });

  it('límites exactos → se guardan', async () => {
    const max = { name: HEART.repeat(SERVICE_LIMITS.priceListName / 2), vrValueClp: VR_VALUE_CLP_MAX };
    expect(await newList(app, USERS.aAdmin, max)).toMatchObject(max);
  });
});

describe('Aranceles (e2e) - validación de ítems y de precios vigentes', () => {
  const app = useApp();
  let list: Named;
  let svc: Named;
  const path = () => `/price-lists/${list.id}/items/${svc.id}`;
  beforeAll(async () => {
    const cat = await newCategory(app, USERS.aAdmin);
    svc = await newService(app, USERS.aAdmin, cat.id);
    list = await newList(app, USERS.aAdmin, { vrValueClp: 1000 });
    await as(app, USERS.aAdmin).put(path(), fixed(1000));
  });

  const bad: [string, Body][] = [
    ['body vacío', {}], ['sin pricingMode', { priceClp: 1 }], ['pricingMode inválido', { pricingMode: 'uf', priceClp: 1 }],
    ['fixed sin precio', { pricingMode: 'fixed' }], ['fixed con priceClp null', { pricingMode: 'fixed', priceClp: null }],
    ['fixed solo con vrUnits', { pricingMode: 'fixed', vrUnits: 1 }], ['fixed con ambos', { ...fixed(1), vrUnits: 1 }],
    ['vr sin unidades', { pricingMode: 'vr' }], ['vr solo con priceClp', { pricingMode: 'vr', priceClp: 1 }],
    ['vr con ambos', { ...vr(1), priceClp: 1 }],
    ['priceClp texto', { pricingMode: 'fixed', priceClp: '1000' }], ['priceClp decimal', fixed(1.5)],
    ['priceClp negativo', fixed(-1)], ['priceClp sobre el máximo', fixed(PRICE_CLP_MAX + 1)],
    ['vrUnits texto', { pricingMode: 'vr', vrUnits: '1.5' }], ['vrUnits con 3 decimales', vr(1.555)],
    ['vrUnits exponencial', vr(1e-7)], ['vrUnits negativo', vr(-0.01)], ['vrUnits sobre el máximo', vr(VR_UNITS_MAX + 0.01)],
    ['allowsDiscount texto', { ...fixed(1), allowsDiscount: 'true' }], ['allowsDiscount null', { ...fixed(1), allowsDiscount: null }],
    ['clinicId', { ...fixed(1), clinicId: CLINIC_B.id }], ['priceListId', { ...fixed(1), priceListId: GHOST }],
    ['serviceId', { ...fixed(1), serviceId: GHOST }],
  ];
  it.each(bad)('PUT con %s → 400 sin cambios', async (_n, body) => {
    await expectUnchanged(CLINIC_A.id, () => as(app, USERS.aAdmin).put(path(), body, 400));
  });

  it('ids de la ruta que no son UUID → 400', async () => {
    const admin = as(app, USERS.aAdmin);
    for (const p of [`/price-lists/nope/items/${svc.id}`, `/price-lists/${list.id}/items/nope`]) {
      await admin.put(p, fixed(1), 400);
      await admin.del(p, 400);
    }
  });

  it('límites exactos → se guardan y el precio máximo no pierde precisión', async () => {
    const admin = as(app, USERS.aAdmin);
    expect(await admin.put(path(), fixed(0))).toMatchObject({ priceClp: 0, effectivePriceClp: 0 });
    expect(await admin.put(path(), fixed(PRICE_CLP_MAX))).toMatchObject({ effectivePriceClp: PRICE_CLP_MAX });
    await admin.patch(`/price-lists/${list.id}`, { vrValueClp: VR_VALUE_CLP_MAX });
    expect(await admin.put(path(), vr(VR_UNITS_MAX)))
      .toMatchObject({ vrUnits: VR_UNITS_MAX, effectivePriceClp: 999_999_900_000 });
  });

  it('GET /prices/effective con parámetros inválidos → 400', async () => {
    const id = svc.id;
    for (const query of [
      '', '?serviceIds=', '?serviceIds=nope', `?serviceIds=${id},`, `?serviceIds=${id},${id}`,
      `?serviceIds=${id},${id.toUpperCase()}`, `?serviceIds=${id}&serviceIds=${GHOST}`,
      `?serviceIds=${ghosts(101).join(',')}`, `?serviceIds=${id}&priceListId=nope`,
      `?serviceIds=${id}&professionalId=nope`, `?serviceIds=${id}&clinicId=${CLINIC_B.id}`,
    ]) {
      await as(app, USERS.aAdmin).get(`/prices/effective${query}`, 400);
    }
    // Control: 100 es el máximo permitido (no existen → 404)
    await as(app, USERS.aAdmin).get(`/prices/effective?serviceIds=${ghosts(100).join(',')}`, 404);
  });
});

// ---------------------------------------------------------------------------
// Reglas de negocio
// ---------------------------------------------------------------------------

describe('Aranceles (e2e) - categorías y prestaciones', () => {
  const app = useApp();
  const admin = () => as(app, USERS.aAdmin);

  it('POST categoría sin sortOrder → el mayor + 10 (archivadas incluidas, sin mirar B, tope 10000)', async () => {
    expect((await newCategory(app, USERS.aAdmin)).sortOrder).toBe(25); // la siembra termina en 15
    expect((await newCategory(app, USERS.aAdmin)).sortOrder).toBe(35);
    const high = await newCategory(app, USERS.aAdmin, { sortOrder: 500 });
    await admin().patch(`/service-categories/${high.id}/archive`);
    expect((await newCategory(app, USERS.aAdmin)).sortOrder).toBe(510);
    expect((await newCategory(app, USERS.bAdmin)).sortOrder).toBe(25);
    await newCategory(app, USERS.aAdmin, { sortOrder: 9995 });
    expect((await newCategory(app, USERS.aAdmin)).sortOrder).toBe(10_000);
    expect((await newCategory(app, USERS.aAdmin)).sortOrder).toBe(10_000);
  });

  it('POST categoría con sortOrder 0 explícito → 0, y queda primera', async () => {
    const c = await newCategory(app, USERS.aAdmin, { sortOrder: 0 });
    expect(c.sortOrder).toBe(0);
    expect((await admin().get('/service-categories'))[0].id).toBe(c.id);
  });

  it('categoría duplicada, también si está archivada y sin distinguir mayúsculas → 409', async () => {
    const c = await newCategory(app, USERS.aAdmin, { name: 'QA Ñandú Única' });
    const other = await newCategory(app, USERS.aAdmin);
    for (const archived of [false, true]) {
      if (archived) await admin().patch(`/service-categories/${c.id}/archive`);
      await expectUnchanged(CLINIC_A.id, async () => {
        await admin().post('/service-categories', { name: 'qa ñANDÚ única' }, 409);
        await admin().patch(`/service-categories/${other.id}`, { name: 'QA ÑANDÚ ÚNICA' }, 409);
      });
    }
    await newCategory(app, USERS.bAdmin, { name: 'QA Ñandú Única' }); // en B no choca
  });

  it('prestación activa duplicada → 409; el nombre de una archivada se reutiliza; desarchivar con choque → 409', async () => {
    const cat = await newCategory(app, USERS.aAdmin);
    const s1 = await newService(app, USERS.aAdmin, cat.id, { name: 'QA Endodoncia Única' });
    const other = await newService(app, USERS.aAdmin, cat.id);
    const dup = { name: 'qa ENDODONCIA única', kind: 'laboratory', categoryId: cat.id };
    await expectUnchanged(CLINIC_A.id, async () => {
      await admin().post('/services', dup, 409);
      await as(app, USERS.aDentist1).post('/services', dup, 409);
      await admin().patch(`/services/${other.id}`, { name: dup.name }, 409);
    });
    await admin().patch(`/services/${s1.id}/archive`);
    const s2 = await newService(app, USERS.aDentist1, cat.id, { name: dup.name });
    await expectUnchanged(CLINIC_A.id, () => admin().patch(`/services/${s1.id}/unarchive`, undefined, 409));
    await admin().patch(`/services/${s2.id}/archive`);
    expect((await admin().patch(`/services/${s1.id}/unarchive`)).isActive).toBe(true);
  });

  it('altas simultáneas con el mismo nombre: una gana, el resto 409, sin 500', async () => {
    const cat = await newCategory(app, USERS.aAdmin);
    const name = uniqueName('Simultánea');
    const targets: [string, Body][] = [
      ['/services', { name, kind: 'clinical', categoryId: cat.id }], ['/service-categories', { name }],
    ];
    for (const [path, body] of targets) {
      const all = await Promise.all(Array.from({ length: 8 }, () => admin().raw('post', path, body)));
      expect(statusesOf(all)).toEqual([201, ...Array<number>(7).fill(409)]);
    }
  });

  it('POST /services → forma exacta de Service y autor guardado; archivar es idempotente', async () => {
    const cat = await newCategory(app, USERS.aAdmin);
    const s = await newService(app, USERS.aDentist1, cat.id, { name: '  QA Con espacios  ', code: '  ', durationMin: 30 });
    expect(s).toEqual({
      id: expect.stringMatching(UUID_RE), categoryId: cat.id, name: 'QA Con espacios', code: null,
      kind: 'clinical', durationMin: 30, isActive: true,
      createdAt: expect.stringMatching(ISO_RE), updatedAt: expect.stringMatching(ISO_RE),
    });
    const row = (await readPricingRows(CLINIC_A.id)).services.find((r) => r.id === s.id);
    expect(row).toMatchObject({ clinic_id: CLINIC_A.id, created_by: USERS.aDentist1.id });
    const archived = await admin().patch(`/services/${s.id}/archive`);
    expect(await admin().patch(`/services/${s.id}/archive`)).toEqual(archived);
    expect(idsOf((await admin().get(`/services?categoryId=${cat.id}`)).items)).toEqual([]);
    expect(idsOf((await admin().get(`/services?categoryId=${cat.id}&archived=true`)).items)).toEqual([s.id]);
  });

  it('categoría archivada: no acepta prestaciones nuevas ni movidas (409), sí editar las suyas', async () => {
    const cat = await newCategory(app, USERS.aAdmin);
    const inside = await newService(app, USERS.aAdmin, cat.id);
    const outside = await newService(app, USERS.aAdmin, (await newCategory(app, USERS.aAdmin)).id);
    await admin().patch(`/service-categories/${cat.id}/archive`);
    await expectUnchanged(CLINIC_A.id, async () => {
      await admin().post('/services', { name: uniqueName(), kind: 'clinical', categoryId: cat.id }, 409);
      await admin().patch(`/services/${outside.id}`, { categoryId: cat.id }, 409);
    });
    for (const categoryId of [cat.id, cat.id.toUpperCase()]) {
      const name = uniqueName('Editada');
      expect(await admin().patch(`/services/${inside.id}`, { categoryId, name })).toMatchObject({ name, categoryId: cat.id });
    }
    expect((await admin().patch(`/services/${inside.id}`, { categoryId: outside.categoryId })).categoryId)
      .toBe(outside.categoryId);
  });
});

describe('Aranceles (e2e) - arancel por defecto', () => {
  const app = useApp();
  const admin = () => as(app, USERS.aAdmin);
  /** Ids por defecto en la base, por ámbito (null: clínica) */
  const defaults = async (professionalId: string | null) =>
    (await readPricingRows(CLINIC_A.id)).price_lists
      .filter((l) => l.is_default && l.professional_id === professionalId).map((l) => l.id as string);

  it('reemplazar (PATCH o POST) deja exactamente uno', async () => {
    const x = await newList(app, USERS.aAdmin);
    expect((await admin().patch(`/price-lists/${x.id}`, { isDefault: true })).isDefault).toBe(true);
    expect(await defaults(null)).toEqual([x.id]);
    const y = await newList(app, USERS.aAdmin, { isDefault: true });
    expect(await defaults(null)).toEqual([y.id]);
    // Repetirlo no cambia nada
    await admin().patch(`/price-lists/${y.id}`, { isDefault: true });
    expect(await defaults(null)).toEqual([y.id]);
  });

  it('el de la clínica no se quita ni se archiva → 409', async () => {
    const d = await clinicDefault(app, USERS.aAdmin);
    await expectUnchanged(CLINIC_A.id, async () => {
      await admin().patch(`/price-lists/${d.id}`, { isDefault: false }, 409);
      await admin().patch(`/price-lists/${d.id}/archive`, undefined, 409);
    });
  });

  it('el del profesional se quita, y al archivarlo pierde isDefault; desarchivar no lo recupera', async () => {
    const d1 = as(app, USERS.aDentist1);
    const l = await newList(app, USERS.aDentist1, { isDefault: true });
    expect((await d1.patch(`/price-lists/${l.id}`, { isDefault: false })).isDefault).toBe(false);
    await d1.patch(`/price-lists/${l.id}`, { isDefault: true });
    expect(await d1.patch(`/price-lists/${l.id}/archive`)).toMatchObject({ isActive: false, isDefault: false });
    await d1.patch(`/price-lists/${l.id}`, { isDefault: true }, 409); // archivado
    expect(await d1.patch(`/price-lists/${l.id}/unarchive`)).toMatchObject({ isActive: true, isDefault: false });
    expect(await defaults(USERS.aDentist1.id)).toEqual([]);
  });

  it('por defecto con vigencia: en el mismo body 400; contra lo guardado 409', async () => {
    const d = await clinicDefault(app, USERS.aAdmin);
    const dated = await newList(app, USERS.aAdmin, { validTo: '2030-01-01' });
    await expectUnchanged(CLINIC_A.id, async () => {
      await admin().post('/price-lists', { name: uniqueName(), isDefault: true, validFrom: '2026-01-01' }, 400);
      await admin().patch(`/price-lists/${dated.id}`, { isDefault: true }, 409);
      await admin().patch(`/price-lists/${d.id}`, { validFrom: '2026-01-01' }, 409);
    });
    // Quitando la vigencia en el mismo PATCH sí se puede
    await admin().patch(`/price-lists/${dated.id}`, { isDefault: true, validTo: null });
    expect(await defaults(null)).toEqual([dated.id]);
  });

  it.each([['clínica', null], ['profesional', USERS.aDentist1.id]])(
    'cambios simultáneos en el ámbito %s: siempre exactamente uno y sin 500', async (_n, professionalId) => {
      const lists = [];
      for (let i = 0; i < 5; i++) lists.push(await newList(app, USERS.aAdmin, { professionalId }));
      for (let round = 0; round < 4; round++) {
        const all = await Promise.all([
          ...lists.map((l) => admin().raw('patch', `/price-lists/${l.id}`, { isDefault: true })),
          admin().raw('post', '/price-lists', { name: uniqueName(), professionalId, isDefault: true }),
          admin().raw('post', '/price-lists', { name: uniqueName(), professionalId, isDefault: true }),
        ]);
        expect(all.map((r) => r.status)).toEqual([200, 200, 200, 200, 200, 201, 201]);
        expect(await defaults(professionalId)).toHaveLength(1);
      }
    },
  );

  it('marcar por defecto y archivar a la vez: la clínica nunca queda sin uno activo, y sin 500', async () => {
    for (let round = 0; round < 6; round++) {
      const x = await newList(app, USERS.aAdmin);
      const all = await Promise.all([
        admin().raw('patch', `/price-lists/${x.id}`, { isDefault: true }),
        admin().raw('patch', `/price-lists/${x.id}/archive`),
      ]);
      // Gana uno u otro: si primero fue el por defecto, no se archiva; si no, no se marca
      expect(statusesOf(all)).toEqual([200, 409]);
      const rows = (await readPricingRows(CLINIC_A.id)).price_lists
        .filter((l) => l.is_default && l.professional_id === null);
      expect(rows).toHaveLength(1);
      expect(rows[0].is_active).toBe(true);
    }
  });
});

describe('Aranceles (e2e) - ítems y V.R.', () => {
  const app = useApp();
  const admin = () => as(app, USERS.aAdmin);
  let cat: Named;
  let clinical: Named;
  let other: Named;
  let lab: Named;

  beforeAll(async () => {
    cat = await newCategory(app, USERS.aAdmin);
    clinical = await newService(app, USERS.aAdmin, cat.id, { name: 'QA 1 clínica', code: 'QA-1' });
    other = await newService(app, USERS.aAdmin, cat.id, { name: 'QA 2 clínica' });
    lab = await newService(app, USERS.aAdmin, cat.id, { name: 'QA 3 laboratorio', kind: 'laboratory' });
  });
  const item = (list: Named, s: Named) => `/price-lists/${list.id}/items/${s.id}`;

  it('PUT devuelve la forma exacta (con el arancel de origen), reemplaza, y GET trae lo mismo', async () => {
    const list = await newList(app, USERS.aAdmin, { vrValueClp: 1000 });
    const expected = {
      service: {
        id: clinical.id, name: 'QA 1 clínica', code: 'QA-1', kind: 'clinical', isActive: true,
        category: { id: cat.id, name: cat.name },
      },
      pricingMode: 'fixed', priceClp: 25_000, vrUnits: null, allowsDiscount: true,
      effectivePriceClp: 25_000, nullPriceReason: null,
      sourcePriceListId: list.id, sourcePriceListName: list.name,
    };
    expect(await admin().put(item(list, clinical), fixed(25_000))).toEqual(expected);
    expect(await admin().get(`/price-lists/${list.id}/items`)).toEqual([expected]);
    const replaced = {
      ...expected, pricingMode: 'vr', priceClp: null, vrUnits: 1.25, allowsDiscount: false, effectivePriceClp: 1250,
    };
    expect(await admin().put(item(list, clinical), { ...vr(1.25), allowsDiscount: false })).toEqual(replaced);
    expect(await admin().get(`/price-lists/${list.id}/items`)).toEqual([replaced]);
  });

  it('DELETE de un ítem → 204 y luego 404', async () => {
    const list = await newList(app, USERS.aAdmin);
    await admin().put(item(list, clinical), fixed(1));
    await admin().del(item(list, clinical));
    expect(await admin().get(`/price-lists/${list.id}/items`)).toEqual([]);
    await admin().del(item(list, clinical), 404);
  });

  it('cambiar vrValueClp actualiza solo los ítems por V.R.', async () => {
    const list = await newList(app, USERS.aAdmin, { vrValueClp: 1000 });
    await admin().put(item(list, clinical), vr(2.5));
    await admin().put(item(list, other), fixed(7000));
    await admin().put(item(list, lab), fixed(9000));
    const prices = async () => (await admin().get(`/price-lists/${list.id}/items`))
      .map((i: { effectivePriceClp: number }) => i.effectivePriceClp);
    const items = async () => (await readPricingRows(CLINIC_A.id)).price_list_items;
    expect(await prices()).toEqual([2500, 7000, 9000]);
    const before = await items();
    await admin().patch(`/price-lists/${list.id}`, { vrValueClp: 2000 });
    expect(await prices()).toEqual([5000, 7000, 9000]);
    expect(await items()).toEqual(before); // se calcula al leer: no reescribe filas
    const effective = await admin().get(
      `/prices/effective?serviceIds=${clinical.id},${other.id},${lab.id}&priceListId=${list.id}`);
    expect(effective.map((e: { effectivePriceClp: number }) => e.effectivePriceClp)).toEqual([5000, 7000, 9000]);
  });

  it.each([
    [0.5, 1, 1], [1.25, 10, 13], [1.01, 50, 51], [0.29, 50, 15], [2.49, 1, 2], [1.15, 100, 115], [0, 1000, 0],
  ])('redondeo: %d unidades × %d = %d (.5 hacia arriba)', async (units, value, expected) => {
    const list = await newList(app, USERS.aAdmin, { vrValueClp: value });
    expect((await admin().put(item(list, clinical), vr(units))).effectivePriceClp).toBe(expected);
  });

  it('ítem por V.R. sin V.R. en el arancel → 409; laboratorio por V.R. → 409; quitar el V.R. en uso → 409', async () => {
    const without = await newList(app, USERS.aAdmin);
    const list = await newList(app, USERS.aAdmin, { vrValueClp: 1000 });
    await admin().put(item(list, clinical), vr(1));
    await admin().put(item(list, lab), fixed(1));
    await expectUnchanged(CLINIC_A.id, async () => {
      await admin().put(item(without, clinical), vr(1), 409);
      await admin().put(item(list, lab), vr(1), 409);
      await admin().patch(`/price-lists/${list.id}`, { vrValueClp: null }, 409);
    });
    await admin().put(item(list, clinical), fixed(1));
    expect((await admin().patch(`/price-lists/${list.id}`, { vrValueClp: null })).vrValueClp).toBeNull();
  });

  it('quitar el V.R. y agregar un ítem por V.R. a la vez: nunca queda uno sin V.R.', async () => {
    for (let round = 0; round < 12; round++) {
      const list = await newList(app, USERS.aAdmin, { vrValueClp: 1000 });
      const reqs: Req[] = [
        ['patch', `/price-lists/${list.id}`, { vrValueClp: null }], ['put', item(list, clinical), vr(1)],
      ];
      if (round % 2) reqs.reverse(); // alterna quién sale primero
      const all = await Promise.all(reqs.map((r) => admin().raw(...r)));
      expect(statusesOf(all)).toEqual([200, 409]);
      const rows = await readPricingRows(CLINIC_A.id);
      const saved = rows.price_lists.find((l) => l.id === list.id);
      const vrItems = rows.price_list_items.filter((i) => i.price_list_id === list.id && i.pricing_mode === 'vr');
      expect([saved?.vr_value_clp, vrItems.length]).toEqual(vrItems.length ? [1000, 1] : [null, 0]);
    }
  });

  it('prestación archivada: no se agrega ni se edita su precio (409); el ya cargado se sigue viendo', async () => {
    const list = await newList(app, USERS.aAdmin);
    const s = await newService(app, USERS.aAdmin, cat.id);
    const loaded = await newService(app, USERS.aAdmin, cat.id);
    await admin().put(item(list, loaded), fixed(1000));
    for (const x of [s, loaded]) await admin().patch(`/services/${x.id}/archive`);
    await expectUnchanged(CLINIC_A.id, async () => {
      await admin().put(item(list, s), fixed(1), 409);
      await admin().put(item(list, loaded), fixed(1), 409);
    });
    const [seen] = await admin().get(`/price-lists/${list.id}/items`);
    expect(seen).toMatchObject({ service: { id: loaded.id, isActive: false }, effectivePriceClp: 1000 });
  });
});

describe('Aranceles (e2e) - GET /prices/effective', () => {
  const app = useApp();
  let base: Named;
  let ofD1: Named;
  let indicated: Named;
  let s: Named[];

  beforeAll(async () => {
    const admin = as(app, USERS.aAdmin);
    const cat = await newCategory(app, USERS.aAdmin);
    s = [];
    for (let i = 0; i < 4; i++) s.push(await newService(app, USERS.aAdmin, cat.id));
    base = await clinicDefault(app, USERS.aAdmin);
    ofD1 = await newList(app, USERS.aDentist1, { isDefault: true, vrValueClp: 100 });
    indicated = await newList(app, USERS.aAdmin);
    // s0: en los tres; s1: profesional y clínica; s2: solo clínica; s3: en ninguno
    for (const [l, i, body] of [
      [base, 0, fixed(1000)], [base, 1, fixed(2000)], [base, 2, { ...fixed(3000), allowsDiscount: false }],
      [ofD1, 0, fixed(1100)], [ofD1, 1, vr(21)], [indicated, 0, fixed(1200)],
    ] as const) {
      await admin.put(`/price-lists/${l.id}/items/${s[i].id}`, body);
    }
  });

  const query = (extra = '') => `/prices/effective?serviceIds=${s.map((x) => x.id).join(',')}${extra}`;
  const from = (i: number, l: Named, price: number, over: Body = {}) => ({
    serviceId: s[i].id, sourcePriceListId: l.id, sourcePriceListName: l.name, pricingMode: 'fixed',
    allowsDiscount: true, effectivePriceClp: price, nullPriceReason: null, ...over,
  });
  const notPriced = (i: number) => ({
    serviceId: s[i].id, sourcePriceListId: null, sourcePriceListName: null, pricingMode: null,
    allowsDiscount: null, effectivePriceClp: null, nullPriceReason: 'not_priced',
  });
  const clinic2 = () => from(2, base, 3000, { allowsDiscount: false });
  const d1Vr = () => from(1, ofD1, 2100, { pricingMode: 'vr' });
  const prof = `&professionalId=${USERS.aDentist1.id}`;

  it('cascada por prestación: indicado → profesional → clínica → not_priced, en el orden pedido', async () => {
    const expected = [from(0, indicated, 1200), d1Vr(), clinic2(), notPriced(3)];
    const q = query(`${prof}&priceListId=${indicated.id}`);
    for (const u of [USERS.aAdmin, USERS.aReception, USERS.aDentist1]) expect(await as(app, u).get(q)).toEqual(expected);
    // Un dentist consulta por sí mismo si no indica profesional
    expect(await as(app, USERS.aDentist1).get(query(`&priceListId=${indicated.id}`))).toEqual(expected);
    const reversed = [...s].reverse().map((x) => x.id.toUpperCase()).join(',');
    expect(await as(app, USERS.aDentist1).get(`/prices/effective?serviceIds=${reversed}&priceListId=${indicated.id}`))
      .toEqual([...expected].reverse());
  });

  it('sin indicado: el del profesional y luego el de la clínica', async () => {
    const own = [from(0, ofD1, 1100), d1Vr(), clinic2(), notPriced(3)];
    expect(await as(app, USERS.aAdmin).get(query(prof))).toEqual(own);
    expect(await as(app, USERS.aDentist1).get(query())).toEqual(own);
    const ofClinic = [from(0, base, 1000), from(1, base, 2000), clinic2(), notPriced(3)];
    for (const u of [USERS.aAdmin, USERS.aReception, USERS.aRoleChange, USERS.aDentist2]) {
      expect(await as(app, u).get(query())).toEqual(ofClinic);
    }
  });

  it('assistant: con priceListId de la clínica sí; con professionalId (cualquiera) o arancel de un profesional → 404', async () => {
    const assistant = as(app, USERS.aRoleChange);
    expect((await assistant.get(query(`&priceListId=${indicated.id}`)))[0]).toEqual(from(0, indicated, 1200));
    for (const id of [USERS.aDentist1.id, USERS.aRoleChange.id, USERS.aAdmin.id, GHOST]) {
      await assistant.get(query(`&professionalId=${id}`), 404);
    }
    await assistant.get(query(`&priceListId=${ofD1.id}`), 404);
  });

  it('arancel de un profesional distinto del consultado → 404, también para admin', async () => {
    const admin = as(app, USERS.aAdmin);
    await admin.get(query(`&priceListId=${ofD1.id}`), 404);
    await admin.get(query(`&priceListId=${ofD1.id}&professionalId=${USERS.aDentist2.id}`), 404);
    await admin.get(query(`&professionalId=${USERS.aReception.id}`), 404);
  });

  // Estas dos zonas están a 25 horas: su "hoy" nunca coincide, así que usar otra zona
  // (UTC, la del servidor o la de Chile) hace fallar al menos una.
  it.each(['Pacific/Kiritimati', 'Pacific/Pago_Pago'])('vigencia con fechas inclusive en la zona de la clínica (%s)', async (timeZone) => {
    await setClinicTimezone(CLINIC_A.id, timeZone);
    const day = (offset: number | null) => offset === null ? null : new Intl.DateTimeFormat('en-CA', {
      timeZone, year: 'numeric', month: '2-digit', day: '2-digit',
    }).format(new Date(Date.now() + offset * 86_400_000));
    const cases: [number | null, number | null, boolean][] = [
      [0, 0, true], [-1, 0, true], [0, 1, true], [-1, 1, true], [0, null, true], [null, 0, true],
      [-1, null, true], [null, 1, true],
      [1, null, false], [null, -1, false], [-2, -1, false], [1, 2, false],
    ];
    const admin = as(app, USERS.aAdmin);
    for (const [validFrom, validTo, inForce] of cases) {
      const body = { validFrom: day(validFrom), validTo: day(validTo) };
      expect(await admin.patch(`/price-lists/${indicated.id}`, body)).toMatchObject(body);
      const [price] = await admin.get(query(`${prof}&priceListId=${indicated.id}`));
      expect({ validFrom, validTo, price })
        .toEqual({ validFrom, validTo, price: inForce ? from(0, indicated, 1200) : from(0, ofD1, 1100) });
    }
    await admin.patch(`/price-lists/${indicated.id}`, { validFrom: null, validTo: null });
  });

  it('indicado archivado sigue la cascada; el por defecto del profesional archivado también', async () => {
    const admin = as(app, USERS.aAdmin);
    await admin.patch(`/price-lists/${indicated.id}/archive`);
    const q = query(`${prof}&priceListId=${indicated.id}`);
    expect((await admin.get(q))[0]).toEqual(from(0, ofD1, 1100));
    await admin.patch(`/price-lists/${ofD1.id}/archive`);
    expect(await admin.get(q)).toEqual([from(0, base, 1000), from(1, base, 2000), clinic2(), notPriced(3)]);
  });
});

// ---------------------------------------------------------------------------
// Logs
// ---------------------------------------------------------------------------

/** Logger de Nest que guarda mensaje y parámetros */
class CaptureLogger implements LoggerService {
  constructor(private readonly lines: string[]) {}
  private push(level: string, args: unknown[]) {
    this.lines.push([level, ...args.map((x) =>
      x instanceof Error ? `${x.message}\n${x.stack ?? ''}` : typeof x === 'string' ? x : JSON.stringify(x))].join(' '));
  }
  log(...a: unknown[]) { this.push('log', a); }
  error(...a: unknown[]) { this.push('error', a); }
  warn(...a: unknown[]) { this.push('warn', a); }
  debug(...a: unknown[]) { this.push('debug', a); }
  verbose(...a: unknown[]) { this.push('verbose', a); }
  fatal(...a: unknown[]) { this.push('fatal', a); }
}

// Dos veces: con un logger propio, y con el ConsoleLogger de producción, que escribe en
// process.stdout/stderr. En ambos se captura además todo stdout, stderr y console.
describe.each(['CaptureLogger', 'ConsoleLogger'])('Aranceles (e2e) - logs con %s', (kind) => {
  const lines: string[] = [];
  /** Excepciones que recibe el filtro: prueban que la interna sí traía el dato */
  const seen: unknown[] = [];
  let app: INestApplication<App>;
  let filterSpy: jest.SpyInstance;
  let cat: Named;

  let n = 0;
  const hex = randomBytes(2).toString('hex').toUpperCase();
  const used: string[] = [];
  const sentinel = () => {
    const s = `ZZ-CENTINELA-${String(++n).padStart(2, '0')}-${hex}`;
    used.push(s);
    return s;
  };
  /** Precio de 9 dígitos: en un log no puede aparecer por azar */
  const sentinelPrice = () => {
    const p = 910_000_000 + Math.floor(Math.random() * 80_000_000);
    used.push(String(p));
    return p;
  };

  beforeAll(async () => {
    await resetPricing();
    // El spy va antes de crear la app: Nest guarda la referencia a `catch` al registrarlo
    const original = Object.getOwnPropertyDescriptor(AllExceptionsFilter.prototype, 'catch')!
      .value as (this: AllExceptionsFilter, ...args: Parameters<AllExceptionsFilter['catch']>) => void;
    filterSpy = jest.spyOn(AllExceptionsFilter.prototype, 'catch').mockImplementation(function (
      this: AllExceptionsFilter, exception, host,
    ) {
      seen.push(exception);
      return original.call(this, exception, host);
    });
    await capture(async () => { // también para que el arranque no ensucie la salida de jest
      app = await createApp(kind === 'CaptureLogger' ? new CaptureLogger(lines) : new ConsoleLogger());
    });
    cat = await newCategory(() => app, USERS.aAdmin);
  });

  afterAll(async () => {
    await app?.close();
    filterSpy?.mockRestore();
    await restoreFixtureState();
  });

  /** Lo escrito durante fn, por cualquier vía, sin los rid ni los colores */
  async function capture(fn: () => Promise<unknown>): Promise<string> {
    const start = lines.length;
    const grab = (...a: unknown[]) => { lines.push(a.map(String).join(' ')); };
    const write = (c: unknown) => { lines.push(typeof c === 'string' ? c : Buffer.from(c as Uint8Array).toString()); return true; };
    const spies: jest.SpyInstance[] = [
      ...(['log', 'info', 'warn', 'error', 'debug'] as const).map((m) => jest.spyOn(console, m).mockImplementation(grab)),
      jest.spyOn(process.stdout, 'write').mockImplementation(write),
      jest.spyOn(process.stderr, 'write').mockImplementation(write),
    ];
    try {
      await fn();
      // Control positivo, en cada captura: las cuatro vías están realmente interceptadas
      new Logger('QA').warn('control-logger');
      console.log('control-console');
      process.stdout.write('control-stdout');
      process.stderr.write('control-stderr');
    } finally {
      spies.forEach((x) => x.mockRestore());
    }
    const text = lines.slice(start).join('\n');
    for (const control of ['control-logger', 'control-console', 'control-stdout', 'control-stderr']) {
      expect(text).toContain(control);
    }
    const ansi = new RegExp(`${cp(27)}\\[[0-9;]*m`, 'g');
    return text.replace(ansi, '').replace(/rid=[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/g, 'rid=');
  }

  function expectClean(text: string) {
    expect(used.filter((s) => text.includes(s))).toEqual([]);
    expect(text).not.toMatch(/centinela|[?&]q=|q%5B/i);
    expect(text).not.toMatch(/select |insert into|update "|failed query|params:|ilike|\$1/i);
    expect(text).not.toMatch(/\bat .+\.(t|j)s:\d+/);
  }

  const search = (q: string, path = '/services') => `${path}?q=${encodeURIComponent(q)}`;

  it.each<[string, () => string, boolean, number, RegExp | null]>([
    ['200', () => search(sentinel()), true, 200, null],
    ['400 por largo', () => search(sentinel().padEnd(101, 'x')), true, 400, /GET \/services 400 rid=/],
    ['400 por carácter de control', () => search(sentinel() + cp(0)), true, 400, /GET \/services 400 rid=/],
    ['401 sin token', () => search(sentinel()), false, 401, /GET \/services 401 rid=/],
    ['404 de ruta inexistente', () => search(sentinel(), '/no-existe'), true, 404, /GET \/no-existe 404 rid=/],
  ])('búsqueda ?q= con %s: el texto no llega a los logs', async (_n, path, withToken, status, line) => {
    const text = await capture(async () => {
      const res = await send(() => app, withToken ? tokenOf(() => app, USERS.aAdmin) : null, ['get', path()]);
      expect(res.status).toBe(status);
    });
    if (line) expect(text).toMatch(line);
    else expect(text).not.toMatch(/rid=/); // los 200 no se loguean
    expectClean(text);
  });

  it('búsqueda ?q= con 500 real de Postgres: la excepción trae el texto, el log no', async () => {
    const q = sentinel();
    const before = seen.length;
    const text = await capture(async () => {
      const { result, terminated } = await withAppQueryKilled(
        () => send(() => app, tokenOf(() => app, USERS.aAdmin), ['get', search(q)]),
        // 'terminate' aquí bota el proceso: ver el describe de conexión cortada, al final
        { table: 'services', mode: 'cancel' },
      );
      expect(terminated).toBe(1);
      expect(result.status).toBe(500);
      expect(result.body).toEqual({ statusCode: 500, message: 'Error interno del servidor' });
    });
    expect(seen).toHaveLength(before + 1);
    expect((seen[before] as Error).message).toContain(q); // no pasa en vacío
    expect(text).toMatch(/GET \/services 500 pg=57014 rid=/);
    expectClean(text);
    // La conexión y el pool siguen sirviendo
    await as(() => app, USERS.aAdmin).get('/services');
  });

  it('nombres, códigos y precios al crear y editar, con éxito y con error: nada llega a los logs', async () => {
    const admin = as(() => app, USERS.aAdmin);
    const text = await capture(async () => {
      const service = { name: sentinel(), code: sentinel(), kind: 'clinical', categoryId: cat.id };
      const s = await admin.post('/services', service);
      expect(s).toMatchObject({ name: service.name, code: service.code }); // el dato sí viajó
      await admin.post('/services', { ...service, code: sentinel() }, 409);
      await admin.post('/services', { ...service, name: sentinel() + cp(0) }, 400);
      await admin.post('/services', { ...service, [sentinel()]: sentinel() }, 400);
      await admin.patch(`/services/${s.id}`, { name: sentinel(), code: sentinel() });
      await admin.patch(`/services/${s.id}`, { code: sentinel().padEnd(31, 'x') }, 400);
      const l = await admin.post('/price-lists', { name: sentinel(), vrValueClp: 1000 });
      await admin.patch(`/price-lists/${l.id}`, { name: sentinel() });
      await admin.patch(`/price-lists/${l.id}`, { name: `${sentinel()}${cp(10)}x` }, 400);
      const item = `/price-lists/${l.id}/items/${s.id}`;
      const price = sentinelPrice();
      expect((await admin.put(item, fixed(price))).effectivePriceClp).toBe(price);
      await admin.put(item, { ...fixed(sentinelPrice()), vrUnits: 1 }, 400);
      await admin.patch(`/services/${s.id}/archive`);
      await admin.put(item, fixed(sentinelPrice()), 409);
    });
    // Una línea por cada respuesta de error: la captura recibe lo que loguea la app
    expect(text.match(/\d{3} rid=/g)).toHaveLength(7);
    expect(text).toMatch(/POST \/services 409 rid=/);
    expect(text).toMatch(/PUT \/price-lists\/:id\/items\/:serviceId 409 rid=/);
    expectClean(text);
  });
});

// BUG ABIERTO (DatabaseService, anterior a OMNI-53): si Postgres corta la conexión durante
// withClinic (reinicio, pg_terminate_backend), el cliente emite 'error' sin que nadie
// escuche y Node termina el proceso de la API. Reproducirlo de verdad botaría a jest, así
// que se comprueba la causa: que haya quien escuche. it.failing: pasa mientras el bug
// exista y FALLA cuando se corrija; entonces hay que cambiarlo por it.
describe('Aranceles (e2e) - conexión cortada por Postgres', () => {
  const app = useApp();

  it.failing('la conexión en uso por withClinic y el pool tienen quien escuche sus errores', async () => {
    const u = USERS.aAdmin;
    const connect = jest.spyOn(Pool.prototype, 'connect');
    let listeners: number[] = [];
    try {
      await app().get(DatabaseService).withClinic({ clinicId: u.clinicId, userId: u.id }, async () => {
        const client = await (connect.mock.results[0].value as unknown as Promise<PoolClient>);
        const pool = connect.mock.contexts[0] as unknown as Pool;
        listeners = [client.listenerCount('error'), pool.listenerCount('error')];
      });
    } finally {
      connect.mockRestore();
    }
    expect(listeners.map((n) => n > 0)).toEqual([true, true]);
  });
});
