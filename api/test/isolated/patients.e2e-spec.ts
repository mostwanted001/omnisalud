/**
 * Pacientes (e2e) contra omnisalud_test, siempre a través de la API.
 * Correr con: npm run test:e2e:isolated
 *
 * - Los pacientes se crean por la API; globalSetup borra los de A/B antes de la
 *   suite (por eso los correlativos de A y B empiezan en 1) y globalTeardown al final.
 * - Tokens firmados con la clave real de la app (JwtService): el guard igual consulta
 *   la membresía vigente en la BD. Así no se gastan logins (5/min) ni tiempo de argon2.
 * - Throttler: 100 requests/min por handler, IP e instancia de la app → cada describe
 *   levanta su propia app. Todas comparten un logger que guarda lo que la API loguea;
 *   el último describe verifica que no aparezcan datos de pacientes.
 */
import { randomBytes } from 'node:crypto';
import { Test } from '@nestjs/testing';
import { INestApplication, type LoggerService } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import request from 'supertest';
import { App } from 'supertest/types';
import { AppModule } from '../../src/app.module';
import { configureApp } from '../../src/app.setup';
import { computeRutCheckDigit } from '../../../shared/src/rut';
import { CLINIC_B, USERS, restoreFixtureState, setMemberRole, type FixtureUser } from './fixtures';

// ---------------------------------------------------------------------------
// Infraestructura
// ---------------------------------------------------------------------------

/** Logger de Nest que guarda todo lo que se loguea (mensaje y parámetros) */
class CaptureLogger implements LoggerService {
  readonly lines: string[] = [];
  private push(level: string, message: unknown, params: unknown[]) {
    const all = [message, ...params].map((x) =>
      x instanceof Error ? `${x.name}: ${x.message}\n${x.stack ?? ''}` : typeof x === 'string' ? x : JSON.stringify(x),
    );
    this.lines.push(`${level} ${all.join(' ')}`);
  }
  log(m: unknown, ...p: unknown[]) { this.push('log', m, p); }
  error(m: unknown, ...p: unknown[]) { this.push('error', m, p); }
  warn(m: unknown, ...p: unknown[]) { this.push('warn', m, p); }
  debug(m: unknown, ...p: unknown[]) { this.push('debug', m, p); }
  verbose(m: unknown, ...p: unknown[]) { this.push('verbose', m, p); }
  fatal(m: unknown, ...p: unknown[]) { this.push('fatal', m, p); }
}

const logger = new CaptureLogger();
/** Lo que se escriba por console durante la suite (no debería haber nada de pacientes) */
const consoleLines: string[] = [];
/** Datos de pacientes y búsquedas usados en la suite: no deben aparecer en logs */
const sensitive = new Set<string>();

/** Solo valores largos: uno corto ("0012") puede aparecer en un log por azar */
const MIN_SENSITIVE_LENGTH = 8;
function remember(...values: unknown[]) {
  for (const v of values) {
    if (typeof v === 'string' && v.length >= MIN_SENSITIVE_LENGTH) sensitive.add(v);
  }
}

async function createApp(): Promise<INestApplication<App>> {
  const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
  const app = moduleRef.createNestApplication<INestApplication<App>>({ logger });
  configureApp(app);
  await app.init();
  return app;
}

/** Levanta una app propia para el describe y la cierra al final */
function useApp(): { app: () => INestApplication<App> } {
  let app: INestApplication<App>;
  beforeAll(async () => {
    app = await createApp();
  });
  afterAll(async () => {
    await app?.close();
  });
  return { app: () => app };
}

function expectNoLeaks(body: unknown) {
  const text = JSON.stringify(body ?? '');
  // \b: "relation" no debe calzar con guardianRelationship. Un 400 que nombra la
  // propiedad rechazada (p. ej. "property clinicId should not exist") no es fuga.
  expect(text).not.toMatch(/postgres|\brelation\b|syntax error|duplicate key|violates|\bconstraint\b|failed query|select /i);
  expect(text).not.toMatch(/\bat .+\.(t|j)s:\d+/);
  expect(text).not.toMatch(/clinic_id|created_by|internal_number|patients_[a-z_]+/);
}

/** Respuestas exitosas: nunca columnas internas (clínica ni autor) */
function expectNoInternalFields(p: Record<string, unknown>) {
  for (const k of ['clinicId', 'clinic_id', 'createdBy', 'created_by']) {
    expect(p).not.toHaveProperty(k);
  }
}

// ---------------------------------------------------------------------------
// Datos
// ---------------------------------------------------------------------------

const RUN = Date.now().toString(36).toUpperCase().slice(-5);
/** Corazón + selector de variación: se ve como uno, pero Postgres cuenta 2 caracteres */
const HEART = String.fromCodePoint(0x2764, 0xfe0f);
let seq = 0;

/** RUT válido normalizado ("12345678-5") para un cuerpo dado */
function rut(body: number): string {
  return `${body}-${computeRutCheckDigit(String(body))}`;
}

/** Mismo RUT con puntos y dígito verificador en minúscula ("12.345.678-k") */
function rutDotted(body: number): string {
  const dv = computeRutCheckDigit(String(body)).toLowerCase();
  return `${String(body).replace(/\B(?=(\d{3})+(?!\d))/g, '.')}-${dv}`;
}

/** RUT con dígito verificador incorrecto */
function rutBadDv(body: number): string {
  const dv = computeRutCheckDigit(String(body));
  return `${body}-${dv === '1' ? '2' : '1'}`;
}

let rutBody = 11_000_000 + Math.floor(Math.random() * 1_000_000);
function nextRutBody(): number {
  return ++rutBody;
}

/** Primer cuerpo >= start cuyo dígito verificador es K */
function rutBodyWithK(start: number): number {
  let b = start;
  while (computeRutCheckDigit(String(b)) !== 'K') b++;
  return b;
}

type Body = Record<string, unknown>;

/** Body válido mínimo (pasaporte único) */
function patientBody(over: Body = {}): Body {
  const n = ++seq;
  return {
    documentType: 'pasaporte',
    documentNumber: `QA${RUN}P${n}`,
    firstName: `Nombreqa${RUN}${n}`,
    lastName: `Apellidoqa${RUN}${n}`,
    ...over,
  };
}

// ---------------------------------------------------------------------------
// Requests
// ---------------------------------------------------------------------------

/** Token firmado con la clave real de la app (síncrono, para encadenar .expect) */
function tokenOf(app: INestApplication<App>, u: FixtureUser): string {
  return app.get(JwtService).sign({ sub: u.id, cid: u.clinicId, role: u.role });
}

function post(app: INestApplication<App>, u: FixtureUser, body: Body): request.Test {
  remember(body.firstName, body.lastName, body.documentNumber, body.email, body.mobilePhone, body.notes);
  return request(app.getHttpServer())
    .post('/patients')
    .set('Authorization', `Bearer ${tokenOf(app, u)}`)
    .send(body);
}

function patch(app: INestApplication<App>, u: FixtureUser, id: string, body: Body, suffix = ''): request.Test {
  remember(body.firstName, body.lastName, body.documentNumber, body.email, body.mobilePhone, body.notes);
  return request(app.getHttpServer())
    .patch(`/patients/${id}${suffix}`)
    .set('Authorization', `Bearer ${tokenOf(app, u)}`)
    .send(body);
}

function get(app: INestApplication<App>, u: FixtureUser, id: string): request.Test {
  return request(app.getHttpServer())
    .get(`/patients/${id}`)
    .set('Authorization', `Bearer ${tokenOf(app, u)}`);
}

function list(app: INestApplication<App>, u: FixtureUser, query: Record<string, string | number | boolean> = {}): request.Test {
  if (typeof query.q === 'string') remember(query.q);
  return request(app.getHttpServer())
    .get('/patients')
    .query(query)
    .set('Authorization', `Bearer ${tokenOf(app, u)}`);
}

/** POST /patients/search. body sin tipo estricto: también se prueban cuerpos inválidos */
function search(app: INestApplication<App>, u: FixtureUser, body: object = {}): request.Test {
  if ('q' in body) remember(body.q);
  return request(app.getHttpServer())
    .post('/patients/search')
    .set('Authorization', `Bearer ${tokenOf(app, u)}`)
    .send(body);
}

type Find = (app: INestApplication<App>, u: FixtureUser, filters?: Record<string, string | number | boolean>) => request.Test;
/** Las dos formas de listar: deben cumplir exactamente los mismos casos */
const LISTINGS: [string, Find][] = [['GET /patients', list], ['POST /patients/search', search]];

function archive(app: INestApplication<App>, u: FixtureUser, id: string): request.Test {
  return patch(app, u, id, {}, '/archive');
}

function unarchive(app: INestApplication<App>, u: FixtureUser, id: string): request.Test {
  return patch(app, u, id, {}, '/unarchive');
}

type Created = { id: string; internalNumber: number; [k: string]: unknown };

/** Crea un paciente y devuelve el cuerpo de la respuesta (exige 201) */
async function create(app: INestApplication<App>, u: FixtureUser, over: Body = {}): Promise<Created> {
  const res = await post(app, u, patientBody(over));
  expect(res.status).toBe(201);
  return res.body as Created;
}

/** Todos los ids visibles en el listado (recorre todas las páginas) */
async function allIds(
  find: Find, app: INestApplication<App>, u: FixtureUser, query: Record<string, string | number | boolean> = {},
) {
  const ids: string[] = [];
  for (let page = 1; page <= 100; page++) {
    const res = await find(app, u, { ...query, limit: 50, page }).expect(200);
    ids.push(...(res.body.items as { id: string }[]).map((p) => p.id));
    if (page * 50 >= res.body.total) break;
  }
  return ids;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// Consola: cualquier cosa escrita fuera del logger de Nest también se revisa
let consoleSpies: jest.SpyInstance[] = [];
beforeAll(() => {
  const grab = (...a: unknown[]) => { consoleLines.push(a.map(String).join(' ')); };
  consoleSpies = [
    jest.spyOn(console, 'log').mockImplementation(grab),
    jest.spyOn(console, 'warn').mockImplementation(grab),
    jest.spyOn(console, 'error').mockImplementation(grab),
  ];
});

afterAll(async () => {
  consoleSpies.forEach((s) => s.mockRestore());
  await restoreFixtureState();
});

// ---------------------------------------------------------------------------
// Casos
// ---------------------------------------------------------------------------

describe('Pacientes (e2e) - correlativo por clínica', () => {
  const { app } = useApp();

  it('A y B empiezan en 1 y son independientes', async () => {
    const a1 = await create(app(), USERS.aAdmin);
    const b1 = await create(app(), USERS.bAdmin);
    const a2 = await create(app(), USERS.aReception);
    expect(a1.internalNumber).toBe(1);
    expect(b1.internalNumber).toBe(1);
    expect(a2.internalNumber).toBe(2);
  });

  it('20 altas concurrentes en la misma clínica → consecutivos, sin huecos, sin duplicados, sin 500', async () => {
    const before = await list(app(), USERS.bAdmin, { limit: 1 }).expect(200);
    const startTotal = before.body.total as number; // B solo tiene activos aquí (nadie archivó)

    const responses = await Promise.all(
      Array.from({ length: 20 }, (_, i) => post(app(), i % 2 ? USERS.bAdmin : USERS.bReception, patientBody())),
    );
    expect(responses.map((r) => r.status)).toEqual(Array(20).fill(201));
    const numbers = responses.map((r) => r.body.internalNumber as number).sort((x, y) => x - y);
    expect(new Set(numbers).size).toBe(20);
    expect(numbers).toEqual(Array.from({ length: 20 }, (_, i) => startTotal + 1 + i));
  });
});

describe('Pacientes (e2e) - aislamiento A/B', () => {
  const { app } = useApp();
  const sharedRut = nextRutBody();
  const onlyBRut = nextRutBody();
  let pA: Created;
  let pB: Created;
  let pBOnly: Created;
  const bName = `Exclusivob${RUN}`;

  beforeAll(async () => {
    pB = await create(app(), USERS.bAdmin, { documentType: 'rut', documentNumber: rut(sharedRut), firstName: bName });
    pBOnly = await create(app(), USERS.bAdmin, { documentType: 'rut', documentNumber: rut(onlyBRut) });
  });

  it('el mismo RUT en A y en B → 201 en ambas', async () => {
    pA = await create(app(), USERS.aAdmin, { documentType: 'rut', documentNumber: rutDotted(sharedRut) });
    expect(pA.documentNumber).toBe(rut(sharedRut));
    expect(pB.id).not.toBe(pA.id);
  });

  it('GET de un paciente de B con token de A → 404, igual que un id inexistente', async () => {
    const res = await get(app(), USERS.aAdmin, pB.id).expect(404);
    const ghost = await get(app(), USERS.aAdmin, '9f1c2b3a-4d5e-4f60-8a7b-0c1d2e3f4a5b').expect(404);
    expect(res.body).toEqual(ghost.body);
    expect(JSON.stringify(res.body)).not.toContain(bName);
    expectNoLeaks(res.body);
  });

  it.each([
    ['admin', USERS.aAdmin],
    ['reception', USERS.aReception],
  ])('PATCH de un paciente de B con token de A (%s) → 404', async (_r, u) => {
    const res = await patch(app(), u, pB.id, { firstName: `Hackeadoqa${RUN}` }).expect(404);
    expectNoLeaks(res.body);
  });

  it('archive y unarchive de un paciente de B con admin de A → 404', async () => {
    expectNoLeaks((await archive(app(), USERS.aAdmin, pB.id).expect(404)).body);
    expectNoLeaks((await unarchive(app(), USERS.aAdmin, pB.id).expect(404)).body);
  });

  it('el paciente de B quedó intacto (visto con token de B)', async () => {
    const res = await get(app(), USERS.bAdmin, pB.id).expect(200);
    expect(res.body.firstName).toBe(bName);
    expect(res.body.isActive).toBe(true);
  });

  describe.each(LISTINGS)('%s', (_route, find) => {
    it('listado de A (activos y archivados, todas las páginas) nunca trae pacientes de B', async () => {
      const active = await allIds(find, app(), USERS.aAdmin);
      const archived = await allIds(find, app(), USERS.aAdmin, { archived: true });
      expect(active).toContain(pA.id);
      for (const id of [pB.id, pBOnly.id]) {
        expect(active).not.toContain(id);
        expect(archived).not.toContain(id);
      }
    });

    it.each([
      ['RUT exacto normalizado', () => rut(onlyBRut)],
      ['RUT con puntos', () => rutDotted(onlyBRut)],
      ['cuerpo del RUT', () => String(onlyBRut)],
      ['nombre del paciente de B', () => bName],
    ])('q = %s de un paciente de B → 0 resultados para A, y B sí lo encuentra', async (_n, q) => {
      const res = await find(app(), USERS.aAdmin, { q: q() }).expect(200);
      expect(res.body.total).toBe(0);
      expect(res.body.items).toEqual([]);
      expect((await find(app(), USERS.bAdmin, { q: q() }).expect(200)).body.total).toBe(1);
    });

    it('q = RUT compartido, con o sin puntos → A solo ve su propio paciente', async () => {
      for (const q of [rut(sharedRut), rutDotted(sharedRut)]) {
        const res = await find(app(), USERS.aAdmin, { q }).expect(200);
        expect((res.body.items as { id: string }[]).map((p) => p.id)).toEqual([pA.id]);
      }
    });

    it('q = internal_number de pacientes de B → nunca devuelve sus ids', async () => {
      for (const p of [pB, pBOnly]) {
        const res = await find(app(), USERS.aAdmin, { q: String(p.internalNumber) }).expect(200);
        const ids = (res.body.items as { id: string }[]).map((x) => x.id);
        expect(ids).not.toContain(pB.id);
        expect(ids).not.toContain(pBOnly.id);
      }
    });
  });
});

describe('Pacientes (e2e) - documento: RUT, pasaporte y duplicados', () => {
  const { app } = useApp();

  it('RUT con dígito verificador malo → 400', async () => {
    const res = await post(app(), USERS.aAdmin, patientBody({ documentType: 'rut', documentNumber: rutBadDv(nextRutBody()) })).expect(400);
    expectNoLeaks(res.body);
  });

  it('RUT con puntos y k minúscula → 201 y se guarda normalizado (sin puntos, K mayúscula)', async () => {
    const body = rutBodyWithK(nextRutBody());
    rutBody = body + 1;
    const input = rutDotted(body);
    expect(input).toMatch(/\./);
    expect(input.endsWith('-k')).toBe(true);
    const p = await create(app(), USERS.aAdmin, { documentType: 'rut', documentNumber: input });
    expect(p.documentNumber).toBe(`${body}-K`);
    expect((await get(app(), USERS.aAdmin, p.id).expect(200)).body.documentNumber).toBe(`${body}-K`);
  });

  it('pasaporte con letras → 201 (en mayúsculas)', async () => {
    const p = await create(app(), USERS.aAdmin, { documentType: 'pasaporte', documentNumber: `ab${RUN}x9`.toLowerCase() });
    expect(p.documentNumber).toBe(`AB${RUN}X9`);
  });

  it('documento duplicado en la misma clínica → 409 genérico que no revela al paciente', async () => {
    const body = nextRutBody();
    const first = await create(app(), USERS.aAdmin, { documentType: 'rut', documentNumber: rut(body), firstName: `Original${RUN}` });
    const res = await post(app(), USERS.aReception, patientBody({ documentType: 'rut', documentNumber: rutDotted(body) })).expect(409);
    expect(res.body.message).toBe('Ya existe un paciente con ese documento en la clínica');
    expect(Object.keys(res.body).sort()).toEqual(['error', 'message', 'statusCode']);
    const text = JSON.stringify(res.body);
    expect(text).not.toContain(first.id);
    expect(text).not.toContain(`Original${RUN}`);
    expect(text).not.toContain(rut(body));
    expectNoLeaks(res.body);
  });

  it('pasaporte duplicado escrito en minúsculas → 409 (se compara normalizado)', async () => {
    const doc = `DUP${RUN}`;
    await create(app(), USERS.aAdmin, { documentType: 'pasaporte', documentNumber: doc });
    await post(app(), USERS.aAdmin, patientBody({ documentType: 'pasaporte', documentNumber: doc.toLowerCase() })).expect(409);
  });

  it('PATCH que cambia el documento a uno existente → 409 genérico', async () => {
    const taken = rut(nextRutBody());
    await create(app(), USERS.aAdmin, { documentType: 'rut', documentNumber: taken });
    const other = await create(app(), USERS.aAdmin);
    const res = await patch(app(), USERS.aAdmin, other.id, { documentType: 'rut', documentNumber: taken }).expect(409);
    expect(res.body.message).toBe('Ya existe un paciente con ese documento en la clínica');
    expectNoLeaks(res.body);
  });

  it('mismo pasaporte en A y en B → 201 en ambas', async () => {
    const doc = `AB${RUN}MIX`;
    await create(app(), USERS.aAdmin, { documentNumber: doc });
    await create(app(), USERS.bAdmin, { documentNumber: doc });
  });
});

describe('Pacientes (e2e) - búsqueda', () => {
  const { app } = useApp();
  const tag = `Comodinqa${RUN}`;
  const created: Record<string, { id: string; internalNumber: number }> = {};

  beforeAll(async () => {
    const names: Record<string, string> = {
      pct: 'Por%ciento', pctCtl: 'PorXciento',
      und: 'Guion_bajo', undCtl: 'GuionXbajo',
      bs: 'Barra\\inv', bsCtl: 'Barrainv',
    };
    for (const [k, firstName] of Object.entries(names)) {
      created[k] = await create(app(), USERS.aAdmin, { firstName, lastName: tag });
    }
  });

  const idsOf = (res: request.Response) => (res.body.items as { id: string }[]).map((p) => p.id);

  describe.each(LISTINGS)('%s', (_route, find) => {
    it('control: q = apellido común → los 6', async () => {
      const res = await find(app(), USERS.aAdmin, { q: tag }).expect(200);
      expect(res.body.total).toBe(6);
    });

    it('q = nombre y apellido, sin distinguir mayúsculas → solo ese paciente', async () => {
      const res = await find(app(), USERS.aAdmin, { q: `barrainv ${tag.toLowerCase()}` }).expect(200);
      expect(idsOf(res)).toEqual([created.bsCtl.id]);
    });

    it.each([
      ['%', 'pct'],
      ['_', 'und'],
      ['\\', 'bs'],
      ['Por%', 'pct'],
      ['Por%ciento', 'pct'],
      ['Guion_bajo', 'und'],
      ['Barra\\inv', 'bs'],
      ['%ciento', 'pct'],
    ])('q = %j es literal: solo el paciente que lo contiene', async (q, key) => {
      const res = await find(app(), USERS.aAdmin, { q, limit: 50 }).expect(200);
      expect(idsOf(res)).toEqual([created[key].id]);
      expect(res.body.total).toBe(1);
    });

    it('q de solo dígitos encuentra por internal_number (también con ceros a la izquierda)', async () => {
      const p = created.pctCtl;
      for (const q of [String(p.internalNumber), `00${p.internalNumber}`]) {
        const res = await find(app(), USERS.aAdmin, { q, limit: 50 }).expect(200);
        expect(idsOf(res)).toContain(p.id);
      }
    });

    it('q enorme de dígitos (fuera de int4) → 200 sin error de Postgres', async () => {
      const res = await find(app(), USERS.aAdmin, { q: '99999999999999999999' }).expect(200);
      expectNoLeaks(res.body);
    });
  });
});

describe('Pacientes (e2e) - roles y archivado', () => {
  const { app } = useApp();
  let target: { id: string };

  beforeAll(async () => {
    target = await create(app(), USERS.aAdmin);
  });

  afterEach(async () => {
    await restoreFixtureState();
  });

  it.each([
    ['reception', USERS.aReception],
    ['dentist', USERS.aToggle],
    ['assistant', USERS.aRoleChange],
    ['admin', USERS.aAdmin],
  ])('%s: puede crear, ver, listar, buscar y editar', async (_r, u) => {
    const p = await create(app(), u);
    await get(app(), u, p.id).expect(200);
    await list(app(), u).expect(200);
    const found = await search(app(), u, { q: p.documentNumber }).expect(200);
    expect((found.body.items as { id: string }[]).map((x) => x.id)).toEqual([p.id]);
    const res = await patch(app(), u, p.id, { notes: `Nota de prueba ${RUN}` }).expect(200);
    expect(res.body.notes).toBe(`Nota de prueba ${RUN}`);
  });

  it.each([
    ['reception', USERS.aReception],
    ['dentist', USERS.aToggle],
    ['assistant', USERS.aRoleChange],
  ])('%s: archive y unarchive → 403 y el paciente no cambia', async (_r, u) => {
    expectNoLeaks((await archive(app(), u, target.id).expect(403)).body);
    expectNoLeaks((await unarchive(app(), u, target.id).expect(403)).body);
    expect((await get(app(), USERS.aAdmin, target.id).expect(200)).body.isActive).toBe(true);
  });

  it('admin: archive y unarchive funcionan y son idempotentes (updated_at no cambia si ya estaba)', async () => {
    const a1 = await archive(app(), USERS.aAdmin, target.id).expect(200);
    expect(a1.body.isActive).toBe(false);
    await sleep(15);
    const a2 = await archive(app(), USERS.aAdmin, target.id).expect(200);
    expect(a2.body.isActive).toBe(false);
    expect(a2.body.updatedAt).toBe(a1.body.updatedAt);

    await sleep(15);
    const u1 = await unarchive(app(), USERS.aAdmin, target.id).expect(200);
    expect(u1.body.isActive).toBe(true);
    expect(Date.parse(u1.body.updatedAt)).toBeGreaterThan(Date.parse(a1.body.updatedAt));
    await sleep(15);
    const u2 = await unarchive(app(), USERS.aAdmin, target.id).expect(200);
    expect(u2.body.isActive).toBe(true);
    expect(u2.body.updatedAt).toBe(u1.body.updatedAt);
  });

  it('PATCH cambia updated_at (comparado con GET antes y después); created_at no cambia', async () => {
    const before = (await get(app(), USERS.aAdmin, target.id).expect(200)).body;
    await sleep(15);
    const res = await patch(app(), USERS.aAdmin, target.id, { occupation: `Oficio${RUN}` }).expect(200);
    const after = (await get(app(), USERS.aAdmin, target.id).expect(200)).body;
    expect(Date.parse(after.updatedAt)).toBeGreaterThan(Date.parse(before.updatedAt));
    expect(after.updatedAt).toBe(res.body.updatedAt);
    expect(after.createdAt).toBe(before.createdAt);
    expect(after.internalNumber).toBe(before.internalNumber);
  });

  it('un rol bajado en la BD (admin → reception) pierde archive con el mismo token', async () => {
    // aRoleChange es assistant; se sube a admin, archiva, y se vuelve a bajar
    await setMemberRole(USERS.aRoleChange.id, 'admin');
    await archive(app(), USERS.aRoleChange, target.id).expect(200);
    await setMemberRole(USERS.aRoleChange.id, 'reception');
    await unarchive(app(), USERS.aRoleChange, target.id).expect(403);
    await unarchive(app(), USERS.aAdmin, target.id).expect(200);
  });
});

describe('Pacientes (e2e) - paginación y archivados', () => {
  const { app } = useApp();
  const tag = `Paginaqa${RUN}`;
  const ids: string[] = [];
  const archivedIds: string[] = [];

  beforeAll(async () => {
    // 25 pacientes con el mismo apellido; varios con el mismo nombre (desempate por id)
    for (let i = 0; i < 25; i++) {
      const p = await create(app(), USERS.aAdmin, { lastName: tag, firstName: i % 3 === 0 ? 'Mismo' : `Nombre${String(i).padStart(2, '0')}` });
      ids.push(p.id);
    }
    for (const id of ids.slice(0, 3)) {
      await archive(app(), USERS.aAdmin, id).expect(200);
      archivedIds.push(id);
    }
  });

  const idsOf = (res: request.Response) => (res.body.items as { id: string }[]).map((p) => p.id);

  describe.each(LISTINGS)('%s', (_route, find) => {
    it('limit por defecto 20, total correcto, page y limit en la respuesta', async () => {
      const res = await find(app(), USERS.aAdmin, { q: tag }).expect(200);
      expect(res.body.items).toHaveLength(20);
      expect(res.body.total).toBe(22);
      expect(res.body.page).toBe(1);
      expect(res.body.limit).toBe(20);
    });

    it('page 2 trae el resto; limit 50 es el máximo y coincide con páginas concatenadas', async () => {
      const p1 = await find(app(), USERS.aAdmin, { q: tag }).expect(200);
      const p2 = await find(app(), USERS.aAdmin, { q: tag, page: 2 }).expect(200);
      const all = await find(app(), USERS.aAdmin, { q: tag, limit: 50 }).expect(200);
      expect(p2.body.items).toHaveLength(2);
      expect([...idsOf(p1), ...idsOf(p2)]).toEqual(idsOf(all));
      expect(new Set(idsOf(all)).size).toBe(22);
    });

    it('page fuera de rango → items vacío con el total real', async () => {
      const res = await find(app(), USERS.aAdmin, { q: tag, page: 9 }).expect(200);
      expect(res.body.items).toEqual([]);
      expect(res.body.total).toBe(22);
    });

    it('orden estable: apellido, nombre, id (repetir da el mismo orden)', async () => {
      const r1 = await find(app(), USERS.aAdmin, { q: tag, limit: 50 }).expect(200);
      const r2 = await find(app(), USERS.aAdmin, { q: tag, limit: 50 }).expect(200);
      expect(idsOf(r1)).toEqual(idsOf(r2));
      const items = r1.body.items as { id: string; firstName: string }[];
      const sorted = [...items].sort((x, y) =>
        x.firstName === y.firstName ? (x.id < y.id ? -1 : 1) : x.firstName < y.firstName ? -1 : 1);
      expect(items.map((p) => p.id)).toEqual(sorted.map((p) => p.id));
    });

    it('archived=true trae solo archivados; por defecto solo activos', async () => {
      const arch = await find(app(), USERS.aAdmin, { q: tag, archived: true, limit: 50 }).expect(200);
      expect(idsOf(arch).sort()).toEqual([...archivedIds].sort());
      expect((arch.body.items as { isActive: boolean }[]).every((p) => p.isActive === false)).toBe(true);
      const act = await find(app(), USERS.aAdmin, { q: tag, limit: 50 }).expect(200);
      expect((act.body.items as { isActive: boolean }[]).every((p) => p.isActive === true)).toBe(true);
      for (const id of archivedIds) expect(idsOf(act)).not.toContain(id);
      const explicit = await find(app(), USERS.aAdmin, { q: tag, archived: false, limit: 50 }).expect(200);
      expect(idsOf(explicit)).toEqual(idsOf(act));
    });

    it.each([
      ['limit=51', { limit: 51 }],
      ['limit=0', { limit: 0 }],
      ['limit=abc', { limit: 'abc' }],
      ['page=0', { page: 0 }],
      ['page=10001', { page: 10_001 }],
      ['archived=yes', { archived: 'yes' }],
      ['q de 101 caracteres', { q: 'x'.repeat(101) }],
      ['q con NUL', { q: 'QA\u0000nulo' }],
      ['q con salto de línea', { q: 'QA\nlínea' }],
      ['q = 100 corazones (200 caracteres en Postgres)', { q: HEART.repeat(100) }],
      ['parámetro extra clinicId', { clinicId: CLINIC_B.id }],
    ])('%s → 400', async (_n, query) => {
      const res = await find(app(), USERS.aAdmin, query as Record<string, string | number>).expect(400);
      expectNoLeaks(res.body);
    });
  });

  it('GET y POST search devuelven exactamente lo mismo para los mismos filtros', async () => {
    const cases: Record<string, string | number | boolean>[] = [
      {}, { q: tag }, { q: `  ${tag} ` }, { q: '' }, { q: tag, page: 2, limit: 7 }, { q: tag, archived: true },
    ];
    for (const filters of cases) {
      const viaGet = await list(app(), USERS.aAdmin, filters).expect(200);
      const viaPost = await search(app(), USERS.aAdmin, filters).expect(200);
      expect(viaPost.body).toEqual(viaGet.body);
    }
  });

  it('POST search sin body → 200 con los valores por defecto', async () => {
    const res = await request(app().getHttpServer())
      .post('/patients/search')
      .set('Authorization', `Bearer ${tokenOf(app(), USERS.aAdmin)}`)
      .expect(200);
    expect(res.body).toMatchObject({ page: 1, limit: 20 });
  });

  // Solo posibles en un body JSON: tipos que la query no puede expresar
  it.each([
    ['page null', { page: null }],
    ['limit null', { limit: null }],
    ['archived null', { archived: null }],
    ['q null', { q: null }],
    ['page texto', { page: '1' }],
    ['archived texto', { archived: 'true' }],
    ['page decimal', { page: 1.5 }],
    ['q objeto', { q: { a: 1 } }],
    ['body array vacío', []],
    ['body array con un filtro', [{ q: 'x' }]],
  ])('POST search con %s → 400', async (_n, body) => {
    const res = await search(app(), USERS.aAdmin, body);
    expectNoLeaks(res.body);
    expect(res.status).toBe(400);
  });
});

describe('Pacientes (e2e) - validación del body', () => {
  const { app } = useApp();
  let existing: { id: string };

  beforeAll(async () => {
    existing = await create(app(), USERS.aAdmin);
  });

  it.each([
    ['clinicId', { clinicId: CLINIC_B.id }],
    ['createdBy', { createdBy: USERS.bAdmin.id }],
    ['internalNumber', { internalNumber: 1 }],
    ['isActive', { isActive: false }],
    ['id', { id: '9f1c2b3a-4d5e-4f60-8a7b-0c1d2e3f4a5b' }],
    ['created_at', { createdAt: '2000-01-01T00:00:00Z' }],
  ])('POST con %s en el body → 400', async (_n, extra) => {
    const res = await post(app(), USERS.aAdmin, patientBody(extra)).expect(400);
    expectNoLeaks(res.body);
  });

  it.each([
    ['clinicId', { clinicId: CLINIC_B.id }],
    ['createdBy', { createdBy: USERS.bAdmin.id }],
    ['internalNumber', { internalNumber: 1 }],
    ['isActive', { isActive: false }],
    ['id', { id: '9f1c2b3a-4d5e-4f60-8a7b-0c1d2e3f4a5b' }],
  ])('PATCH con %s en el body → 400 y no cambia nada', async (_n, extra) => {
    const res = await patch(app(), USERS.aAdmin, existing.id, { notes: 'cambio', ...extra }).expect(400);
    expectNoLeaks(res.body);
    const after = (await get(app(), USERS.aAdmin, existing.id).expect(200)).body;
    expect(after.notes).toBeNull();
    expect(after.isActive).toBe(true);
  });

  const tomorrow = (() => {
    const d = new Date(Date.now() + 36 * 3600 * 1000);
    return d.toISOString().slice(0, 10);
  })();

  it.each([
    ['mobilePhone sin formato', { mobilePhone: '12345' }],
    ['mobilePhone fijo chileno', { mobilePhone: '+56212345678' }],
    ['mobilePhone con letras', { mobilePhone: '+569ABCDEFGH' }],
    ['email inválido', { email: 'no-es-un-email' }],
    ['birthDate futura (mañana)', { birthDate: tomorrow }],
    ['birthDate futura lejana', { birthDate: '2999-01-01' }],
    ['birthDate antes de 1900', { birthDate: '1899-12-31' }],
    ['birthDate inexistente', { birthDate: '2024-02-30' }],
    ['documentType desconocido', { documentType: 'dni' }],
    ['sexo fuera del enum', { sex: 'Z' }],
    ['insurance fuera del enum', { insurance: 'otra-cosa' }],
    ['firstName vacío', { firstName: '   ' }],
    ['firstName numérico', { firstName: 123 }],
    ['firstName de 101', { firstName: 'a'.repeat(101) }],
    ['lastName de 101', { lastName: 'a'.repeat(101) }],
    ['socialName de 101', { socialName: 'a'.repeat(101) }],
    ['notes de 1001', { notes: 'a'.repeat(1001) }],
    ['address de 201', { address: 'a'.repeat(201) }],
    ['guardianRelationship de 51', { guardianRelationship: 'a'.repeat(51) }],
    ['email de 255+', { email: `${'a'.repeat(250)}@qa.test` }],
    ['documentNumber pasaporte de 21', { documentNumber: 'A'.repeat(21) }],
    // 50 KB: bajo el límite de body de Express (100 KB, que daría 413), prueba el DTO
    ['string gigante (50 KB)', { notes: 'a'.repeat(50_000) }],
  ])('POST con %s → 400', async (_n, over) => {
    const res = await post(app(), USERS.aAdmin, patientBody(over)).expect(400);
    expectNoLeaks(res.body);
  });

  it('POST sin lastName → 400', async () => {
    const body = patientBody();
    delete body.lastName;
    await post(app(), USERS.aAdmin, body).expect(400);
  });

  it('respuestas de POST, GET, PATCH y listado no exponen clinicId ni createdBy', async () => {
    const created = await create(app(), USERS.aAdmin);
    expectNoInternalFields(created);
    expectNoInternalFields((await get(app(), USERS.aAdmin, created.id).expect(200)).body);
    expectNoInternalFields((await patch(app(), USERS.aAdmin, created.id, { city: 'Ciudadqa' }).expect(200)).body);
    for (const [, find] of LISTINGS) {
      const res = await find(app(), USERS.aAdmin, { limit: 5 }).expect(200);
      expect(Object.keys(res.body).sort()).toEqual(['items', 'limit', 'page', 'total']);
      for (const item of res.body.items as Record<string, unknown>[]) expectNoInternalFields(item);
    }
  });

  it('celular en formato local "9 1234 5678" → 201 normalizado a E.164', async () => {
    const p = await create(app(), USERS.aAdmin, { mobilePhone: '9 1234 5678' });
    expect(p.mobilePhone).toBe('+56912345678');
  });

  it.each([
    ['body vacío', {}],
    ['documentType sin documentNumber', { documentType: 'rut' }],
    ['firstName null', { firstName: null }],
    ['mobilePhone inválido', { mobilePhone: '123' }],
    ['birthDate futura', { birthDate: '2999-01-01' }],
    ['notes de 1001', { notes: 'a'.repeat(1001) }],
  ])('PATCH con %s → 400', async (_n, body) => {
    const res = await patch(app(), USERS.aAdmin, existing.id, body).expect(400);
    expectNoLeaks(res.body);
  });

  // Textos que son strings válidos en JavaScript pero que Postgres rechaza (OMNI-49):
  // deben terminar en 400, nunca en 500.
  it.each([
    ['firstName con NUL', { firstName: 'QA\u0000nulo' }],
    ['firstName = 100 corazones (200 caracteres en Postgres)', { firstName: HEART.repeat(100) }],
    ['lastName con salto de línea', { lastName: 'QA\nlínea' }],
    ['notes con NUL', { notes: 'Línea 1\nLínea\u0000 2' }],
    ['notes = 1000 corazones', { notes: HEART.repeat(1000) }],
    ['documentNumber con NUL', { documentType: 'pasaporte', documentNumber: 'QA\u00001' }],
  ])('POST y PATCH con %s → 400 y nada cambia', async (_n, over) => {
    const before = (await get(app(), USERS.aAdmin, existing.id).expect(200)).body;
    for (const res of [
      await post(app(), USERS.aAdmin, patientBody(over)),
      await patch(app(), USERS.aAdmin, existing.id, over),
    ]) {
      expectNoLeaks(res.body);
      expect(res.status).toBe(400);
    }
    expect((await get(app(), USERS.aAdmin, existing.id).expect(200)).body).toEqual(before);
  });

  it('largos máximos en code points y notas de varias líneas → se guardan tal cual', async () => {
    const over = { firstName: '😀'.repeat(100), lastName: HEART.repeat(50), notes: 'Línea 1\nLínea 2\n\tLínea 3' };
    const p = await create(app(), USERS.aAdmin, over);
    expect((await get(app(), USERS.aAdmin, p.id).expect(200)).body).toMatchObject(over);
  });

  it('id que no es UUID en la URL → 400', async () => {
    await get(app(), USERS.aAdmin, 'no-es-uuid').expect(400);
    await patch(app(), USERS.aAdmin, "1' OR '1'='1", { notes: 'x' }).expect(400);
  });

  it('sin token → 401 en todas las rutas', async () => {
    const s = app().getHttpServer();
    await request(s).get('/patients').expect(401);
    await request(s).post('/patients/search').send({}).expect(401);
    await request(s).get(`/patients/${existing.id}`).expect(401);
    await request(s).post('/patients').send(patientBody()).expect(401);
    await request(s).patch(`/patients/${existing.id}`).send({ notes: 'x' }).expect(401);
    await request(s).patch(`/patients/${existing.id}/archive`).expect(401);
    await request(s).patch(`/patients/${existing.id}/unarchive`).expect(401);
  });
});

describe('Pacientes (e2e) - PATCH con null', () => {
  const { app } = useApp();
  /** Todos los campos opcionales de PatientDetail, con un valor válido */
  const optionals: Body = {
    socialName: `Socialqa${RUN}`,
    birthDate: '1990-05-17',
    sex: 'F',
    mobilePhone: '+56987654321',
    phone: '+56 2 2345 6789',
    email: `nulos.${RUN.toLowerCase()}@qa.test`,
    address: `Callenula ${RUN} 123`,
    commune: 'Comunaqa',
    city: 'Ciudadqa',
    occupation: `Oficionulo${RUN}`,
    insurance: 'fonasa',
    referralSource: `Origenqa${RUN}`,
    notes: `Notanula ${RUN}`,
    guardianName: `Apoderadaqa${RUN}`,
    guardianDocument: '7654321-6',
    guardianPhone: '+56 2 9876 5432',
    guardianRelationship: 'Madreqa',
  };
  const allNull: Body = Object.fromEntries(Object.keys(optionals).map((k) => [k, null]));
  let original: Created;

  beforeEach(async () => {
    remember(...Object.values(optionals));
    original = await create(app(), USERS.aAdmin, optionals);
    expect(original).toMatchObject(optionals); // parten con valor: vaciarlos es un cambio real
  });

  it('todos los opcionales en null → 200 con el paciente actualizado; GET lo confirma', async () => {
    await sleep(15);
    const res = await patch(app(), USERS.aAdmin, original.id, allNull).expect(200);
    // Solo cambian los opcionales y updatedAt; el resto (documento, nombres, correlativo...) no
    expect(res.body).toEqual({ ...original, ...allNull, updatedAt: expect.any(String) });
    expect(Date.parse(res.body.updatedAt)).toBeGreaterThan(Date.parse(original.updatedAt as string));
    expect((await get(app(), USERS.aAdmin, original.id).expect(200)).body).toEqual(res.body);
  });

  it.each([
    ['documentType', { documentType: null }],
    ['documentNumber', { documentNumber: null }],
    ['documentType y documentNumber', { documentType: null, documentNumber: null }],
    ['documentType, con número válido', { documentType: null, documentNumber: 'NULO123' }],
    ['documentNumber, con tipo válido', { documentType: 'pasaporte', documentNumber: null }],
    ['firstName', { firstName: null }],
    ['lastName', { lastName: null }],
  ])('null en %s → 400 y el paciente no cambia (tampoco los demás campos del body)', async (_n, body) => {
    const res = await patch(app(), USERS.aAdmin, original.id, { notes: null, ...body }).expect(400);
    expectNoLeaks(res.body);
    expect((await get(app(), USERS.aAdmin, original.id).expect(200)).body).toEqual(original);
  });
});

describe('Pacientes (e2e) - logs', () => {
  const { app } = useApp();
  // Centinelas largos y únicos: si uno aparece en un log es una fuga, no una coincidencia.
  // 20 caracteres (el máximo de los documentos) y mayúsculas (el documento se normaliza).
  let n = 0;
  const hex = randomBytes(2).toString('hex').toUpperCase();
  const sentinel = () => `ZZ-CENTINELA-${String(++n).padStart(2, '0')}-${hex}`;
  const sentinelBody = (): Body => ({
    documentType: 'pasaporte', documentNumber: sentinel(),
    firstName: sentinel(), lastName: sentinel(), socialName: sentinel(),
    email: `${sentinel()}@qa.test`,
    address: sentinel(), commune: sentinel(), city: sentinel(), occupation: sentinel(),
    referralSource: sentinel(), notes: `${sentinel()}\n${sentinel()}`,
    guardianName: sentinel(), guardianDocument: sentinel(), guardianRelationship: sentinel(),
  });

  it('ningún campo de paciente ni búsqueda llega a los logs, en éxito ni en error', async () => {
    const from = logger.lines.length;
    const u = USERS.aAdmin;
    const body = sentinelBody();
    const created = (await post(app(), u, body).expect(201)).body as Created;
    expect(created.firstName).toBe(body.firstName); // el centinela sí viajó
    await post(app(), u, { ...sentinelBody(), documentNumber: body.documentNumber }).expect(409);
    await post(app(), u, { ...sentinelBody(), firstName: `${sentinel()}\u0000` }).expect(400);
    await post(app(), u, { ...sentinelBody(), [sentinel()]: sentinel() }).expect(400);
    await patch(app(), u, created.id, { notes: sentinel() }).expect(200);
    await patch(app(), u, created.id, { email: sentinel() }).expect(400);
    await patch(app(), u, USERS.bAdmin.id, { notes: sentinel() }).expect(404);
    expect((await list(app(), u, { q: body.lastName as string }).expect(200)).body.total).toBe(1);
    await list(app(), u, { q: `${sentinel()}\u0000` }).expect(400);
    expect((await search(app(), u, { q: body.lastName }).expect(200)).body.total).toBe(1);
    await search(app(), u, { q: `${sentinel()}\u0000` }).expect(400);
    const server = app().getHttpServer();
    await request(server).get('/patients').query({ q: sentinel() }).expect(401);
    await request(server).post('/patients/search').send({ q: sentinel() }).expect(401);
    await request(server).get('/no-existe').query({ q: sentinel() }).expect(404);

    const lines = logger.lines.slice(from).filter((l) => l.includes(' rid='));
    expect(lines).toHaveLength(10); // una por cada respuesta de error: la captura funciona
    expect([...logger.lines, ...consoleLines].join('\n')).not.toMatch(/centinela/i);
  });

  it('la API logueó algo (la captura funciona) y nada de datos de pacientes ni búsquedas', () => {
    const logged = [...logger.lines, ...consoleLines].join('\n');
    // Hubo 4xx en la suite: el filtro global las loguea como warn con la ruta patrón
    expect(logged).toMatch(/PATCH \/patients\/:id 404 rid=/);
    expect(logged).toMatch(/GET \/patients 400 rid=/);
    expect(logged).toMatch(/POST \/patients\/search 400 rid=/);
    expect(sensitive.size).toBeGreaterThan(50);
    // Sin los rid: son UUID aleatorios y pueden contener por azar un valor corto ("0012")
    const withoutRids = logged.replace(/ rid=[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/g, ' rid=');
    const leaked = [...sensitive].filter((s) => withoutRids.includes(s));
    expect(leaked).toEqual([]);
    expect(logged).not.toMatch(/\?q=|q=%|select |insert |update /i);
  });
});
