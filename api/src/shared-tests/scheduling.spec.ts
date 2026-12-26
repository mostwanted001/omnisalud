// Tests de shared/src/scheduling.ts: hora local a instantes y disponibilidad.
import {
  addDays, computeAvailability, countDays, expandWeeklyHours, isInstant, isLocalTime, isSchedulingDate,
  localDaysToInterval, mergeIntervals, subtractIntervals, weekdayOf, zonedTimeToInstant,
  type BlockedTime, type ScheduleWindow, type WeeklyHours,
} from '../../../shared/src/scheduling';

const TZ = 'America/Santiago';
const iso = (date: string, time: string, tz = TZ) => zonedTimeToInstant(date, time, tz).toISOString();
const ms = (instant: string) => Date.parse(instant);
/** Tramos como [inicio, fin] en ISO sin segundos, para leerlos mejor */
const show = (windows: ScheduleWindow[]) =>
  windows.map((w) => [w.start, w.end].map((t) => `${new Date(t).toISOString().slice(0, 16)}Z`));

describe('validaciones', () => {
  it.each(['00:00', '09:05', '23:59'])('isLocalTime acepta %s', (t) => expect(isLocalTime(t)).toBe(true));
  it.each(['24:00', '9:00', '09:60', '09:00:00', '', ' 09:00', '09:00\n', null, 900])(
    'isLocalTime rechaza %p', (t) => expect(isLocalTime(t)).toBe(false));

  it.each(['2000-01-01', '2028-02-29', '2100-12-31'])('isSchedulingDate acepta %s', (d) =>
    expect(isSchedulingDate(d)).toBe(true));
  it.each(['1999-12-31', '2101-01-01', '9999-12-31', '2026-02-29', '2026-2-1', null])(
    'isSchedulingDate rechaza %p', (d) => expect(isSchedulingDate(d)).toBe(false));

  it.each(['2026-03-02T09:00Z', '2026-03-02T09:00:00-03:00', '2026-03-02T09:00:00.123Z'])(
    'isInstant acepta %s', (v) => expect(isInstant(v)).toBe(true));
  it.each([
    '2026-03-02T09:00', '2026-03-02', '2026-02-30T09:00Z', '2026-03-02T24:00Z', '9999-12-31T09:00Z',
    '2026-03-02 09:00Z', '2026-03-02T09:00-99:00', null, 0,
  ])('isInstant rechaza %p', (v) => expect(isInstant(v)).toBe(false));
});

describe('fechas', () => {
  it('weekdayOf: 1 = lunes … 7 = domingo', () => {
    const week = Array.from({ length: 7 }, (_, i) => addDays('2026-03-02', i));
    expect(week.map(weekdayOf)).toEqual([1, 2, 3, 4, 5, 6, 7]);
  });

  it('addDays y countDays cruzan meses y años bisiestos', () => {
    expect(addDays('2028-02-28', 1)).toBe('2028-02-29');
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(countDays('2026-03-02', '2026-03-02')).toBe(1);
    expect(countDays('2026-03-30', '2026-04-10')).toBe(12);
  });
});

describe('zonedTimeToInstant', () => {
  it.each([
    ['verano (UTC-3)', '2026-01-15', '09:00', '2026-01-15T12:00:00.000Z'],
    ['invierno (UTC-4)', '2026-07-15', '09:00', '2026-07-15T13:00:00.000Z'],
    // Abril: sábado 4 a las 24:00 el reloj vuelve a las 23:00
    ['abril, sábado antes del cambio', '2026-04-04', '09:00', '2026-04-04T12:00:00.000Z'],
    ['abril, 22:59 del sábado', '2026-04-04', '22:59', '2026-04-05T01:59:00.000Z'],
    ['abril, 23:30 ocurre dos veces: la primera', '2026-04-04', '23:30', '2026-04-05T02:30:00.000Z'],
    ['abril, 00:00 del domingo', '2026-04-05', '00:00', '2026-04-05T04:00:00.000Z'],
    ['abril, domingo tras el cambio', '2026-04-05', '09:00', '2026-04-05T13:00:00.000Z'],
    // Septiembre: domingo 6 a las 00:00 el reloj salta a la 01:00
    ['septiembre, 23:59 del sábado', '2026-09-05', '23:59', '2026-09-06T03:59:00.000Z'],
    ['septiembre, 00:30 no existe: pasa a 01:30', '2026-09-06', '00:30', '2026-09-06T04:30:00.000Z'],
    ['septiembre, 01:00 del domingo', '2026-09-06', '01:00', '2026-09-06T04:00:00.000Z'],
    ['septiembre, domingo tras el cambio', '2026-09-06', '09:00', '2026-09-06T12:00:00.000Z'],
  ])('Santiago, %s', (_label, date, time, expected) => {
    expect(iso(date, time)).toBe(expected);
  });

  it('usa la zona de la clínica: Punta Arenas no cambia de hora y Rapa Nui va dos horas atrás', () => {
    expect(iso('2026-07-15', '09:00', 'America/Punta_Arenas')).toBe('2026-07-15T12:00:00.000Z');
    expect(iso('2026-07-15', '09:00', 'Pacific/Easter')).toBe('2026-07-15T15:00:00.000Z');
    expect(iso('2026-07-15', '09:00', 'UTC')).toBe('2026-07-15T09:00:00.000Z');
  });

  it('localDaysToInterval: el día dura 25 h en abril y 23 h en septiembre', () => {
    const hours = (d: string) => {
      const { start, end } = localDaysToInterval(d, d, TZ);
      return (end - start) / 3_600_000;
    };
    expect([hours('2026-04-04'), hours('2026-09-06'), hours('2026-03-02')]).toEqual([25, 23, 24]);
  });
});

const morning: WeeklyHours = { weekday: 1, startTime: '09:00', endTime: '13:00', slotMinutes: 15 };
const afternoon: WeeklyHours = { weekday: 1, startTime: '14:00', endTime: '18:00', slotMinutes: 30 };

describe('expandWeeklyHours', () => {
  it('varios tramos por día, en orden, solo en su día de la semana', () => {
    const out = expandWeeklyHours([afternoon, morning], '2026-03-02', '2026-03-08', TZ);
    expect(show(out)).toEqual([
      ['2026-03-02T12:00Z', '2026-03-02T16:00Z'],
      ['2026-03-02T17:00Z', '2026-03-02T21:00Z'],
    ]);
    expect(out.map((w) => w.slotMinutes)).toEqual([15, 30]);
  });

  it('la hora local se mantiene al cruzar los cambios de abril y septiembre', () => {
    expect(show(expandWeeklyHours([morning], '2026-03-30', '2026-04-06', TZ))).toEqual([
      ['2026-03-30T12:00Z', '2026-03-30T16:00Z'],
      ['2026-04-06T13:00Z', '2026-04-06T17:00Z'],
    ]);
    expect(show(expandWeeklyHours([morning], '2026-08-31', '2026-09-07', TZ))).toEqual([
      ['2026-08-31T13:00Z', '2026-08-31T17:00Z'],
      ['2026-09-07T12:00Z', '2026-09-07T16:00Z'],
    ]);
  });

  it('un tramo dentro de la hora que no existe queda fuera', () => {
    const ghost = { weekday: 7, startTime: '00:30', endTime: '01:00', slotMinutes: 15 };
    expect(expandWeeklyHours([ghost], '2026-09-06', '2026-09-06', TZ)).toEqual([]);
    expect(expandWeeklyHours([ghost], '2026-09-13', '2026-09-13', TZ)).toHaveLength(1);
  });
});

describe('intervalos', () => {
  it('mergeIntervals une los que se cruzan, se tocan o se contienen, sin cambiar la entrada', () => {
    const input = [{ start: 5, end: 8 }, { start: 0, end: 3 }, { start: 3, end: 4 }, { start: 6, end: 7 }];
    const copy = structuredClone(input);
    expect(mergeIntervals(input)).toEqual([{ start: 0, end: 4 }, { start: 5, end: 8 }]);
    expect(input).toEqual(copy);
  });

  it.each([
    ['nada', [], [[10, 20]]],
    ['al medio: parte en dos', [[12, 15]], [[10, 12], [15, 20]]],
    ['al inicio', [[5, 12]], [[12, 20]]],
    ['al final', [[18, 30]], [[10, 18]]],
    ['todo', [[0, 30]], []],
    ['exacto', [[10, 20]], []],
    ['contiguos por fuera', [[0, 10], [20, 30]], [[10, 20]]],
    ['varios que se cruzan', [[11, 14], [13, 16], [18, 19]], [[10, 11], [16, 18], [19, 20]]],
  ] as [string, [number, number][], [number, number][]][])('subtractIntervals: %s', (_l, busy, expected) => {
    const out = subtractIntervals(
      [{ start: 10, end: 20, slotMinutes: 15 }], busy.map(([start, end]) => ({ start, end })),
    );
    expect(out).toEqual(expected.map(([start, end]) => ({ start, end, slotMinutes: 15 })));
  });
});

describe('computeAvailability', () => {
  const ME = 'me';
  const block = (from: string, to: string, over: Partial<BlockedTime> = {}): BlockedTime =>
    ({ start: ms(from), end: ms(to), professionalId: null, chairId: null, ...over });
  const available = (blocks: BlockedTime[], activeChairIds = ['c1'], hours = [morning]) =>
    show(computeAvailability({
      professionalId: ME, hours, blocks, activeChairIds, from: '2026-03-02', to: '2026-03-02', timeZone: TZ,
    }));
  const FULL = [['2026-03-02T12:00Z', '2026-03-02T16:00Z']];
  const [T13, T14, T15] = ['2026-03-02T13:00Z', '2026-03-02T14:00Z', '2026-03-02T15:00Z'];
  const SPLIT = [['2026-03-02T12:00Z', T13], [T14, '2026-03-02T16:00Z']];

  it('sin bloqueos: el horario completo; sin horario: nada', () => {
    expect(available([])).toEqual(FULL);
    expect(available([], ['c1'], [])).toEqual([]);
  });

  it('bloqueo de la sucursal y del propio profesional restan; el de otro, no', () => {
    expect(available([block(T13, T14)])).toEqual(SPLIT);
    expect(available([block(T13, T14, { professionalId: ME })])).toEqual(SPLIT);
    expect(available([block(T13, T14, { professionalId: 'otro' })])).toEqual(FULL);
  });

  it('un feriado que cruza la medianoche cubre todo el día', () => {
    expect(available([block('2026-03-01T20:00Z', '2026-03-03T03:00Z')])).toEqual([]);
  });

  it('sillón: con uno solo resta; con dos, solo cuando ambos están bloqueados', () => {
    const c1 = block(T13, T15, { chairId: 'c1' });
    const c2 = block(T14, '2026-03-02T18:00Z', { chairId: 'c2' });
    expect(available([block(T13, T14, { chairId: 'c1' })])).toEqual(SPLIT);
    expect(available([c1], ['c1', 'c2'])).toEqual(FULL);
    expect(available([c1, c2], ['c1', 'c2'])).toEqual([['2026-03-02T12:00Z', T14], [T15, '2026-03-02T16:00Z']]);
    expect(available([c1, c2], ['c1', 'c2', 'c3'])).toEqual(FULL);
  });

  it('el bloqueo de un sillón archivado no cuenta; sin sillones activos no hay franjas', () => {
    expect(available([block(T13, T14, { chairId: 'viejo' })])).toEqual(FULL);
    expect(available([], [])).toEqual([]);
  });
});
