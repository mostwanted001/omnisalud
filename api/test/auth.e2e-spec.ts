/**
 * Tests e2e de autenticación.
 *
 * Requisitos: Postgres de Docker arriba, migraciones aplicadas y seed de dev
 * (admin@demo.cl). La contraseña del seed se toma de SEED_PASSWORD si existe.
 *
 * Rate limit: POST /auth/login permite 5 intentos/min por IP. Cada instancia de
 * la app tiene su propio almacenamiento en memoria del throttler, así que cada
 * bloque `describe` levanta su propia app y hace como máximo 5 logins. No se
 * desactiva ni se sobreescribe el throttler: además se verifica que el 6.º
 * intento devuelva 429.
 */
import { Test } from '@nestjs/testing';
import { INestApplication } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import request from 'supertest';
import { App } from 'supertest/types';
import { AppModule } from './../src/app.module';
import { configureApp } from './../src/app.setup';

const EMAIL = 'admin@demo.cl';
const PASSWORD = process.env.SEED_PASSWORD ?? 'Demo2026!';
const RANDOM_UUID = '3f2b8c1e-9a4d-4e7b-8c2a-1d5e6f7a8b9c';

// Misma configuración global que src/main.ts, vía la función compartida
async function createApp(): Promise<INestApplication<App>> {
  const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
  const app = moduleRef.createNestApplication<INestApplication<App>>();
  configureApp(app);
  await app.init();
  return app;
}

/** Ninguna respuesta debe filtrar detalles internos */
function expectNoLeaks(body: unknown) {
  const text = JSON.stringify(body ?? '');
  expect(text).not.toMatch(/password_hash|passwordHash|\$argon2/i);
  expect(text).not.toMatch(/postgres|relation|syntax error|duplicate key|violates/i);
  expect(text).not.toMatch(/\bat .+\.(t|j)s:\d+/); // stack trace
}

/** Altera un carácter de una parte del JWT (0 = header, 1 = payload, 2 = firma) */
function tamper(token: string, part: 0 | 1 | 2): string {
  const parts = token.split('.');
  const s = parts[part];
  // Cambiar un carácter del medio (los finales en base64url pueden tener bits de relleno)
  const i = Math.floor(s.length / 2);
  parts[part] = s.slice(0, i) + (s[i] === 'A' ? 'B' : 'A') + s.slice(i + 1);
  return parts.join('.');
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** Sucursales de la sesión: cada una con exactamente { id, name, isMain } */
function expectSessionBranches(list: unknown) {
  expect(Array.isArray(list)).toBe(true);
  for (const b of list as unknown[]) {
    expect(b).toEqual({
      id: expect.stringMatching(UUID_RE), name: expect.any(String), isMain: expect.any(Boolean),
    });
  }
}

function b64url(obj: object): string {
  return Buffer.from(JSON.stringify(obj)).toString('base64url');
}

describe('Auth (e2e) - login y sesión', () => {
  let app: INestApplication<App>;
  let token: string;
  let loginBody: any;
  let loginStatus: number;

  beforeAll(async () => {
    app = await createApp();
    // Login 1/5: un solo login correcto para toda la suite
    const res = await request(app.getHttpServer())
      .post('/auth/login')
      .send({ email: EMAIL, password: PASSWORD });
    loginStatus = res.status;
    loginBody = res.body;
    token = res.body?.accessToken;
  });

  afterAll(async () => {
    await app?.close();
  });

  describe('POST /auth/login', () => {
    it('login correcto → 200 con exactamente accessToken, user, clinic, branches y role', () => {
      expect(loginStatus).toBe(200);
      expect(loginBody).toEqual({
        accessToken: expect.any(String),
        user: { id: expect.any(String), fullName: expect.any(String) },
        clinic: {
          id: expect.stringMatching(UUID_RE),
          name: expect.any(String),
          slug: 'demo',
          status: 'active',
          trialEndsAt: null,
          timezone: 'America/Santiago',
        },
        branches: expect.any(Array),
        role: 'admin',
      });
      expectSessionBranches(loginBody.branches);
      expect(token.split('.')).toHaveLength(3);
      expectNoLeaks(loginBody);
    });

    // Backfill de 0007 y 0009 sobre la clínica que ya existía en dev (o su seed).
    // Se filtra por isMain: en dev puede haber más sucursales creadas a mano.
    it("backfill: clínica con slug 'demo', status 'active' y 'Casa matriz' como única principal", () => {
      expect(loginBody.clinic.slug).toBe('demo');
      expect(loginBody.clinic.status).toBe('active');
      const mains = (loginBody.branches as { isMain: boolean }[]).filter((b) => b.isMain);
      expect(mains).toEqual([{ id: expect.stringMatching(UUID_RE), name: 'Casa matriz', isMain: true }]);
    });

    it('el JWT es HS256 y su payload solo trae sub, cid, role, iat, exp', () => {
      const [h, p] = token.split('.');
      const header = JSON.parse(Buffer.from(h, 'base64url').toString());
      const payload = JSON.parse(Buffer.from(p, 'base64url').toString());
      expect(header.alg).toBe('HS256');
      expect(Object.keys(payload).sort()).toEqual(['cid', 'exp', 'iat', 'role', 'sub']);
      expect(payload.sub).toBe(loginBody.user.id);
      expect(payload.cid).toBe(loginBody.clinic.id);
    });

    let wrongPasswordBody: any;

    it('clave incorrecta → 401', async () => {
      // Login 2/5
      const res = await request(app.getHttpServer())
        .post('/auth/login')
        .send({ email: EMAIL, password: 'clave-incorrecta-123' })
        .expect(401);
      wrongPasswordBody = res.body;
      expect(res.body).not.toHaveProperty('accessToken');
      expectNoLeaks(res.body);
    });

    it('email inexistente → 401 con el MISMO cuerpo que clave incorrecta', async () => {
      // Login 3/5
      const res = await request(app.getHttpServer())
        .post('/auth/login')
        .send({ email: 'no-existe-qa@ejemplo.cl', password: 'clave-incorrecta-123' })
        .expect(401);
      expect(wrongPasswordBody).toBeDefined();
      expect(res.body).toEqual(wrongPasswordBody);
      expectNoLeaks(res.body);
    });

    it('email con formato inválido → 400', async () => {
      // Login 4/5 (el throttler corre antes que la validación, así que cuenta)
      const res = await request(app.getHttpServer())
        .post('/auth/login')
        .send({ email: 'esto-no-es-un-email', password: PASSWORD })
        .expect(400);
      expect(res.body).not.toHaveProperty('accessToken');
      expectNoLeaks(res.body);
    });

    it('campo extra "role" en el body → 400 (forbidNonWhitelisted)', async () => {
      // Login 5/5
      const res = await request(app.getHttpServer())
        .post('/auth/login')
        .send({ email: EMAIL, password: PASSWORD, role: 'admin' })
        .expect(400);
      expect(res.body).not.toHaveProperty('accessToken');
      expectNoLeaks(res.body);
    });

    it('6.º intento en el mismo minuto → 429 (rate limit activo)', async () => {
      await request(app.getHttpServer())
        .post('/auth/login')
        .send({ email: EMAIL, password: PASSWORD })
        .expect(429);
    });
  });

  describe('GET /auth/me', () => {
    it('sin token → 401', async () => {
      await request(app.getHttpServer()).get('/auth/me').expect(401);
    });

    it('con token válido → 200 con exactamente { id, email, fullName, clinicId, role, clinic, branches }', async () => {
      expect(token).toBeDefined();
      const res = await request(app.getHttpServer())
        .get('/auth/me')
        .set('Authorization', `Bearer ${token}`)
        .expect(200);
      expect(res.body).toEqual({
        id: loginBody.user.id,
        email: EMAIL,
        fullName: loginBody.user.fullName,
        clinicId: loginBody.clinic.id,
        role: 'admin',
        // Misma clínica y sucursales que el login (cuya forma exacta ya se verificó)
        clinic: loginBody.clinic,
        branches: loginBody.branches,
      });
      // Ningún campo interno (hash, flags, timestamps, etc.)
      expect(Object.keys(res.body).sort()).toEqual([
        'branches', 'clinic', 'clinicId', 'email', 'fullName', 'id', 'role',
      ]);
      expect(Object.keys(res.body.clinic).sort())
        .toEqual(['id', 'name', 'slug', 'status', 'timezone', 'trialEndsAt']);
      expectSessionBranches(res.body.branches);
      expect(res.body).not.toHaveProperty('passwordHash');
      expect(res.body).not.toHaveProperty('password_hash');
      expect(res.body).not.toHaveProperty('isActive');
      expectNoLeaks(res.body);
    });

    // Tokens firmados con la clave real: prueban que /me no confía solo en el JWT,
    // sino que exige usuario y membresía activos en la clínica del token.
    it('token válido con cid de otra clínica (inexistente) → 401 sin detalles', async () => {
      const jwt = app.get(JwtService);
      const forged = await jwt.signAsync({ sub: loginBody.user.id, cid: RANDOM_UUID, role: 'admin' });
      const res = await request(app.getHttpServer())
        .get('/auth/me')
        .set('Authorization', `Bearer ${forged}`)
        .expect(401);
      expect(res.body).not.toHaveProperty('email');
      expectNoLeaks(res.body);
    });

    it('token válido con sub de usuario inexistente → 401 sin detalles', async () => {
      const jwt = app.get(JwtService);
      const forged = await jwt.signAsync({ sub: RANDOM_UUID, cid: loginBody.clinic.id, role: 'admin' });
      const res = await request(app.getHttpServer())
        .get('/auth/me')
        .set('Authorization', `Bearer ${forged}`)
        .expect(401);
      expect(res.body).not.toHaveProperty('email');
      expectNoLeaks(res.body);
    });

    it('token válido con cid/sub que no son UUID → 401 sin errores de Postgres', async () => {
      const jwt = app.get(JwtService);
      const forged = await jwt.signAsync({ sub: "x' OR '1'='1", cid: 'no-es-uuid', role: 'admin' });
      const res = await request(app.getHttpServer())
        .get('/auth/me')
        .set('Authorization', `Bearer ${forged}`);
      expectNoLeaks(res.body);
      expect(res.status).toBe(401);
    });

    it('token con firma alterada → 401', async () => {
      await request(app.getHttpServer())
        .get('/auth/me')
        .set('Authorization', `Bearer ${tamper(token, 2)}`)
        .expect(401);
    });

    it('token con payload alterado → 401', async () => {
      await request(app.getHttpServer())
        .get('/auth/me')
        .set('Authorization', `Bearer ${tamper(token, 1)}`)
        .expect(401);
    });

    it('token con payload reescrito (role/cid cambiados) y firma original → 401', async () => {
      const [h, p, s] = token.split('.');
      const payload = JSON.parse(Buffer.from(p, 'base64url').toString());
      const forged = `${h}.${b64url({ ...payload, role: 'admin', cid: '00000000-0000-0000-0000-000000000000' })}.${s}`;
      await request(app.getHttpServer())
        .get('/auth/me')
        .set('Authorization', `Bearer ${forged}`)
        .expect(401);
    });

    it('token con alg "none" → 401', async () => {
      const [, p] = token.split('.');
      const forged = `${b64url({ alg: 'none', typ: 'JWT' })}.${p}.`;
      await request(app.getHttpServer())
        .get('/auth/me')
        .set('Authorization', `Bearer ${forged}`)
        .expect(401);
    });

    it('token vencido → 401', async () => {
      // Firmado con la clave real de la app pero con iat de hace 2 días
      const [, p] = token.split('.');
      const { sub, cid, role } = JSON.parse(Buffer.from(p, 'base64url').toString());
      const jwt = app.get(JwtService);
      const iat = Math.floor(Date.now() / 1000) - 2 * 24 * 3600;
      const expired = await jwt.signAsync({ sub, cid, role, iat }, { expiresIn: 60 });
      await request(app.getHttpServer())
        .get('/auth/me')
        .set('Authorization', `Bearer ${expired}`)
        .expect(401);
    });

    it('esquema distinto de Bearer → 401', async () => {
      await request(app.getHttpServer())
        .get('/auth/me')
        .set('Authorization', `Basic ${token}`)
        .expect(401);
    });
  });

  describe('GET /health', () => {
    it('sin token → 200 (ruta pública)', async () => {
      const res = await request(app.getHttpServer()).get('/health').expect(200);
      expect(res.body).toEqual({ status: 'ok', db: 'ok' });
    });
  });
});

describe('Auth (e2e) - validación del login', () => {
  // App aparte: su propio contador del throttler (máx. 5 logins)
  let app: INestApplication<App>;

  beforeAll(async () => {
    app = await createApp();
  });

  afterAll(async () => {
    await app?.close();
  });

  it.each([
    ['sin password', { email: EMAIL }],
    ['password no string', { email: EMAIL, password: 12345 }],
    ['password enorme (> 256)', { email: EMAIL, password: 'a'.repeat(10_000) }],
    ['clinicId que no es UUID', { email: EMAIL, password: PASSWORD, clinicId: "1' OR '1'='1" }],
    ['mass assignment userId', { email: EMAIL, password: PASSWORD, userId: '00000000-0000-0000-0000-000000000000' }],
  ])('%s → 400', async (_name, body) => {
    const res = await request(app.getHttpServer()).post('/auth/login').send(body).expect(400);
    expect(res.body).not.toHaveProperty('accessToken');
    expectNoLeaks(res.body);
  });
});
