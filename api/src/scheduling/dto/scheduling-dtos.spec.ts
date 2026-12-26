// Validación de DTOs con el MISMO ValidationPipe global de la app. Datos inventados.
import { BadRequestException, type ArgumentMetadata, type Type } from '@nestjs/common';
import { CHAIR_MAX_SORT_ORDER, SCHEDULING_LIMITS as L } from '../../../../shared/src/scheduling';
import { createValidationPipe } from '../../app.setup';
import { AvailabilityQueryDto } from './availability-query.dto';
import { CreateChairDto, UpdateChairDto } from './chair.dto';
import { CreateScheduleBlockDto, ListScheduleBlocksQueryDto } from './schedule-block.dto';
import { CreateScheduleDto, ListSchedulesQueryDto, UpdateScheduleDto } from './schedule.dto';

const pipe = createValidationPipe();
const parse = <T>(metatype: Type<T>, v: object, type: ArgumentMetadata['type'] = 'body') =>
  pipe.transform(v, { type, metatype }) as Promise<T>;
const rejects = (metatype: Type<object>, v: object, type: ArgumentMetadata['type'] = 'body') =>
  expect(parse(metatype, v, type)).rejects.toBeInstanceOf(BadRequestException);

const ID = '5e5e0000-0000-4000-8000-00000000000a';
const SCHEDULE = { branchId: ID, professionalId: ID, weekday: 1, startTime: '09:00', endTime: '13:00' };
const BLOCK = { branchId: ID, startsAt: '2026-09-18T00:00-03:00', endsAt: '2026-09-19T00:00-03:00', reason: 'Feriado' };
const RANGE = { branchId: ID, from: '2026-03-02', to: '2026-03-08' };

const without = (o: object, key: string) => Object.fromEntries(Object.entries(o).filter(([k]) => k !== key));

it.each([
  ['sillón (POST)', CreateChairDto, {}, 'name', L.chairName],
  ['sillón (PATCH)', UpdateChairDto, {}, 'name', L.chairName],
  ['bloqueo', CreateScheduleBlockDto, BLOCK, 'reason', L.blockReason],
] as [string, Type<object>, object, string, number][])(
  '%s: texto con límite en code points, trim, sin vacío, null ni caracteres de control',
  async (_label, dto, base, key, max) => {
    const exact = '😀'.repeat(max);
    await expect(parse(dto, { ...base, [key]: ` ${exact} ` })).resolves.toMatchObject({ [key]: exact });
    for (const bad of [`${exact}a`, '', '  ', null, 5, 'a\nb', 'a\u0000b']) {
      await rejects(dto, { ...base, [key]: bad });
    }
  },
);

it.each([
  ['sortOrder', CreateChairDto, { name: 'X' }, 0, CHAIR_MAX_SORT_ORDER],
  ['sortOrder', UpdateChairDto, {}, 0, CHAIR_MAX_SORT_ORDER],
  ['weekday', CreateScheduleDto, SCHEDULE, 1, 7],
  ['weekday', UpdateScheduleDto, {}, 1, 7],
  ['slotMinutes', CreateScheduleDto, SCHEDULE, 5, 120],
  ['slotMinutes', UpdateScheduleDto, {}, 5, 120],
] as [string, Type<object>, object, number, number][])(
  '%s en %p: entero, en rango, sin coerción ni null', async (key, dto, base, min, max) => {
    for (const ok of [min, max]) {
      await expect(parse(dto, { ...base, [key]: ok })).resolves.toMatchObject({ [key]: ok });
    }
    for (const bad of [min - 1, max + 1, min + 0.5, String(min), null, true]) {
      await rejects(dto, { ...base, [key]: bad });
    }
  },
);

it.each([[CreateScheduleDto, SCHEDULE], [UpdateScheduleDto, {}]] as [Type<object>, object][])(
  '%p: horas HH:mm', async (dto, base) => {
    for (const key of ['startTime', 'endTime']) {
      await expect(parse(dto, { ...base, [key]: '23:59' })).resolves.toMatchObject({ [key]: '23:59' });
      for (const bad of ['24:00', '9:00', '09:00:00', '', null, 900]) await rejects(dto, { ...base, [key]: bad });
    }
  },
);

it('bloqueo: instantes con zona obligatoria', async () => {
  await expect(parse(CreateScheduleBlockDto, BLOCK)).resolves.toMatchObject(BLOCK);
  for (const key of ['startsAt', 'endsAt']) {
    for (const bad of ['2026-09-18T00:00', '2026-09-18', '2026-02-30T00:00Z', '9999-01-01T00:00Z', null, 0]) {
      await rejects(CreateScheduleBlockDto, { ...BLOCK, [key]: bad });
    }
  }
});

it.each([
  [CreateScheduleDto, SCHEDULE, 'body'],
  [CreateScheduleBlockDto, BLOCK, 'body'],
  [ListScheduleBlocksQueryDto, RANGE, 'query'],
  [AvailabilityQueryDto, { ...RANGE, professionalId: ID }, 'query'],
  [ListSchedulesQueryDto, { branchId: ID }, 'query'],
] as [Type<object>, object, 'body' | 'query'][])(
  '%p: todo campo obligatorio falta → 400; clinicId o createdBy → 400', async (dto, base, type) => {
    await expect(parse(dto, base, type)).resolves.toMatchObject(base);
    for (const key of Object.keys(base)) await rejects(dto, without(base, key), type);
    await rejects(dto, { ...base, clinicId: ID }, type);
    await rejects(dto, { ...base, createdBy: ID }, type);
    await rejects(dto, { ...base, branchId: 'x' }, type);
  },
);

it('horario: branchId y professionalId son inmutables', async () => {
  await rejects(UpdateScheduleDto, { branchId: ID });
  await rejects(UpdateScheduleDto, { professionalId: ID });
});

it('los UUID se normalizan a minúsculas', async () => {
  await expect(parse(CreateScheduleDto, { ...SCHEDULE, professionalId: ID.toUpperCase() }))
    .resolves.toMatchObject({ professionalId: ID });
});

it('rangos: fechas reales dentro de los límites', async () => {
  for (const bad of ['2026-02-29', '1999-12-31', '9999-12-31', '02-03-2026', '']) {
    await rejects(AvailabilityQueryDto, { ...RANGE, professionalId: ID, from: bad }, 'query');
    await rejects(ListScheduleBlocksQueryDto, { ...RANGE, to: bad }, 'query');
  }
});
