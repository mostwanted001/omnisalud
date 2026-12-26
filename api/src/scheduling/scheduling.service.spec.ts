// Tests unitarios de sillones, horarios, bloqueos, disponibilidad y miembros, y de los roles
// de todas sus rutas. SQL real de drizzle sobre una base falsa. Datos inventados (regla 11).
import {
  BadRequestException, ConflictException, ForbiddenException, NotFoundException,
} from '@nestjs/common';
import type { AuthUser, Role } from '../auth/auth.types';
import { IS_PUBLIC, ROLES } from '../auth/decorators';
import { BranchAccessService } from '../branches/branch-access.service';
import type { DatabaseService } from '../db/database.service';
import { CHAIRS_ACTIVE_NAME_UNIQUE, PROFESSIONAL_SCHEDULES_NO_OVERLAP } from '../db/schema';
import { MembersController } from '../members/members.controller';
import { MembersService } from '../members/members.service';
import { makeFakeDb, type Rows } from '../test-utils/fake-db.util-spec';
import { AvailabilityController } from './availability.controller';
import { AvailabilityService } from './availability.service';
import { ChairsController } from './chairs.controller';
import { ChairsService } from './chairs.service';
import type { CreateScheduleBlockDto } from './dto/schedule-block.dto';
import { ScheduleBlocksController } from './schedule-blocks.controller';
import { ScheduleBlocksService } from './schedule-blocks.service';
import { SchedulesController } from './schedules.controller';
import { SchedulesService } from './schedules.service';

const CLINIC = 'c11a0000-0000-4000-8000-00000000000a';
const USER = 'a0a00000-0000-4000-8000-000000000001';
const OTHER = 'a0a00000-0000-4000-8000-000000000002';
const BRANCH = 'ba5a0000-0000-4000-8000-000000000001';
const CHAIR = 'c4a10000-0000-4000-8000-000000000001';
const ID = '5e5e0000-0000-4000-8000-000000000001';
const DATE = '2026-12-16T12:00:00.000Z';
const ctx = (role: Role = 'admin'): AuthUser => ({ clinicId: CLINIC, userId: USER, role });

const ACCESS: Rows = [[BRANCH]]; // assertBranchAccess: accesible
const TZ: Rows = [['America/Santiago']];

/** Filas en el orden de las columnas de cada servicio */
const chairRow = (isActive = true): unknown[] => [CHAIR, BRANCH, 'Sillón 1', 10, isActive, DATE, DATE];
const scheduleRow = (isActive = true): unknown[] =>
  [ID, BRANCH, OTHER, 1, '09:00:00', '13:00:00', 15, isActive, DATE, DATE];
const blockRow = (professionalId: string | null = null, chairId: string | null = null): unknown[] =>
  [ID, BRANCH, DATE, DATE, 'Motivo', professionalId, chairId, DATE];
/** findProfessional: rol, activo, sucursal asignada */
const professional = (role: Role = 'dentist', isActive = true, assigned = true): Rows => [[role, isActive, assigned]];

const pgError = (code: string, constraint: string) =>
  Object.assign(new Error('Failed query: insert ... params: datos'), { cause: { code, constraint } });
const failingDb = (err: Error) =>
  ({ withClinic: () => Promise.reject(err) }) as unknown as DatabaseService;

type Service<T> = new (db: DatabaseService, access: BranchAccessService) => T;
function build<T>(Target: Service<T>, results: Rows[]) {
  const fake = makeFakeDb(results);
  return { service: new Target(fake.db, new BranchAccessService(fake.db)), ...fake };
}
const failing = <T>(Target: Service<T>, err: Error): T => {
  const db = failingDb(err);
  return new Target(db, new BranchAccessService(db));
};

describe('ChairsService', () => {
  it('sucursal sin acceso → 404 en toda operación, sin tocar los sillones', async () => {
    const attempts: ((s: ChairsService) => Promise<unknown>)[] = [
      (s) => s.list(ctx('reception'), BRANCH, false),
      (s) => s.create(ctx(), BRANCH, { name: 'X' }),
      (s) => s.update(ctx(), BRANCH, CHAIR, { name: 'X' }),
      (s) => s.setActive(ctx(), BRANCH, CHAIR, false),
    ];
    for (const attempt of attempts) {
      const { service, queries } = build(ChairsService, [[]]);
      await expect(attempt(service)).rejects.toBeInstanceOf(NotFoundException);
      expect(queries).toHaveLength(1);
    }
  });

  it('list: por clínica, sucursal y estado; sin clinicId', async () => {
    const { service, queries } = build(ChairsService, [ACCESS, [chairRow()]]);
    const [row] = await service.list(ctx(), BRANCH, true);
    expect(row).not.toHaveProperty('clinicId');
    expect(queries[1].params).toEqual([CLINIC, BRANCH, false]);
  });

  it.each([[10, 20], [null, 10], [9_995, 10_000]])('create sin sortOrder: último %p → %i', async (last, expected) => {
    const { service, writes } = build(ChairsService, [ACCESS, [[last]], [chairRow()]]);
    await service.create(ctx(), BRANCH, { name: 'Sillón 2' });
    expect(writes()[0].params).toEqual([CLINIC, BRANCH, 'Sillón 2', expected]);
  });

  it('archivar el último activo → 409; con otro activo, se archiva, con la sucursal bloqueada', async () => {
    const last = build(ChairsService, [ACCESS, ACCESS, [chairRow()], []]);
    await expect(last.service.setActive(ctx(), BRANCH, CHAIR, false)).rejects.toBeInstanceOf(ConflictException);
    expect(last.writes()).toEqual([]);
    expect(last.queries[1].sql).toMatch(/from "branches" .*for no key update$/);

    const ok = build(ChairsService, [ACCESS, ACCESS, [chairRow()], [[ID]], [chairRow(false)]]);
    await expect(ok.service.setActive(ctx(), BRANCH, CHAIR, false)).resolves.toMatchObject({ isActive: false });
  });

  it.each([true, false])('setActive(%s) es idempotente: no escribe', async (isActive) => {
    const { service, writes } = build(ChairsService, [ACCESS, ACCESS, [chairRow(isActive)]]);
    await expect(service.setActive(ctx(), BRANCH, CHAIR, isActive)).resolves.toMatchObject({ isActive });
    expect(writes()).toEqual([]);
  });

  it('update vacío → 400; inexistente → 404; nombre repetido → 409', async () => {
    await expect(build(ChairsService, []).service.update(ctx(), BRANCH, CHAIR, {}))
      .rejects.toBeInstanceOf(BadRequestException);
    await expect(build(ChairsService, [ACCESS, []]).service.update(ctx(), BRANCH, CHAIR, { name: 'X' }))
      .rejects.toBeInstanceOf(NotFoundException);
    const duplicated = failing(ChairsService, pgError('23505', CHAIRS_ACTIVE_NAME_UNIQUE));
    await expect(duplicated.create(ctx(), BRANCH, { name: 'X' })).rejects.toBeInstanceOf(ConflictException);
    await expect(duplicated.setActive(ctx(), BRANCH, CHAIR, true)).rejects.toBeInstanceOf(ConflictException);
  });
});

describe('SchedulesService', () => {
  const dto = { branchId: BRANCH, professionalId: OTHER, weekday: 1, startTime: '09:00', endTime: '13:00' };

  it('create: bloquea al profesional antes de validar; intervalo por defecto 15; horas HH:mm', async () => {
    const { service, queries, writes } = build(SchedulesService, [ACCESS, [[OTHER]], professional(), [scheduleRow()]]);
    await expect(service.create(ctx(), dto)).resolves.toMatchObject({ startTime: '09:00', endTime: '13:00' });
    expect(queries[1].sql).toMatch(/from "clinic_members" .*for no key update$/);
    expect(writes()[0].params).toEqual([CLINIC, BRANCH, OTHER, 1, '09:00', '13:00', 15]);
  });

  it.each([
    ['no es miembro', [], NotFoundException],
    ['inactivo', professional('dentist', false), NotFoundException],
    ['asistente', professional('assistant'), NotFoundException],
    ['recepción', professional('reception'), NotFoundException],
    ['sin la sucursal', professional('dentist', true, false), ConflictException],
  ] as [string, Rows, typeof NotFoundException][])('create, profesional: %s', async (_l, rows, error) => {
    const { service, writes } = build(SchedulesService, [ACCESS, [], rows]);
    await expect(service.create(ctx(), dto)).rejects.toBeInstanceOf(error);
    expect(writes()).toEqual([]);
  });

  it('create: un admin atiende en cualquier sucursal, sin asignación', async () => {
    const { service } = build(SchedulesService, [ACCESS, [[OTHER]], professional('admin', true, false), [scheduleRow()]]);
    await expect(service.create(ctx(), dto)).resolves.toMatchObject({ id: ID });
  });

  it.each([
    ['fin antes del inicio', { endTime: '08:00' }],
    ['fin igual al inicio', { endTime: '09:00' }],
    ['intervalo que no cabe', { endTime: '09:20', slotMinutes: 30 }],
  ])('create: %s → 400 sin tocar la base', async (_l, over) => {
    const { service, withClinic } = build(SchedulesService, []);
    await expect(service.create(ctx(), { ...dto, ...over })).rejects.toBeInstanceOf(BadRequestException);
    expect(withClinic).not.toHaveBeenCalled();
  });

  it('update valida el estado resultante, releído tras el bloqueo', async () => {
    const read: Rows = [scheduleRow()];
    const bad = build(SchedulesService, [read, [[OTHER]], read]);
    await expect(bad.service.update(ctx(), ID, { startTime: '13:30' })).rejects.toBeInstanceOf(BadRequestException);
    expect(bad.writes()).toEqual([]);

    const ok = build(SchedulesService, [read, [[OTHER]], read, [scheduleRow()]]);
    await ok.service.update(ctx(), ID, { endTime: '14:00' });
    expect(ok.writes()[0].sql).toMatch(/^update "professional_schedules" set "end_time" = \$1 where/);
  });

  it('update vacío → 400; inexistente o de sucursal inaccesible → 404', async () => {
    await expect(build(SchedulesService, []).service.update(ctx(), ID, {})).rejects.toBeInstanceOf(BadRequestException);
    await expect(build(SchedulesService, [[]]).service.update(ctx(), ID, { weekday: 2 }))
      .rejects.toBeInstanceOf(NotFoundException);
  });

  it('cruce → 409 genérico al crear, editar y desarchivar; otro error sigue igual', async () => {
    const service = failing(SchedulesService, pgError('23P01', PROFESSIONAL_SCHEDULES_NO_OVERLAP));
    for (const p of [service.create(ctx(), dto), service.update(ctx(), ID, { weekday: 2 }), service.setActive(ctx(), ID, true)]) {
      await expect(p).rejects.toBeInstanceOf(ConflictException);
    }
    const other = pgError('23P01', 'otra');
    await expect(failing(SchedulesService, other).create(ctx(), dto)).rejects.toBe(other);
  });

  it.each([true, false])('setActive(%s) es idempotente: no escribe', async (isActive) => {
    const read: Rows = [scheduleRow(isActive)];
    const { service, writes } = build(SchedulesService, [read, [[OTHER]], read]);
    await expect(service.setActive(ctx(), ID, isActive)).resolves.toMatchObject({ isActive });
    expect(writes()).toEqual([]);
  });
});

describe('ScheduleBlocksService', () => {
  const dto = (over: Partial<CreateScheduleBlockDto> = {}): CreateScheduleBlockDto =>
    ({ branchId: BRANCH, startsAt: '2026-09-18T03:00Z', endsAt: '2026-09-19T03:00Z', reason: 'Feriado', ...over });

  it('list: rango en días locales, y con professionalId incluye los que no son de otro', async () => {
    const { service, queries } = build(ScheduleBlocksService, [ACCESS, TZ, []]);
    await service.list(ctx(), { branchId: BRANCH, from: '2026-03-02', to: '2026-03-08', professionalId: OTHER });
    expect(queries[2].params)
      .toEqual([CLINIC, BRANCH, '2026-03-09T03:00:00.000Z', '2026-03-02T03:00:00.000Z', OTHER]);
    expect(queries[2].sql).toContain('("schedule_blocks"."professional_id" is null or');
  });

  it.each([
    ['admin', 'admin', OTHER, 'Motivo'],
    ['el propio dentist', 'dentist', USER, 'Motivo'],
    ['otro dentist', 'dentist', OTHER, null],
    ['recepción', 'reception', OTHER, null],
    ['asistente', 'assistant', OTHER, null],
    ['recepción, bloqueo de la sucursal', 'reception', null, 'Motivo'],
  ] as [string, Role, string | null, string | null][])('motivo visto por %s', async (_l, role, professionalId, expected) => {
    const { service } = build(ScheduleBlocksService, [ACCESS, TZ, [blockRow(professionalId)]]);
    const [row] = await service.list(ctx(role), { branchId: BRANCH, from: '2026-03-02', to: '2026-03-02' });
    expect(row.reason).toBe(expected);
    expect(row).not.toHaveProperty('createdBy');
  });

  it('rango invertido o demasiado largo → 400 sin tocar la base', async () => {
    const { service, withClinic } = build(ScheduleBlocksService, []);
    for (const [from, to] of [['2026-03-02', '2026-03-01'], ['2026-01-01', '2027-01-02']]) {
      await expect(service.list(ctx(), { branchId: BRANCH, from, to })).rejects.toBeInstanceOf(BadRequestException);
    }
    expect(withClinic).not.toHaveBeenCalled();
  });

  it('dentist: el professionalId del body se ignora, es suyo', async () => {
    const { service, writes } = build(ScheduleBlocksService, [ACCESS, [blockRow(USER)]]);
    await service.create(ctx('dentist'), dto({ professionalId: OTHER }));
    expect(writes()[0].params).toEqual([
      CLINIC, BRANCH, '2026-09-18T03:00:00.000Z', '2026-09-19T03:00:00.000Z', 'Feriado', USER, null, USER,
    ]);
  });

  it('dentist con chairId → 403', async () => {
    await expect(build(ScheduleBlocksService, []).service.create(ctx('dentist'), dto({ chairId: CHAIR })))
      .rejects.toBeInstanceOf(ForbiddenException);
  });

  it.each([
    ['profesional y sillón a la vez', { professionalId: OTHER, chairId: CHAIR }],
    ['fin igual al inicio', { endsAt: '2026-09-18T03:00Z' }],
    ['más de 366 días', { endsAt: '2027-09-19T03:00:01Z' }],
  ])('admin, %s → 400 sin tocar la base', async (_l, over) => {
    const { service, withClinic } = build(ScheduleBlocksService, []);
    await expect(service.create(ctx(), dto(over))).rejects.toBeInstanceOf(BadRequestException);
    expect(withClinic).not.toHaveBeenCalled();
  });

  it('admin: sillón archivado o de otra sucursal → 404; profesional sin la sucursal → 409', async () => {
    await expect(build(ScheduleBlocksService, [ACCESS, []]).service.create(ctx(), dto({ chairId: CHAIR })))
      .rejects.toThrow('Sillón no encontrado');
    await expect(build(ScheduleBlocksService, [ACCESS, professional('dentist', true, false)])
      .service.create(ctx(), dto({ professionalId: OTHER }))).rejects.toBeInstanceOf(ConflictException);
  });

  // [rol, professional_id, created_by, ¿puede?]
  it.each([
    ['admin, de otro', 'admin', OTHER, OTHER, true],
    ['admin, de la sucursal', 'admin', null, OTHER, true],
    ['dentist, suyo y creado por él', 'dentist', USER, USER, true],
    ['dentist, suyo pero creado por un admin', 'dentist', USER, OTHER, false],
    ['dentist, de otro', 'dentist', OTHER, OTHER, false],
    ['dentist, de la sucursal, creado cuando era admin', 'dentist', null, USER, false],
  ] as [string, Role, string | null, string, boolean][])('remove: %s', async (_l, role, prof, createdBy, allowed) => {
    const { service, writes } = build(ScheduleBlocksService, [[[prof, createdBy]], [[ID]]]);
    if (allowed) {
      await expect(service.remove(ctx(role), ID)).resolves.toBeUndefined();
      expect(writes()[0].params).toEqual([ID, CLINIC]);
    } else {
      await expect(service.remove(ctx(role), ID)).rejects.toBeInstanceOf(ForbiddenException);
      expect(writes()).toEqual([]);
    }
  });

  it('remove: inexistente, inaccesible o quitado mientras tanto → 404', async () => {
    await expect(build(ScheduleBlocksService, [[]]).service.remove(ctx(), ID)).rejects.toBeInstanceOf(NotFoundException);
    await expect(build(ScheduleBlocksService, [[[null, USER]], []]).service.remove(ctx(), ID))
      .rejects.toBeInstanceOf(NotFoundException);
  });
});

describe('AvailabilityService', () => {
  const query = { branchId: BRANCH, professionalId: OTHER, from: '2026-03-02', to: '2026-03-02' };

  it('horario menos bloqueos, en ISO y con la zona de la clínica', async () => {
    const { service } = build(AvailabilityService, [
      ACCESS, professional(), TZ, [[1, '09:00:00', '13:00:00', 15]],
      [['2026-03-02T13:00:00Z', '2026-03-02T14:00:00Z', null, null]], [[CHAIR]],
    ]);
    await expect(service.find(ctx('reception'), query)).resolves.toEqual({
      timezone: 'America/Santiago',
      windows: [
        { startsAt: '2026-03-02T12:00:00.000Z', endsAt: '2026-03-02T13:00:00.000Z', slotMinutes: 15 },
        { startsAt: '2026-03-02T14:00:00.000Z', endsAt: '2026-03-02T16:00:00.000Z', slotMinutes: 15 },
      ],
    });
  });

  it.each([
    ['inactivo', professional('dentist', false)],
    ['cambió a recepción', professional('reception')],
    ['perdió la sucursal', professional('dentist', true, false)],
  ])('profesional %s → sin franjas, sin leer horarios', async (_l, rows) => {
    const { service, queries } = build(AvailabilityService, [ACCESS, rows, TZ]);
    await expect(service.find(ctx(), query)).resolves.toEqual({ timezone: 'America/Santiago', windows: [] });
    expect(queries).toHaveLength(3);
  });

  it('no es miembro → 404; más de 31 días → 400', async () => {
    await expect(build(AvailabilityService, [ACCESS, []]).service.find(ctx(), query))
      .rejects.toBeInstanceOf(NotFoundException);
    await expect(build(AvailabilityService, []).service.find(ctx(), { ...query, to: '2026-04-02' }))
      .rejects.toBeInstanceOf(BadRequestException);
  });
});

describe('MembersService', () => {
  it('admin con todas las activas; los demás, solo las asignadas; sin datos de contacto', async () => {
    const main = { id: BRANCH, name: 'Casa matriz', isMain: true };
    const second = { id: ID, name: 'Dos', isMain: false };
    const fake = makeFakeDb([
      [[USER, 'QA Admin', 'admin'], [OTHER, 'QA Dentista', 'dentist']],
      [[BRANCH, 'Casa matriz', true], [ID, 'Dos', false]],
      // La última es de una sucursal archivada: no está entre las activas
      [[OTHER, ID], [OTHER, CHAIR]],
    ]);
    await expect(new MembersService(fake.db).list(ctx('reception'))).resolves.toEqual([
      { userId: USER, fullName: 'QA Admin', role: 'admin', branches: [main, second] },
      { userId: OTHER, fullName: 'QA Dentista', role: 'dentist', branches: [second] },
    ]);
    expect(fake.queries[0].sql).not.toMatch(/email|password|rut|phone/);
  });
});

describe('Roles de las rutas', () => {
  const ADMIN = ['admin'];
  it.each([
    [ChairsController, { list: undefined, create: ADMIN, update: ADMIN, archive: ADMIN, unarchive: ADMIN }],
    [SchedulesController, { list: undefined, create: ADMIN, update: ADMIN, archive: ADMIN, unarchive: ADMIN }],
    [ScheduleBlocksController, { list: undefined, create: ['admin', 'dentist'], remove: ['admin', 'dentist'] }],
    [AvailabilityController, { find: undefined }],
    [MembersController, { list: undefined }],
  ] as [{ prototype: object }, Record<string, string[] | undefined>][])('%p', (controller, expected) => {
    const methods = Object.getOwnPropertyNames(controller.prototype).filter((m) => m !== 'constructor');
    // Una ruta nueva sin rol declarado aquí hace fallar el test
    expect(methods.sort()).toEqual(Object.keys(expected).sort());
    expect(Reflect.getMetadata(IS_PUBLIC, controller)).toBeUndefined();
    for (const m of methods) {
      const handler = Object.getOwnPropertyDescriptor(controller.prototype, m)?.value as object;
      expect(Reflect.getMetadata(ROLES, handler)).toEqual(expected[m]);
      expect(Reflect.getMetadata(IS_PUBLIC, handler)).toBeUndefined();
    }
  });
});
