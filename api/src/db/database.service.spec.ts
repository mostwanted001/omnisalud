import { EventEmitter } from 'node:events';
import { Logger, NotFoundException } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import { Pool } from 'pg';
import type { Env } from '../config/env';
import { DatabaseService } from './database.service';

const CTX = { clinicId: 'clinica', userId: 'usuario' };

/** Conexión falsa: `failOn` hace fallar las sentencias que empiecen con ese texto */
class FakeClient extends EventEmitter {
  readonly statements: string[] = [];
  readonly release = jest.fn();
  constructor(private readonly failOn: Record<string, Error> = {}) { super(); }

  query({ text }: { text: string }) {
    const statement = text.trim();
    this.statements.push(statement);
    const failure = Object.entries(this.failOn).find(([start]) => statement.startsWith(start));
    return failure ? Promise.reject(failure[1]) : Promise.resolve({ rows: [], rowCount: 0 });
  }
}

describe('DatabaseService: conexiones cortadas', () => {
  let service: DatabaseService;
  let logged: jest.SpyInstance;
  let connect: jest.SpyInstance;

  beforeEach(() => {
    logged = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    connect = jest.spyOn(Pool.prototype, 'connect');
    // El pool es perezoso: no se conecta hasta que se le pide
    service = new DatabaseService({ get: () => 'postgresql://nadie@127.0.0.1:1/nada' } as unknown as ConfigService<Env, true>);
  });
  afterEach(async () => {
    await service.onModuleDestroy();
    jest.restoreAllMocks();
  });

  const use = (client: FakeClient) => {
    connect.mockImplementation(() => Promise.resolve(client));
    return client;
  };

  it('éxito: COMMIT, devuelve la conexión al pool y no deja listeners', async () => {
    const client = use(new FakeClient());
    await expect(service.withClinic(CTX, () => Promise.resolve('ok'))).resolves.toBe('ok');
    expect(client.statements.at(0)).toBe('begin');
    expect(client.statements.at(1)).toContain('set_config');
    expect(client.statements.at(-1)).toBe('commit');
    expect(client.release.mock.calls).toEqual([[false]]);
    expect(client.listenerCount('error')).toBe(0);
  });

  it('error de fn (p. ej. 404): ROLLBACK, mismo error y la conexión se reutiliza', async () => {
    const client = use(new FakeClient());
    const error = new NotFoundException();
    await expect(service.withClinic(CTX, () => Promise.reject(error))).rejects.toBe(error);
    expect(client.statements.at(-1)).toBe('rollback');
    expect(client.release.mock.calls).toEqual([[false]]);
  });

  it.each(['begin', 'commit'])('si falla %s, la conexión se devuelve una vez y se descarta', async (statement) => {
    const client = use(new FakeClient({ [statement]: new Error('falla') }));
    await expect(service.withClinic(CTX, () => Promise.resolve('ok'))).rejects.toThrow();
    expect(client.release.mock.calls).toEqual([[true]]);
  });

  it('si también falla el ROLLBACK, sale el error original y la conexión se descarta', async () => {
    const client = use(new FakeClient({ rollback: new Error('sin conexión') }));
    const error = Object.assign(new Error('original'), { code: '57P01' });
    await expect(service.withClinic(CTX, () => Promise.reject(error))).rejects.toBe(error);
    expect(client.release.mock.calls).toEqual([[true]]);
  });

  it('corte durante la transacción: no lanza, descarta la conexión y loguea solo el código', async () => {
    const client = use(new FakeClient());
    await service.withClinic(CTX, () => {
      client.emit('error', Object.assign(new Error('ZZ-SECRETO'), { code: 'ECONNRESET' }));
      return Promise.resolve();
    });
    expect(client.release.mock.calls).toEqual([[true]]);
    expect(logged.mock.calls).toEqual([['Conexión a Postgres perdida code=ECONNRESET']]);
  });

  it('corte de una conexión inactiva: el pool tiene quien escuche y no se loguea el mensaje', () => {
    const pool = (service as unknown as { pool: Pool }).pool;
    expect(() => pool.emit('error', new Error('ZZ-SECRETO'), {} as never)).not.toThrow();
    expect(logged.mock.calls).toEqual([['Conexión a Postgres perdida code=-']]);
  });
});
