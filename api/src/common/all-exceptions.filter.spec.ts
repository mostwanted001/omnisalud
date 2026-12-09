import { BadRequestException, HttpStatus, Logger, type ArgumentsHost } from '@nestjs/common';
import { AllExceptionsFilter, extractPgCode } from './all-exceptions.filter';

function makeHost(url = '/auth/me?email=secreto@ejemplo.cl') {
  const res = {
    headersSent: false,
    locals: { requestId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' },
    status: jest.fn().mockReturnThis(),
    json: jest.fn().mockReturnThis(),
  };
  const req = { method: 'GET', originalUrl: url, url };
  const host = {
    switchToHttp: () => ({ getRequest: () => req, getResponse: () => res }),
  } as unknown as ArgumentsHost;
  return { host, res };
}

describe('AllExceptionsFilter', () => {
  let errorSpy: jest.SpyInstance;
  let warnSpy: jest.SpyInstance;

  beforeEach(() => {
    errorSpy = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    warnSpy = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  });
  afterEach(() => jest.restoreAllMocks());

  it('error de Drizzle con causa de pg → 500 genérico; log solo con código, sin SQL ni params', () => {
    const pgError = Object.assign(new Error('duplicate key value violates unique constraint'), {
      code: '23505',
    });
    const drizzleError = Object.assign(
      new Error('Failed query: insert into patients ... params: 12.345.678-9'),
      { query: 'insert into patients', params: ['12.345.678-9'], cause: pgError },
    );
    const { host, res } = makeHost();

    new AllExceptionsFilter().catch(drizzleError, host);

    expect(res.status).toHaveBeenCalledWith(500);
    expect(res.json).toHaveBeenCalledWith({ statusCode: 500, message: 'Error interno del servidor' });
    const line = errorSpy.mock.calls[0][0] as string;
    expect(errorSpy.mock.calls[0]).toHaveLength(1); // sin stack como segundo argumento
    expect(line).toBe('GET /auth/me 500 pg=23505 rid=aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa');
    expect(line).not.toMatch(/insert|12\.345|secreto|duplicate/);
  });

  it('HttpException conserva status y cuerpo (p. ej. 400 de ValidationPipe)', () => {
    const ex = new BadRequestException(['email must be an email']);
    const { host, res } = makeHost('/auth/login');

    new AllExceptionsFilter().catch(ex, host);

    expect(res.status).toHaveBeenCalledWith(HttpStatus.BAD_REQUEST);
    expect(res.json).toHaveBeenCalledWith(ex.getResponse());
    expect(warnSpy).toHaveBeenCalledWith(expect.stringMatching(/^GET \/auth\/login 400 rid=/));
  });

  it('extractPgCode ignora códigos que no son SQLSTATE', () => {
    expect(extractPgCode({ code: 'ECONNREFUSED' })).toBeUndefined();
    expect(extractPgCode({ cause: { cause: { code: '42P01' } } })).toBe('42P01');
    expect(extractPgCode('texto')).toBeUndefined();
  });
});
