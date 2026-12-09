import { UnauthorizedException } from '@nestjs/common';
import type { JwtService } from '@nestjs/jwt';
import * as argon2 from 'argon2';
import argon2Module = require('argon2'); // objeto CJS real: espiable (el de `import *` no lo es)
import type { DatabaseService } from '../db/database.service';
import { AuthService } from './auth.service';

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
function makeDb(foundUser: FoundUser | undefined, clinics: object[] = []) {
  const execute = jest
    .fn()
    .mockResolvedValueOnce({ rows: foundUser ? [foundUser] : [] })
    .mockResolvedValueOnce({ rows: clinics });
  const db = {
    withoutClinic: jest.fn((fn: (d: unknown) => Promise<unknown>) => fn({ execute })),
    withClinic: jest.fn(),
  };
  return { db, execute };
}

function makeJwt() {
  return { signAsync: jest.fn().mockResolvedValue('token.firmado.falso') };
}

function build(foundUser: FoundUser | undefined, clinics: object[] = []) {
  const { db, execute } = makeDb(foundUser, clinics);
  const jwt = makeJwt();
  const service = new AuthService(db as unknown as DatabaseService, jwt as unknown as JwtService);
  return { service, db, execute, jwt };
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
    const { service, execute, jwt } = build(user, [
      { clinic_id: CLINIC_ID, clinic_name: 'Clínica Ficticia', role: 'dentist' },
    ]);

    const res = await service.login('prueba@ejemplo.cl', PASSWORD);

    expect(res).toEqual({
      accessToken: 'token.firmado.falso',
      user: { id: USER_ID, fullName: 'Usuaria de Prueba' },
      clinic: { id: CLINIC_ID, name: 'Clínica Ficticia' },
      role: 'dentist',
    });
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
});
