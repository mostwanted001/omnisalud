import { UnauthorizedException } from '@nestjs/common';
import type { JwtService } from '@nestjs/jwt';
import * as argon2 from 'argon2';
import argon2Module = require('argon2'); // objeto CJS real: espiable (el de `import *` no lo es)
import { BranchAccessService } from '../branches/branch-access.service';
import type { DatabaseService } from '../db/database.service';
import { makeFakeDb, type Rows } from '../test-utils/fake-db.util-spec';
import { AuthService } from './auth.service';
import type { AuthUser } from './auth.types';

// Datos inventados (regla 11: nunca datos reales)
const USER_ID = '11111111-1111-4111-8111-111111111111';
const CLINIC_ID = '22222222-2222-4222-8222-222222222222';
const PASSWORD = 'Clave-de-prueba-123';

type FoundUser = { id: string; password_hash: string; full_name: string; is_active: boolean };

/**
 * Mock de DatabaseService: login hace dos llamadas a withoutClinic,
 * 1) auth_find_user(email) y 2) auth_user_clinics(user_id).
 * `execute` devuelve en orden las filas indicadas.
 */
function makeDb(foundUser: FoundUser | undefined, clinics: object[] = [], clinicRows: Rows[] = []) {
  const execute = jest
    .fn()
    .mockResolvedValueOnce({ rows: foundUser ? [foundUser] : [] })
    .mockResolvedValueOnce({ rows: clinics });
  const { withClinic, queries } = makeFakeDb(clinicRows);
  const db = {
    withoutClinic: jest.fn((fn: (d: unknown) => Promise<unknown>) => fn({ execute })),
    withClinic,
  };
  return { db, execute, queries };
}

// Filas de la sesión: clínica (id, name, slug, status, trial_ends_at, timezone) y sucursales
// (id, name, is_main)
const BRANCH_ID = '33333333-3333-4333-8333-333333333333';
const clinicRow = (status = 'active', trialEndsAt: string | null = null): Rows => [
  [CLINIC_ID, 'Clínica Ficticia', 'ficticia', status, trialEndsAt, 'America/Santiago'],
];
const branchRows: Rows = [[BRANCH_ID, 'Casa matriz', true]];

function makeJwt() {
  return { signAsync: jest.fn().mockResolvedValue('token.firmado.falso') };
}

function build(foundUser: FoundUser | undefined, clinics: object[] = [], clinicRows: Rows[] = []) {
  const { db, execute, queries } = makeDb(foundUser, clinics, clinicRows);
  const jwt = makeJwt();
  const database = db as unknown as DatabaseService;
  const service = new AuthService(
    database, jwt as unknown as JwtService, new BranchAccessService(database),
  );
  return { service, db, execute, jwt, queries };
}

/** Captura el error lanzado para comparar clase y cuerpo exactos */
async function catchError(p: Promise<unknown>): Promise<UnauthorizedException> {
  try {
    await p;
  } catch (e) {
    return e as UnauthorizedException;
  }
  throw new Error('se esperaba una excepción');
}

describe('AuthService.login', () => {
  let user: FoundUser;

  beforeAll(async () => {
    user = {
      id: USER_ID,
      password_hash: await argon2.hash(PASSWORD, { type: argon2.argon2id }),
      full_name: 'Usuaria de Prueba',
      is_active: true,
    };
  });

  it('clave correcta → token firmado con sub, cid y role de la clínica', async () => {
    const { service, db, execute, jwt, queries } = build(user, [
      { clinic_id: CLINIC_ID, clinic_name: 'Clínica Ficticia', role: 'dentist' },
    ], [clinicRow(), branchRows]);

    const res = await service.login('prueba@ejemplo.cl', PASSWORD);

    expect(res).toEqual({
      accessToken: 'token.firmado.falso',
      user: { id: USER_ID, fullName: 'Usuaria de Prueba' },
      clinic: {
        id: CLINIC_ID, name: 'Clínica Ficticia', slug: 'ficticia', status: 'active', trialEndsAt: null,
        timezone: 'America/Santiago',
      },
      branches: [{ id: BRANCH_ID, name: 'Casa matriz', isMain: true }],
      role: 'dentist',
    });
    // Clínica y sucursales se leen por withClinic con la clínica elegida y el rol de la BD
    expect(db.withClinic).toHaveBeenCalledTimes(1);
    expect(db.withClinic).toHaveBeenCalledWith(
      { userId: USER_ID, clinicId: CLINIC_ID, role: 'dentist' }, expect.any(Function),
    );
    expect(queries[1].sql).toContain('"member_branches"."user_id" =');
    expect(jwt.signAsync).toHaveBeenCalledWith({ sub: USER_ID, cid: CLINIC_ID, role: 'dentist' });
    expect(execute).toHaveBeenCalledTimes(2);
    // La respuesta nunca incluye el hash
    expect(JSON.stringify(res)).not.toMatch(/argon2|password_hash/);
  });

  it('clave incorrecta → 401 "Credenciales inválidas", sin consultar clínicas ni firmar', async () => {
    const { service, execute, jwt } = build(user);

    const err = await catchError(service.login('prueba@ejemplo.cl', 'clave-incorrecta'));

    expect(err).toBeInstanceOf(UnauthorizedException);
    expect(err.message).toBe('Credenciales inválidas');
    expect(execute).toHaveBeenCalledTimes(1); // solo auth_find_user
    expect(jwt.signAsync).not.toHaveBeenCalled();
  });

  it('usuario inexistente → mismo error (clase, status y cuerpo) que clave incorrecta', async () => {
    const wrong = build(user);
    const wrongErr = await catchError(wrong.service.login('prueba@ejemplo.cl', 'clave-incorrecta'));

    const missing = build(undefined);
    const verifySpy = jest.spyOn(argon2Module, 'verify');
    const missingErr = await catchError(missing.service.login('no-existe@ejemplo.cl', PASSWORD));

    expect(missingErr).toBeInstanceOf(UnauthorizedException);
    expect(missingErr.getStatus()).toBe(wrongErr.getStatus());
    expect(missingErr.getResponse()).toEqual(wrongErr.getResponse());
    // Igual se verifica un hash (el falso) para que tarde lo mismo: evita enumerar emails por tiempo
    expect(verifySpy).toHaveBeenCalledTimes(1);
    expect(missing.execute).toHaveBeenCalledTimes(1);
    expect(missing.jwt.signAsync).not.toHaveBeenCalled();
    verifySpy.mockRestore();
  });

  it('usuario inactivo con clave correcta → mismo 401, sin consultar clínicas ni firmar', async () => {
    const wrongErr = await catchError(build(user).service.login('prueba@ejemplo.cl', 'otra'));
    const { service, execute, jwt } = build({ ...user, is_active: false }, [
      { clinic_id: CLINIC_ID, clinic_name: 'Clínica Ficticia', role: 'admin' },
    ]);

    const err = await catchError(service.login('prueba@ejemplo.cl', PASSWORD));

    expect(err).toBeInstanceOf(UnauthorizedException);
    expect(err.getResponse()).toEqual(wrongErr.getResponse());
    expect(execute).toHaveBeenCalledTimes(1);
    expect(jwt.signAsync).not.toHaveBeenCalled();
  });

  it('varias clínicas sin elegir → requiresClinic igual que antes, sin leer sucursales', async () => {
    const other = '44444444-4444-4444-8444-444444444444';
    const { service, db, jwt } = build(user, [
      { clinic_id: CLINIC_ID, clinic_name: 'Clínica Ficticia', role: 'admin' },
      { clinic_id: other, clinic_name: 'Otra Ficticia', role: 'dentist' },
    ]);
    await expect(service.login('prueba@ejemplo.cl', PASSWORD)).resolves.toEqual({
      requiresClinic: true,
      clinics: [
        { id: CLINIC_ID, name: 'Clínica Ficticia', role: 'admin' },
        { id: other, name: 'Otra Ficticia', role: 'dentist' },
      ],
    });
    expect(db.withClinic).not.toHaveBeenCalled();
    expect(jwt.signAsync).not.toHaveBeenCalled();
  });
});

describe('AuthService.me', () => {
  const ctx: AuthUser = { userId: USER_ID, clinicId: CLINIC_ID, role: 'admin' };
  const userRow: Rows = [[USER_ID, 'prueba@ejemplo.cl', 'Usuaria de Prueba', CLINIC_ID, 'admin']];

  it('conserva los campos de siempre y agrega clinic y branches, en una sola transacción', async () => {
    const { service, db } = build(undefined, [], [
      userRow, clinicRow('trial', '2027-01-15T03:00:00.000Z'), branchRows,
    ]);
    await expect(service.me(ctx)).resolves.toEqual({
      id: USER_ID,
      email: 'prueba@ejemplo.cl',
      fullName: 'Usuaria de Prueba',
      clinicId: CLINIC_ID,
      role: 'admin',
      clinic: {
        id: CLINIC_ID, name: 'Clínica Ficticia', slug: 'ficticia', status: 'trial',
        trialEndsAt: '2027-01-15T03:00:00.000Z', timezone: 'America/Santiago',
      },
      branches: [{ id: BRANCH_ID, name: 'Casa matriz', isMain: true }],
    });
    expect(db.withClinic).toHaveBeenCalledTimes(1);
  });

  it.each(['suspended', 'cancelled'])('clínica %s: solo se informa, no bloquea', async (status) => {
    const { service } = build(undefined, [], [userRow, clinicRow(status), []]);
    await expect(service.me(ctx)).resolves.toMatchObject({ clinic: { status }, branches: [] });
  });

  it('sin usuario o membresía activos → 401 sin leer la clínica', async () => {
    const { service, queries } = build(undefined, [], [[]]);
    await expect(service.me(ctx)).rejects.toBeInstanceOf(UnauthorizedException);
    expect(queries).toHaveLength(1);
  });
});
