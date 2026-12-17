// Tests unitarios de PatientsService con DatabaseService y transacción simulados.
// Datos inventados (regla 11).
import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { PgDialect } from 'drizzle-orm/pg-core';
import type { SQL } from 'drizzle-orm';
import type { AuthUser } from '../auth/auth.types';
import type { DatabaseService } from '../db/database.service';
import { PATIENTS_DOCUMENT_UNIQUE, PATIENTS_INTERNAL_NUMBER_UNIQUE } from '../db/schema';
import type { CreatePatientDto } from './dto/create-patient.dto';
import type { ListPatientsQueryDto } from './dto/list-patients-query.dto';
import { INTERNAL_NUMBER_LOCK_NS, PatientsService } from './patients.service';

const CLINIC_A = 'c11a0000-0000-4000-8000-00000000000a';
const USER_A = 'a0a00000-0000-4000-8000-000000000001';
const PATIENT_ID = 'fa000000-0000-4000-8000-000000000001';
const ctxA: AuthUser = { clinicId: CLINIC_A, userId: USER_A, role: 'reception' };

const dialect = new PgDialect();
const render = (s: SQL) => dialect.sqlToQuery(s);

/** Marca un resultado de la cola como error (la consulta rechaza) */
class Fail {
  constructor(readonly err: unknown) {}
}

type Call = { method: string; args: unknown[] };

/**
 * Transacción falsa: cada consulta de drizzle (select/insert/update encadenados)
 * es un thenable que resuelve con el siguiente resultado de la cola.
 * Registra cada método llamado y sus argumentos para inspeccionarlos.
 */
function makeTx(queue: unknown[]) {
  const calls: Call[] = [];
  const order: string[] = [];
  const chain = (root: string) => {
    const builder: Record<string, unknown> = {};
    const handler: ProxyHandler<Record<string, unknown>> = {
      get(_t, prop) {
        if (prop === 'then') {
          const next = queue.shift();
          return (res: (v: unknown) => unknown, rej: (e: unknown) => unknown) =>
            (next instanceof Fail ? Promise.reject(next.err) : Promise.resolve(next)).then(res, rej);
        }
        return (...args: unknown[]) => {
          calls.push({ method: `${root}.${String(prop)}`, args });
          return proxy;
        };
      },
    };
    const proxy = new Proxy(builder, handler);
    return proxy;
  };
  const tx = {
    execute: jest.fn((..._args: unknown[]) => {
      order.push('execute');
      return Promise.resolve({ rows: [] });
    }),
    select: jest.fn((...args: unknown[]) => {
      order.push('select');
      calls.push({ method: 'select', args });
      return chain('select');
    }),
    insert: jest.fn((...args: unknown[]) => {
      order.push('insert');
      calls.push({ method: 'insert', args });
      return chain('insert');
    }),
    update: jest.fn((...args: unknown[]) => {
      order.push('update');
      calls.push({ method: 'update', args });
      return chain('update');
    }),
  };
  const argsOf = (method: string) => calls.filter((c) => c.method === method).map((c) => c.args);
  return { tx, calls, order, argsOf };
}

function build(queue: unknown[]) {
  const fake = makeTx(queue);
  const db = {
    withClinic: jest.fn((_ctx: unknown, fn: (tx: unknown) => Promise<unknown>) => fn(fake.tx)),
    withoutClinic: jest.fn(),
  };
  const service = new PatientsService(db as unknown as DatabaseService);
  return { service, db, ...fake };
}

const listQuery = (over: Partial<ListPatientsQueryDto> = {}): ListPatientsQueryDto =>
  ({ page: 1, limit: 20, archived: false, ...over }) as ListPatientsQueryDto;

const createInput: CreatePatientDto = {
  documentType: 'rut',
  documentNumber: '12345678-5',
  firstName: 'Paciente',
  lastName: 'De Prueba',
  notes: 'Nota inventada',
};

const pgUnique = (constraint: string) =>
  Object.assign(new Error('Failed query: ... params: ...'), {
    cause: { code: '23505', constraint },
  });

describe('PatientsService', () => {
  describe('list', () => {
    it('usa withClinic con el ctx, filtra clínica y activos, y pagina', async () => {
      const { service, db, argsOf } = build([[{ total: 45 }], [{ id: PATIENT_ID }]]);

      const res = await service.list(ctxA, listQuery({ page: 3, limit: 10 }));

      expect(res).toEqual({ items: [{ id: PATIENT_ID }], total: 45, page: 3, limit: 10 });
      expect(db.withClinic).toHaveBeenCalledWith(ctxA, expect.any(Function));
      expect(argsOf('select.limit')).toEqual([[10]]);
      expect(argsOf('select.offset')).toEqual([[20]]);

      const where = render(argsOf('select.where')[0][0] as SQL);
      expect(where.sql).toContain('"patients"."clinic_id" = $1');
      expect(where.sql).toContain('"patients"."is_active" = $2');
      expect(where.params).toEqual([CLINIC_A, true]);
    });

    it('archived=true muestra solo archivados', async () => {
      const { service, argsOf } = build([[{ total: 0 }], []]);
      await service.list(ctxA, listQuery({ archived: true }));
      expect(render(argsOf('select.where')[0][0] as SQL).params).toEqual([CLINIC_A, false]);
    });

    it('q: ILIKE con comodines escapados y ESCAPE explícito', async () => {
      const { service, argsOf } = build([[{ total: 0 }], []]);
      await service.list(ctxA, listQuery({ q: '50%_\\' }));

      const where = render(argsOf('select.where')[0][0] as SQL);
      expect(where.sql).toContain(`ILIKE $3 ESCAPE '\\'`);
      expect(where.params).toContain('%50\\%\\_\\\\%');
      // nunca el texto crudo como patrón
      expect(where.params).not.toContain('%50%_\\%');
    });

    it('q con forma de RUT: busca también la forma normalizada', async () => {
      const { service, argsOf } = build([[{ total: 0 }], []]);
      await service.list(ctxA, listQuery({ q: '12.345.678-5' }));
      const where = render(argsOf('select.where')[0][0] as SQL);
      expect(where.params).toContain('%12.345.678-5%');
      expect(where.params).toContain('%12345678-5%');
    });

    it('q solo dígitos: agrega internal_number = q además de los ILIKE', async () => {
      const { service, argsOf } = build([[{ total: 0 }], []]);
      await service.list(ctxA, listQuery({ q: '0042' }));
      const where = render(argsOf('select.where')[0][0] as SQL);
      expect(where.sql).toMatch(/"patients"\."internal_number" = \$\d+/);
      expect(where.params).toContain(42);
      expect(where.params).toContain('%0042%'); // los ILIKE siguen
    });

    it('q con letras: sin condición de internal_number', async () => {
      const { service, argsOf } = build([[{ total: 0 }], []]);
      await service.list(ctxA, listQuery({ q: '42a' }));
      const where = render(argsOf('select.where')[0][0] as SQL);
      expect(where.sql).not.toContain('"internal_number"');
    });

    it('q de dígitos fuera de integer: no rompe ni agrega la condición', async () => {
      const big = '9'.repeat(100);
      const { service, argsOf } = build([[{ total: 0 }], []]);
      await expect(service.list(ctxA, listQuery({ q: big }))).resolves.toEqual({
        items: [], total: 0, page: 1, limit: 20,
      });
      const where = render(argsOf('select.where')[0][0] as SQL);
      expect(where.sql).not.toContain('"internal_number"');
      expect(where.params.every((p) => typeof p !== 'number' || p <= 2_147_483_647)).toBe(true);
    });

    it('orden estable: apellido, nombre, id', async () => {
      const { service, argsOf } = build([[{ total: 0 }], []]);
      await service.list(ctxA, listQuery());
      const [orderBy] = argsOf('select.orderBy');
      expect(orderBy.map((s) => render(s as SQL).sql)).toEqual([
        '"patients"."last_name" asc', '"patients"."first_name" asc', '"patients"."id" asc',
      ]);
    });
  });

  describe('get', () => {
    it('otra clínica o inexistente (RLS devuelve vacío) → 404, nunca 403', async () => {
      const { service, argsOf } = build([[]]);
      await expect(service.get(ctxA, PATIENT_ID)).rejects.toBeInstanceOf(NotFoundException);
      const where = render(argsOf('select.where')[0][0] as SQL);
      expect(where.params).toEqual([PATIENT_ID, CLINIC_A]);
    });

    it('existe → la fila', async () => {
      const { service } = build([[{ id: PATIENT_ID, firstName: 'Paciente' }]]);
      await expect(service.get(ctxA, PATIENT_ID)).resolves.toEqual({ id: PATIENT_ID, firstName: 'Paciente' });
    });
  });

  describe('create', () => {
    it('toma el advisory lock, calcula MAX+1 y pone clinic/autor/número desde el ctx', async () => {
      const { service, tx, order, argsOf } = build([[{ next: 42 }], [{ id: PATIENT_ID, internalNumber: 42 }]]);

      const res = await service.create(ctxA, createInput);

      expect(res).toEqual({ id: PATIENT_ID, internalNumber: 42 });
      // Orden: lock → MAX (sentencia aparte, con snapshot nuevo) → INSERT
      expect(order).toEqual(['execute', 'select', 'insert']);

      const lock = render(tx.execute.mock.calls[0][0] as SQL);
      expect(lock.sql).toContain('pg_advisory_xact_lock');
      expect(lock.sql).toContain('hashtext(');
      expect(lock.params).toEqual([INTERNAL_NUMBER_LOCK_NS, CLINIC_A]);

      const maxWhere = render(argsOf('select.where')[0][0] as SQL);
      expect(maxWhere.params).toEqual([CLINIC_A]);

      const [[values]] = argsOf('insert.values') as [[Record<string, unknown>]];
      expect(values).toMatchObject({
        clinicId: CLINIC_A,
        createdBy: USER_A,
        internalNumber: 42,
        documentType: 'rut',
        documentNumber: '12345678-5',
        notes: 'Nota inventada',
      });
      expect(values).not.toHaveProperty('isActive');
      expect(values).not.toHaveProperty('id');
    });

    it('clínica sin pacientes → número 1', async () => {
      const { service, argsOf } = build([[{ next: 1 }], [{ id: PATIENT_ID }]]);
      await service.create(ctxA, createInput);
      expect((argsOf('insert.values')[0][0] as { internalNumber: number }).internalNumber).toBe(1);
    });

    it('23505 sobre la UNIQUE de documento → 409 genérico', async () => {
      const { service } = build([[{ next: 2 }], new Fail(pgUnique(PATIENTS_DOCUMENT_UNIQUE))]);
      const err = await service.create(ctxA, createInput).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(ConflictException);
      // El mensaje no identifica a ningún paciente ni repite el documento
      expect(JSON.stringify((err as ConflictException).getResponse())).not.toContain('12345678');
    });

    it('23505 sobre otra constraint (correlativo) NO se disfraza de 409', async () => {
      const original = pgUnique(PATIENTS_INTERNAL_NUMBER_UNIQUE);
      const { service } = build([[{ next: 2 }], new Fail(original)]);
      await expect(service.create(ctxA, createInput)).rejects.toBe(original);
    });

    it('otros errores de BD siguen igual (el filtro global responde 500)', async () => {
      const original = Object.assign(new Error('x'), { cause: { code: '23503' } });
      const { service } = build([[{ next: 2 }], new Fail(original)]);
      await expect(service.create(ctxA, createInput)).rejects.toBe(original);
    });
  });

  describe('update', () => {
    it('solo envía los campos presentes (null vacía; undefined no toca)', async () => {
      const { service, argsOf } = build([[{ id: PATIENT_ID }]]);
      await service.update(ctxA, PATIENT_ID, { lastName: 'Nuevo', socialName: null });
      expect(argsOf('update.set')).toEqual([[{ lastName: 'Nuevo', socialName: null }]]);
      expect(render(argsOf('update.where')[0][0] as SQL).params).toEqual([PATIENT_ID, CLINIC_A]);
    });

    it('null en todos los opcionales: los 17 llegan al UPDATE y devuelve el paciente actualizado', async () => {
      const allNull = {
        socialName: null, birthDate: null, sex: null, mobilePhone: null, phone: null, email: null,
        address: null, commune: null, city: null, occupation: null, insurance: null,
        referralSource: null, notes: null, guardianName: null, guardianDocument: null,
        guardianPhone: null, guardianRelationship: null,
      };
      const updated = { id: PATIENT_ID, firstName: 'Paciente', ...allNull };
      const { service, argsOf } = build([[updated]]);
      await expect(service.update(ctxA, PATIENT_ID, allNull)).resolves.toEqual(updated);
      expect(argsOf('update.set')).toEqual([[allNull]]);
    });

    it('sin campos → 400 sin tocar la BD', async () => {
      const { service, db } = build([]);
      await expect(service.update(ctxA, PATIENT_ID, {})).rejects.toBeInstanceOf(BadRequestException);
      expect(db.withClinic).not.toHaveBeenCalled();
    });

    it('otra clínica o inexistente (0 filas) → 404', async () => {
      const { service } = build([[]]);
      await expect(service.update(ctxA, PATIENT_ID, { firstName: 'X' }))
        .rejects.toBeInstanceOf(NotFoundException);
    });

    it('documento duplicado → 409', async () => {
      const { service } = build([new Fail(pgUnique(PATIENTS_DOCUMENT_UNIQUE))]);
      await expect(
        service.update(ctxA, PATIENT_ID, { documentType: 'rut', documentNumber: '12345678-5' }),
      ).rejects.toBeInstanceOf(ConflictException);
    });
  });

  describe('setActive (archive / unarchive)', () => {
    it('cambia solo si el estado es distinto', async () => {
      const { service, argsOf } = build([[{ id: PATIENT_ID, isActive: false }]]);
      const res = await service.setActive(ctxA, PATIENT_ID, false);
      expect(res).toEqual({ id: PATIENT_ID, isActive: false });
      expect(argsOf('update.set')).toEqual([[{ isActive: false }]]);
      expect(render(argsOf('update.where')[0][0] as SQL).params).toEqual([PATIENT_ID, CLINIC_A, true]);
    });

    it('idempotente: ya archivado → devuelve el paciente sin error', async () => {
      const { service, order } = build([[], [{ id: PATIENT_ID, isActive: false }]]);
      await expect(service.setActive(ctxA, PATIENT_ID, false))
        .resolves.toEqual({ id: PATIENT_ID, isActive: false });
      expect(order).toEqual(['update', 'select']);
    });

    it('otra clínica o inexistente → 404', async () => {
      const { service } = build([[], []]);
      await expect(service.setActive(ctxA, PATIENT_ID, true)).rejects.toBeInstanceOf(NotFoundException);
    });
  });
});
