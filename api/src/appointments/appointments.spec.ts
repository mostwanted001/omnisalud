// Tests unitarios de citas: DTOs con el ValidationPipe global, servicio con el SQL real de
// drizzle sobre una base falsa, y roles de las rutas. Datos inventados (regla 11).
import {
  BadRequestException, ConflictException, ForbiddenException, NotFoundException,
  type ArgumentMetadata, type Type,
} from '@nestjs/common';
import { APPOINTMENT_NOTES_MAX, APPOINTMENT_STATUSES } from '../../../shared/src/appointments';
import { createValidationPipe } from '../app.setup';
import type { AuthUser, Role } from '../auth/auth.types';
import { IS_PUBLIC, ROLES } from '../auth/decorators';
import { BranchAccessService } from '../branches/branch-access.service';
import type { DatabaseService } from '../db/database.service';
import { APPOINTMENTS_CHAIR_NO_OVERLAP, APPOINTMENTS_PROFESSIONAL_NO_OVERLAP } from '../db/schema';
import { makeFakeDb, type Rows } from '../test-utils/fake-db.util-spec';
import { AppointmentsController } from './appointments.controller';
import { AppointmentsService } from './appointments.service';
import {
  ChangeAppointmentStatusDto, CreateAppointmentDto, ListAppointmentsQueryDto, UpdateAppointmentDto,
} from './dto/appointment.dto';

const CLINIC = 'c11a0000-0000-4000-8000-00000000000a';
const USER = 'a0a00000-0000-4000-8000-000000000001';
const OTHER = 'a0a00000-0000-4000-8000-000000000002';
const BRANCH = 'ba5a0000-0000-4000-8000-000000000001';
const CHAIR = 'c4a10000-0000-4000-8000-000000000001';
const CHAIR2 = 'c4a10000-0000-4000-8000-000000000002';
const PATIENT = '9a900000-0000-4000-8000-000000000001';
const ID = '5e5e0000-0000-4000-8000-000000000001';
const START = '2026-03-02T13:00:00.000Z';
const END = '2026-03-02T13:30:00.000Z';
const ctx = (role: Role = 'admin'): AuthUser => ({ clinicId: CLINIC, userId: USER, role });

const CREATE = {
  branchId: BRANCH, patientId: PATIENT, professionalId: OTHER, chairId: CHAIR, startsAt: START, endsAt: END,
  channel: 'phone' as const,
};

// Filas en el orden en que las pide el servicio
const ACCESS: Rows = [[BRANCH]];
const LOCK: Rows = [[OTHER]];
const PROFESSIONAL: Rows = [['dentist', true, true]];
const ACTIVE: Rows = [[true]]; // paciente o sillón activo
const FULL: Rows = [[
  ID, BRANCH, PATIENT, 'Ana', 'Prueba', null, OTHER, 'QA Dentista', CHAIR, START, END, 'scheduled', null, 'phone',
  null, START, START,
]];
const current = (status = 'scheduled', reason: string | null = null, professionalId = OTHER): Rows =>
  [[BRANCH, professionalId, CHAIR, START, END, status, reason, 'phone']];

const build = (results: Rows[]) => {
  const fake = makeFakeDb(results);
  return { service: new AppointmentsService(fake.db, new BranchAccessService(fake.db)), ...fake };
};

describe('DTOs de citas', () => {
  const pipe = createValidationPipe();
  const parse = <T>(metatype: Type<T>, v: object, type: ArgumentMetadata['type'] = 'body') =>
    pipe.transform(v, { type, metatype }) as Promise<T>;

  it('válidos; notas con varias líneas, trim y "" → null', async () => {
    await expect(parse(CreateAppointmentDto, { ...CREATE, notes: ' a\nb ' })).resolves.toMatchObject({ notes: 'a\nb' });
    await expect(parse(UpdateAppointmentDto, { notes: ' ' })).resolves.toEqual({ notes: null });
    await expect(parse(ListAppointmentsQueryDto, { branchId: BRANCH, from: '2026-03-02', to: '2026-03-08' }, 'query'))
      .resolves.toBeDefined();
    for (const status of APPOINTMENT_STATUSES) {
      await expect(parse(ChangeAppointmentStatusDto, { status })).resolves.toEqual({ status });
    }
  });

  it.each([
    ...['branchId', 'patientId', 'professionalId', 'startsAt', 'endsAt', 'channel'].map(
      (key) => [`POST sin ${key}`, CreateAppointmentDto, { ...CREATE, [key]: undefined }]),
    ['POST: instante sin zona', CreateAppointmentDto, { ...CREATE, startsAt: '2026-03-02T10:00' }],
    ['POST: canal desconocido', CreateAppointmentDto, { ...CREATE, channel: 'sms' }],
    ['POST: status no se acepta', CreateAppointmentDto, { ...CREATE, status: 'completed' }],
    ['POST: clinicId no se acepta', CreateAppointmentDto, { ...CREATE, clinicId: CLINIC }],
    ['POST: notas largas', CreateAppointmentDto, { ...CREATE, notes: 'a'.repeat(APPOINTMENT_NOTES_MAX + 1) }],
    ['PATCH: startsAt null', UpdateAppointmentDto, { startsAt: null }],
    ['PATCH: chairId null', UpdateAppointmentDto, { chairId: null }],
    ['PATCH: el paciente es inmutable', UpdateAppointmentDto, { patientId: PATIENT }],
    ['PATCH: la sucursal es inmutable', UpdateAppointmentDto, { branchId: BRANCH }],
    ['PATCH: el estado va en /status', UpdateAppointmentDto, { status: 'confirmed' }],
    ['status vacío', ChangeAppointmentStatusDto, {}],
    ['status desconocido', ChangeAppointmentStatusDto, { status: 'constructor' }],
    ['status: canal null', ChangeAppointmentStatusDto, { status: 'confirmed', channel: null }],
    ['status: motivo desconocido', ChangeAppointmentStatusDto, { status: 'cancelled', cancellationReason: 'x' }],
  ] as [string, Type<object>, object][])('%s → 400', async (_l, dto, body) => {
    await expect(parse(dto, body)).rejects.toBeInstanceOf(BadRequestException);
  });
});

describe('AppointmentsService', () => {
  const TZ: Rows = [['America/Santiago']];

  it('list: rango en días locales, con los filtros pedidos; sin clinicId ni autor', async () => {
    const { service, queries } = build([ACCESS, TZ, FULL]);
    const [row] = await service.list(ctx('assistant'), {
      branchId: BRANCH, from: '2026-03-02', to: '2026-03-08', professionalId: OTHER, chairId: CHAIR,
    });
    expect(queries[2].params)
      .toEqual([CLINIC, BRANCH, '2026-03-09T03:00:00.000Z', '2026-03-02T03:00:00.000Z', OTHER, CHAIR]);
    expect(row).toMatchObject({
      patient: { id: PATIENT, firstName: 'Ana' }, professional: { id: OTHER, fullName: 'QA Dentista' },
    });
    expect(Object.keys(row)).not.toEqual(expect.arrayContaining(['clinicId']));
    expect(Object.keys(row)).not.toEqual(expect.arrayContaining(['createdBy']));
  });

  it('list: más de 31 días → 400 sin tocar la base', async () => {
    const { service, withClinic } = build([]);
    await expect(service.list(ctx(), { branchId: BRANCH, from: '2026-03-01', to: '2026-04-01' }))
      .rejects.toBeInstanceOf(BadRequestException);
    expect(withClinic).not.toHaveBeenCalled();
  });

  it('create: bloquea profesional y luego sillón antes de insertar', async () => {
    const { service, queries, writes } = build([ACCESS, ACTIVE, LOCK, PROFESSIONAL, ACTIVE, [[ID]], FULL]);
    await expect(service.create(ctx('reception'), CREATE)).resolves.toMatchObject({ id: ID });
    expect(queries[2].sql).toMatch(/from "clinic_members" .*for no key update$/);
    expect(queries[4].sql).toMatch(/from "chairs" .*for no key update$/);
    expect(writes()).toHaveLength(1);
    expect(writes()[0].params).toEqual([CLINIC, BRANCH, PATIENT, OTHER, CHAIR, START, END, 'phone', USER]);
  });

  it('create sin sillón: usa el único activo; con varios → 400', async () => {
    const dto = { ...CREATE, chairId: undefined };
    const one = build([ACCESS, ACTIVE, LOCK, PROFESSIONAL, [[CHAIR2]], ACTIVE, [[ID]], FULL]);
    await one.service.create(ctx(), dto);
    expect(one.writes()[0].params).toContain(CHAIR2);

    const many = build([ACCESS, ACTIVE, LOCK, PROFESSIONAL, [[CHAIR], [CHAIR2]]]);
    await expect(many.service.create(ctx(), dto)).rejects.toBeInstanceOf(BadRequestException);
    expect(many.writes()).toEqual([]);
  });

  it.each([
    ['sucursal sin acceso', [[]], NotFoundException],
    ['paciente inexistente o de otra clínica', [ACCESS, []], NotFoundException],
    ['paciente archivado', [ACCESS, [[false]]], ConflictException],
    ['profesional que no es miembro', [ACCESS, ACTIVE, [], []], NotFoundException],
    ['profesional sin la sucursal', [ACCESS, ACTIVE, LOCK, [['dentist', true, false]]], ConflictException],
    ['sillón de otra sucursal', [ACCESS, ACTIVE, LOCK, PROFESSIONAL, []], NotFoundException],
    ['sillón archivado', [ACCESS, ACTIVE, LOCK, PROFESSIONAL, [[false]]], NotFoundException],
  ] as [string, Rows[], Type<Error>][])('create: %s → error sin escribir', async (_l, rows, error) => {
    const { service, writes } = build(rows);
    await expect(service.create(ctx(), CREATE)).rejects.toBeInstanceOf(error);
    expect(writes()).toEqual([]);
  });

  it.each([
    ['fin igual al inicio', { endsAt: START }],
    ['más de 24 horas', { endsAt: '2026-03-03T13:00:01.000Z' }],
  ])('create: %s → 400 sin tocar la base', async (_l, over) => {
    const { service, withClinic } = build([]);
    await expect(service.create(ctx(), { ...CREATE, ...over })).rejects.toBeInstanceOf(BadRequestException);
    expect(withClinic).not.toHaveBeenCalled();
  });

  it('dentist: no crea para otro, no toca la de otro ni entrega la suya (403)', async () => {
    const d = ctx('dentist');
    await expect(build([]).service.create(d, CREATE)).rejects.toBeInstanceOf(ForbiddenException);
    const attempts: [Rows, (s: AppointmentsService) => Promise<unknown>][] = [
      [current(), (s) => s.update(d, ID, { notes: 'x' })],
      [current(), (s) => s.changeStatus(d, ID, { status: 'confirmed' })],
      [current('scheduled', null, USER), (s) => s.update(d, ID, { professionalId: OTHER })],
    ];
    for (const [row, attempt] of attempts) {
      const { service, writes } = build([row]);
      await expect(attempt(service)).rejects.toBeInstanceOf(ForbiddenException);
      expect(writes()).toEqual([]);
    }
  });

  it('update: bloquea la cita, y solo escribe lo que viene', async () => {
    const { service, queries, writes } = build([current(), LOCK, ACTIVE, [], FULL]);
    await service.update(ctx(), ID, { endsAt: '2026-03-02T14:00:00.000Z' });
    expect(queries[0].sql).toMatch(/for no key update of "appointments"$/);
    expect(writes()[0].sql).toMatch(/^update "appointments" set "ends_at" = \$1 where/);
  });

  it('update: valida el estado resultante', async () => {
    const { service, writes } = build([current()]);
    await expect(service.update(ctx(), ID, { startsAt: END })).rejects.toBeInstanceOf(BadRequestException);
    expect(writes()).toEqual([]);
  });

  it('update: el sillón archivado de la propia cita no impide correrla; uno nuevo sí', async () => {
    const same = build([current(), LOCK, [[false]], [], FULL]);
    await expect(same.service.update(ctx(), ID, { chairId: CHAIR, endsAt: '2026-03-02T14:00:00Z' })).resolves.toBeDefined();
    const other = build([current(), LOCK, [[false]]]);
    await expect(other.service.update(ctx(), ID, { chairId: CHAIR2 })).rejects.toBeInstanceOf(NotFoundException);
  });

  it('update de una cancelada: moverla → 409; editar las notas, sí', async () => {
    const moved = build([current('cancelled', 'patient')]);
    await expect(moved.service.update(ctx(), ID, { chairId: CHAIR2 })).rejects.toBeInstanceOf(ConflictException);
    const notes = build([current('cancelled', 'patient'), LOCK, ACTIVE, [], FULL]);
    await expect(notes.service.update(ctx(), ID, { notes: 'x', startsAt: START })).resolves.toBeDefined();
  });

  it('update vacío → 400; inexistente → 404', async () => {
    await expect(build([]).service.update(ctx(), ID, {})).rejects.toBeInstanceOf(BadRequestException);
    await expect(build([[]]).service.update(ctx(), ID, { notes: null })).rejects.toBeInstanceOf(NotFoundException);
    await expect(build([[]]).service.changeStatus(ctx(), ID, { status: 'waiting' })).rejects.toBeInstanceOf(NotFoundException);
  });

  it('changeStatus: conserva el canal si no viene; al salir de cancelled borra el motivo', async () => {
    const { service, writes } = build([current('cancelled', 'patient'), LOCK, ACTIVE, [], FULL]);
    await service.changeStatus(ctx(), ID, { status: 'scheduled' });
    expect(writes()[0].params.slice(0, 3)).toEqual(['scheduled', null, 'phone']);
  });

  it('changeStatus: sin cambios no escribe; con otro canal, sí', async () => {
    const same = build([current('notified'), FULL]);
    await same.service.changeStatus(ctx(), ID, { status: 'notified' });
    expect(same.writes()).toEqual([]);
    const again = build([current('notified'), LOCK, ACTIVE, [], FULL]);
    await again.service.changeStatus(ctx(), ID, { status: 'notified', channel: 'email' });
    expect(again.writes()).toHaveLength(1);
  });

  it('changeStatus: motivo obligatorio al cancelar y prohibido en los demás → 400', async () => {
    const { service, withClinic } = build([]);
    await expect(service.changeStatus(ctx(), ID, { status: 'cancelled' })).rejects.toBeInstanceOf(BadRequestException);
    await expect(service.changeStatus(ctx(), ID, { status: 'no_show', cancellationReason: 'patient' }))
      .rejects.toBeInstanceOf(BadRequestException);
    expect(withClinic).not.toHaveBeenCalled();
  });

  it('traslape → 409 que distingue profesional y sillón; otro error sigue igual', async () => {
    const failing = (constraint: string) => {
      const err = Object.assign(new Error('Failed query: datos'), { cause: { code: '23P01', constraint } });
      const db = { withClinic: () => Promise.reject(err) } as unknown as DatabaseService;
      return { err, service: new AppointmentsService(db, new BranchAccessService(db)) };
    };
    for (const [constraint, who] of [
      [APPOINTMENTS_PROFESSIONAL_NO_OVERLAP, 'El profesional'], [APPOINTMENTS_CHAIR_NO_OVERLAP, 'El sillón'],
    ]) {
      const { service } = failing(constraint);
      for (const attempt of [
        service.create(ctx(), CREATE), service.update(ctx(), ID, { endsAt: END }),
        service.changeStatus(ctx(), ID, { status: 'scheduled' }),
      ]) {
        const caught = await attempt.catch((e: unknown) => e);
        expect(caught).toBeInstanceOf(ConflictException);
        expect((caught as Error).message).toBe(`${who} ya tiene una cita en ese horario`);
      }
    }
    const other = failing('otra');
    await expect(other.service.create(ctx(), CREATE)).rejects.toBe(other.err);
  });
});

it('roles de las rutas', () => {
  const WRITE = ['admin', 'reception', 'dentist'];
  const expected: Record<string, string[] | undefined> =
    { list: undefined, create: WRITE, update: WRITE, changeStatus: WRITE };
  const methods = Object.getOwnPropertyNames(AppointmentsController.prototype).filter((m) => m !== 'constructor');
  // Una ruta nueva sin rol declarado aquí hace fallar el test
  expect(methods.sort()).toEqual(Object.keys(expected).sort());
  expect(Reflect.getMetadata(IS_PUBLIC, AppointmentsController)).toBeUndefined();
  for (const m of methods) {
    const handler = Object.getOwnPropertyDescriptor(AppointmentsController.prototype, m)?.value as object;
    expect(Reflect.getMetadata(ROLES, handler)).toEqual(expected[m]);
    expect(Reflect.getMetadata(IS_PUBLIC, handler)).toBeUndefined();
  }
});
