/**
 * Aislamiento entre clínicas en auth (base omnisalud_test, fixtures A y B).
 * Correr con: npm run test:e2e:isolated
 *
 * El aislamiento de pacientes y sucursales tiene su propio archivo; aquí se prueba
 * sobre login y /auth/me:
 * - un usuario de A no puede entrar a B (login con clinicId de B, token con cid de B);
 * - /auth/me nunca devuelve datos de B;
 * - el rol y la membresía salen de la BD (auth_membership), no del token.
 * Además: un error de base de datos responde 500 genérico con x-request-id y su
 * log no trae SQL, parámetros ni datos del usuario.
 *
 * Rate limit: 5 logins/min por IP y por instancia de la app → cada describe que
 * hace logins levanta su propia app y hace como máximo 5. Algunos casos firman
 * tokens con la clave real (JwtService de la app), que es lo que el guard verifica.
 */
import { Test } from '@nestjs/testing';
import { INestApplication, type LoggerService } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import request from 'supertest';
import { App } from 'supertest/types';
import { AppModule } from '../../src/app.module';
import { configureApp } from '../../src/app.setup';
import { AllExceptionsFilter } from '../../src/common/all-exceptions.filter';
import {
  CLINIC_A, CLINIC_B, MAIN_A, MAIN_B, USERS, type FixtureUser, type FixtureRole,
  restoreFixtureState, setMembershipActive, setMemberRole, setUserActive, withAppQueryKilled,
} from './fixtures';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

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

async function createApp(logger?: LoggerService): Promise<INestApplication<App>> {
  const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
  const app = moduleRef.createNestApplication<INestApplication<App>>(logger ? { logger } : {});
  configureApp(app);
  await app.init();
  return app;
}

function expectNoLeaks(body: unknown) {
  const text = JSON.stringify(body ?? '');
  expect(text).not.toMatch(/password_hash|passwordHash|\$argon2/i);
  expect(text).not.toMatch(/postgres|relation|syntax error|duplicate key|violates|failed query|select /i);
  expect(text).not.toMatch(/\bat .+\.(t|j)s:\d+/);
}

/** Forma exacta de clinic y branches en login y /auth/me con las fixtures recién sembradas */
const SESSION_A = {
  clinic: {
    id: CLINIC_A.id, name: CLINIC_A.name, slug: CLINIC_A.slug, status: 'active', trialEndsAt: null,
    timezone: 'America/Santiago',
  },
  branches: [{ id: MAIN_A.id, name: MAIN_A.name, isMain: true }],
};
const SESSION_B = {
  clinic: {
    id: CLINIC_B.id, name: CLINIC_B.name, slug: CLINIC_B.slug, status: 'active', trialEndsAt: null,
    timezone: 'America/Santiago',
  },
  branches: [{ id: MAIN_B.id, name: MAIN_B.name, isMain: true }],
};

/** Ningún dato de la clínica B (ids, nombre, slug, sucursal, usuarios) aparece en la respuesta */
function expectNothingFromB(body: unknown) {
  const text = JSON.stringify(body ?? '');
  expect(text).not.toContain(CLINIC_B.id);
  expect(text).not.toContain(CLINIC_B.name);
  expect(text).not.toContain(CLINIC_B.slug);
  expect(text).not.toContain(MAIN_B.id);
  for (const u of [USERS.bAdmin, USERS.bReception]) {
    expect(text).not.toContain(u.id);
    expect(text).not.toContain(u.email);
    expect(text).not.toContain(u.fullName);
  }
}

function expectRequestId(res: request.Response) {
  expect(res.headers['x-request-id']).toMatch(UUID_RE);
}

function sign(app: INestApplication<App>, sub: string, cid: string, role: FixtureRole) {
  return app.get(JwtService).signAsync({ sub, cid, role });
}

function me(app: INestApplication<App>, token: string) {
  return request(app.getHttpServer()).get('/auth/me').set('Authorization', `Bearer ${token}`);
}

function login(app: INestApplication<App>, u: FixtureUser, extra: object = {}) {
  return request(app.getHttpServer())
    .post('/auth/login')
    .send({ email: u.email, password: u.password, ...extra });
}

async function loginToken(app: INestApplication<App>, u: FixtureUser): Promise<string> {
  const res = await login(app, u).expect(200);
  expect(res.body.clinic.id).toBe(u.clinicId);
  return res.body.accessToken as string;
}

afterAll(async () => {
  // Pase lo que pase, las fixtures quedan en su estado inicial para el teardown
  await restoreFixtureState();
});

describe('Aislamiento (e2e) - login por clínica', () => {
  let app: INestApplication<App>;

  beforeAll(async () => {
    app = await createApp();
  });

  afterAll(async () => {
    await app?.close();
  });

  // 5 logins en total en esta app
  it('admin de A → 200, token con clínica A y rol admin, nada de B', async () => {
    const res = await login(app, USERS.aAdmin).expect(200);
    expect(res.body).toEqual({
      accessToken: expect.any(String),
      user: { id: USERS.aAdmin.id, fullName: USERS.aAdmin.fullName },
      role: 'admin',
      ...SESSION_A,
    });
    expectNothingFromB(res.body);
    expectNoLeaks(res.body);
  });

  it('recepción de A → 200 con rol reception', async () => {
    const res = await login(app, USERS.aReception).expect(200);
    expect(res.body.clinic).toEqual(SESSION_A.clinic);
    expect(res.body.branches).toEqual(SESSION_A.branches);
    expect(res.body.role).toBe('reception');
    expectNothingFromB(res.body);
  });

  it('admin de B → 200 con clínica B', async () => {
    const res = await login(app, USERS.bAdmin).expect(200);
    expect(res.body.clinic).toEqual(SESSION_B.clinic);
    expect(res.body.branches).toEqual(SESSION_B.branches);
    expect(res.body.role).toBe('admin');
  });

  let wrongPasswordBody: unknown;

  it('admin de A con clave incorrecta → 401', async () => {
    const res = await login(app, { ...USERS.aAdmin, password: 'clave-incorrecta-qa' }).expect(401);
    wrongPasswordBody = res.body;
    expectNoLeaks(res.body);
  });

  it('admin de A con clinicId de B → 401, mismo cuerpo que clave incorrecta, sin datos de B', async () => {
    const res = await login(app, USERS.aAdmin, { clinicId: CLINIC_B.id }).expect(401);
    expect(res.body).not.toHaveProperty('accessToken');
    expect(wrongPasswordBody).toBeDefined();
    expect(res.body).toEqual(wrongPasswordBody);
    expectNothingFromB(res.body);
    expectNoLeaks(res.body);
  });
});

describe('Aislamiento (e2e) - /auth/me con tokens cruzados', () => {
  let app: INestApplication<App>;

  beforeAll(async () => {
    app = await createApp();
  });

  afterAll(async () => {
    await app?.close();
  });

  it('usuario de A en A → 200 solo con sus datos', async () => {
    const token = await sign(app, USERS.aAdmin.id, CLINIC_A.id, 'admin');
    const res = await me(app, token).expect(200);
    expect(res.body).toEqual({
      id: USERS.aAdmin.id,
      email: USERS.aAdmin.email,
      fullName: USERS.aAdmin.fullName,
      clinicId: CLINIC_A.id,
      role: 'admin',
      ...SESSION_A,
    });
    expectNothingFromB(res.body);
  });

  it.each([
    ['admin de A con cid de B', USERS.aAdmin.id, CLINIC_B.id],
    ['recepción de A con cid de B', USERS.aReception.id, CLINIC_B.id],
    ['admin de B con cid de A', USERS.bAdmin.id, CLINIC_A.id],
  ])('%s (firma válida) → 401 sin datos', async (_name, sub, cid) => {
    const token = await sign(app, sub, cid, 'admin');
    const res = await me(app, token).expect(401);
    expect(res.body).not.toHaveProperty('email');
    expect(res.body).not.toHaveProperty('clinicId');
    expectNothingFromB(res.body);
    expectNoLeaks(res.body);
  });

  it('recepción de A con role "admin" en el token → /me devuelve reception (rol desde la BD)', async () => {
    const token = await sign(app, USERS.aReception.id, CLINIC_A.id, 'admin');
    const res = await me(app, token).expect(200);
    expect(res.body.role).toBe('reception');
    expect(res.body.clinicId).toBe(CLINIC_A.id);
  });
});

describe('Aislamiento (e2e) - cambios en la BD con el MISMO token (obtenido por login)', () => {
  let app: INestApplication<App>;
  let toggleToken: string;
  let roleToken: string;

  beforeAll(async () => {
    app = await createApp();
    // Logins 1 y 2 de 3 en esta app
    toggleToken = await loginToken(app, USERS.aToggle);
    roleToken = await loginToken(app, USERS.aRoleChange);
  });

  afterEach(async () => {
    await restoreFixtureState();
  });

  afterAll(async () => {
    await app?.close();
  });

  it('membresía desactivada → el mismo token da 401; reactivada → 200 otra vez', async () => {
    const before = await me(app, toggleToken).expect(200);
    expect(before.body.id).toBe(USERS.aToggle.id);

    await setMembershipActive(USERS.aToggle.id, false);
    const res = await me(app, toggleToken).expect(401);
    expect(res.body).not.toHaveProperty('email');
    expectNoLeaks(res.body);

    await setMembershipActive(USERS.aToggle.id, true);
    await me(app, toggleToken).expect(200);
  });

  it('usuario desactivado → el mismo token da 401', async () => {
    await me(app, toggleToken).expect(200);
    await setUserActive(USERS.aToggle.id, false);
    const res = await me(app, toggleToken).expect(401);
    expect(res.body).not.toHaveProperty('email');
    expectNoLeaks(res.body);
  });

  it('login con membresía desactivada → 401', async () => {
    // Login 3 de 3
    await setMembershipActive(USERS.aToggle.id, false);
    const res = await login(app, USERS.aToggle).expect(401);
    expect(res.body).not.toHaveProperty('accessToken');
    expectNoLeaks(res.body);
  });

  it('rol cambiado en la BD → /auth/me refleja el rol nuevo con el mismo token', async () => {
    // El token se emitió con role "assistant"
    const [, p] = roleToken.split('.');
    expect(JSON.parse(Buffer.from(p, 'base64url').toString()).role).toBe('assistant');
    expect((await me(app, roleToken).expect(200)).body.role).toBe('assistant');

    await setMemberRole(USERS.aRoleChange.id, 'admin');
    expect((await me(app, roleToken).expect(200)).body.role).toBe('admin');

    await setMemberRole(USERS.aRoleChange.id, 'reception');
    expect((await me(app, roleToken).expect(200)).body.role).toBe('reception');
  });
});

describe('Errores (e2e) - x-request-id y error de BD sin fugas en el log', () => {
  const logger = new CaptureLogger();
  let app: INestApplication<App>;
  // Excepciones que recibe el filtro global, para probar que el test del error de
  // BD no pasa en vacío: la excepción interna SÍ trae SQL y parámetros
  // (DrizzleQueryError) y el filtro no debe dejarlos salir. El spy se instala
  // antes de crear la app porque Nest guarda la referencia a `catch` al registrarlo.
  const seen: unknown[] = [];
  let filterSpy: jest.SpyInstance;

  beforeAll(async () => {
    // Se lee del descriptor (no como `prototype.catch`) para no referenciar un método
    // sin enlazar; se invoca abajo con .call(this, ...), igual que antes.
    const originalCatch = Object.getOwnPropertyDescriptor(AllExceptionsFilter.prototype, 'catch')!
      .value as (this: AllExceptionsFilter, ...args: Parameters<AllExceptionsFilter['catch']>) => void;
    filterSpy = jest.spyOn(AllExceptionsFilter.prototype, 'catch').mockImplementation(function (
      this: AllExceptionsFilter, exception, host,
    ) {
      seen.push(exception);
      return originalCatch.call(this, exception, host);
    });
    app = await createApp(logger);
  });

  afterAll(async () => {
    await app?.close();
    filterSpy?.mockRestore();
  });

  it('x-request-id presente en 200 (/health y /auth/me)', async () => {
    expectRequestId(await request(app.getHttpServer()).get('/health').expect(200));
    const token = await sign(app, USERS.aAdmin.id, CLINIC_A.id, 'admin');
    expectRequestId(await me(app, token).expect(200));
  });

  it('x-request-id presente en 401 (sin token)', async () => {
    expectRequestId(await request(app.getHttpServer()).get('/auth/me').expect(401));
  });

  it('x-request-id presente en 400 (body inválido en login)', async () => {
    const res = await request(app.getHttpServer())
      .post('/auth/login')
      .send({ email: 'no-es-email', password: 'x', clinicId: CLINIC_B.id, role: 'admin' })
      .expect(400);
    expectRequestId(res);
    expectNoLeaks(res.body);
  });

  it('x-request-id entrante: se respeta si es UUID; si no, se reemplaza (sin inyección en logs)', async () => {
    const mine = '11111111-2222-4333-8444-555555555555';
    const ok = await request(app.getHttpServer()).get('/health').set('x-request-id', mine).expect(200);
    expect(ok.headers['x-request-id']).toBe(mine);

    const evil = await request(app.getHttpServer())
      .get('/health')
      .set('x-request-id', 'abc FAKE-LOG-LINE select * from users')
      .expect(200);
    expectRequestId(evil);
    expect(evil.headers['x-request-id']).not.toContain('FAKE');
  });

  it('error real de Postgres en el guard → 500 genérico con x-request-id; el log no trae SQL, parámetros ni datos', async () => {
    const u = USERS.aAdmin;
    const token = await sign(app, u.id, u.clinicId, u.role);
    const before = logger.lines.length;
    const seenBefore = seen.length;

    // Además del logger de Nest, cualquier cosa escrita a consola o stdout/stderr
    const extra: string[] = [];
    const grab = (...a: unknown[]) => { extra.push(a.map(String).join(' ')); };
    const spies: jest.SpyInstance[] = [
      jest.spyOn(console, 'log').mockImplementation(grab),
      jest.spyOn(console, 'error').mockImplementation(grab),
      jest.spyOn(console, 'warn').mockImplementation(grab),
      jest.spyOn(process.stdout, 'write').mockImplementation((c: unknown) => { extra.push(String(c)); return true; }),
      jest.spyOn(process.stderr, 'write').mockImplementation((c: unknown) => { extra.push(String(c)); return true; }),
    ];

    let res: request.Response;
    let terminated: number;
    try {
      ({ result: res, terminated } = await withAppQueryKilled(() => me(app, token).then((r) => r)));
    } finally {
      spies.forEach((s) => s.mockRestore());
    }

    // El error se provocó de verdad (1 backend de omnisalud_app terminado)...
    expect(terminated).toBe(1);
    // ...y la excepción interna traía SQL y parámetros que NO deben salir
    expect(seen.length - seenBefore).toBe(1);
    const internal = seen[seenBefore] as { message?: string; cause?: { code?: string } };
    expect(internal.message).toMatch(/auth_membership/);
    expect(internal.message).toContain(u.id);
    expect(internal.cause?.code).toBe('57P01');

    // Respuesta: 500 genérico, con x-request-id, sin detalles
    expect(res.status).toBe(500);
    expect(res.body).toEqual({ statusCode: 500, message: 'Error interno del servidor' });
    expectRequestId(res);
    expectNoLeaks(res.body);
    const rid = res.headers['x-request-id'] as string;

    // Log: hubo exactamente la línea del filtro, con código pg y el mismo rid
    const logged = [...logger.lines.slice(before), ...extra].join('\n');
    expect(logged).toContain(`GET /auth/me 500 pg=57P01 rid=${rid}`);

    // ...y nada más sensible
    expect(logged).not.toMatch(/select|insert|update|auth_membership|failed query|params|\$1|::uuid/i);
    expect(logged).not.toMatch(/terminating connection|administrator command/i); // mensaje de Postgres
    expect(logged).not.toMatch(/\bat .+\.(t|j)s:\d+/); // stack
    for (const secret of [u.id, u.clinicId, u.email, u.password, token]) {
      expect(logged).not.toContain(secret);
    }
  });

  it('después del error, el pool se recupera: el mismo token vuelve a dar 200', async () => {
    const token = await sign(app, USERS.aAdmin.id, CLINIC_A.id, 'admin');
    expectRequestId(await me(app, token).expect(200));
  });
});
