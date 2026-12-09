import { UnauthorizedException, type ExecutionContext } from '@nestjs/common';
import type { Reflector } from '@nestjs/core';
import type { JwtService } from '@nestjs/jwt';
import type { DatabaseService } from '../db/database.service';
import { JwtAuthGuard } from './jwt-auth.guard';

const SUB = '11111111-1111-4111-8111-111111111111';
const CID = '22222222-2222-4222-8222-222222222222';

function setup(opts: { payload?: object; verifyFails?: boolean; dbRows?: object[]; dbError?: Error }) {
  const jwt = {
    verifyAsync: opts.verifyFails
      ? jest.fn().mockRejectedValue(new Error('jwt expired'))
      : jest.fn().mockResolvedValue(opts.payload ?? { sub: SUB, cid: CID, role: 'admin' }),
  };
  const reflector = { getAllAndOverride: jest.fn().mockReturnValue(false) };
  const execute = opts.dbError
    ? jest.fn().mockRejectedValue(opts.dbError)
    : jest.fn().mockResolvedValue({ rows: opts.dbRows ?? [] });
  const db = { withoutClinic: jest.fn((fn: (d: unknown) => Promise<unknown>) => fn({ execute })) };
  const req: { headers: Record<string, string>; user?: unknown } = {
    headers: { authorization: 'Bearer a.b.c' },
  };
  const ctx = {
    getHandler: () => undefined,
    getClass: () => undefined,
    switchToHttp: () => ({ getRequest: () => req }),
  } as unknown as ExecutionContext;
  const guard = new JwtAuthGuard(
    jwt as unknown as JwtService,
    reflector as unknown as Reflector,
    db as unknown as DatabaseService,
  );
  return { guard, ctx, req, execute };
}

describe('JwtAuthGuard', () => {
  it('usa el rol de la BD, no el del token', async () => {
    const { guard, ctx, req } = setup({
      payload: { sub: SUB, cid: CID, role: 'admin' },
      dbRows: [{ role: 'reception' }],
    });
    await expect(guard.canActivate(ctx)).resolves.toBe(true);
    expect(req.user).toEqual({ userId: SUB, clinicId: CID, role: 'reception' });
  });

  it('sin membresía activa (NULL) → 401', async () => {
    const { guard, ctx, req } = setup({ dbRows: [{ role: null }] });
    await expect(guard.canActivate(ctx)).rejects.toBeInstanceOf(UnauthorizedException);
    expect(req.user).toBeUndefined();
  });

  it('sin fila → 401', async () => {
    const { guard, ctx } = setup({ dbRows: [] });
    await expect(guard.canActivate(ctx)).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('rol de la BD fuera de VALID_ROLES → 401', async () => {
    const { guard, ctx } = setup({ dbRows: [{ role: 'superadmin' }] });
    await expect(guard.canActivate(ctx)).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('payload con sub no UUID → 401 sin consultar la BD', async () => {
    const { guard, ctx, execute } = setup({ payload: { sub: "x' OR 1=1", cid: CID, role: 'admin' } });
    await expect(guard.canActivate(ctx)).rejects.toBeInstanceOf(UnauthorizedException);
    expect(execute).not.toHaveBeenCalled();
  });

  it('token inválido → 401 sin consultar la BD', async () => {
    const { guard, ctx, execute } = setup({ verifyFails: true });
    await expect(guard.canActivate(ctx)).rejects.toBeInstanceOf(UnauthorizedException);
    expect(execute).not.toHaveBeenCalled();
  });

  it('error de BD → se propaga (500 en el filtro), no se disfraza de 401', async () => {
    const { guard, ctx } = setup({ dbError: new Error('connection refused') });
    await expect(guard.canActivate(ctx)).rejects.not.toBeInstanceOf(UnauthorizedException);
  });
});
