// Tests unitarios de aranceles, ítems y precios vigentes. Datos inventados (regla 11).
import {
  BadRequestException, ConflictException, ForbiddenException, NotFoundException,
} from '@nestjs/common';
import type { AuthUser, Role } from '../auth/auth.types';
import { makeFakeDb, type Rows } from '../test-utils/fake-db.util-spec';
import type { PutPriceListItemDto } from './dto/price-list-item.dto';
import { EffectivePricesService } from './effective-prices.service';
import { PriceListItemsService } from './price-list-items.service';
import { DEFAULT_PRICE_LIST_LOCK_NS, PriceListsService } from './price-lists.service';

const CLINIC = 'c11a0000-0000-4000-8000-00000000000a';
const ME = 'a0a00000-0000-4000-8000-000000000001';
const OTHER = 'a0a00000-0000-4000-8000-000000000002';
const BASE = 'a4a40000-0000-4000-8000-000000000001';
const MINE = 'a4a40000-0000-4000-8000-000000000002';
const PROMO = 'a4a40000-0000-4000-8000-000000000003';
const S1 = '5e5e0000-0000-4000-8000-000000000001';
const S2 = '5e5e0000-0000-4000-8000-000000000002';
const S3 = '5e5e0000-0000-4000-8000-000000000003';
const DATE = '2026-12-16T12:00:00.000Z';
const ctx = (role: Role = 'admin'): AuthUser => ({ clinicId: CLINIC, userId: ME, role });

interface ListOver {
  professionalId?: string | null; isDefault?: boolean; validFrom?: string | null;
  validTo?: string | null; vr?: number | null; isActive?: boolean;
}
/** Fila en el orden de priceListColumns */
const list = (id: string, o: ListOver = {}): unknown[] => [
  id, `Arancel ${id.slice(-1)}`, o.professionalId ?? null, o.isDefault ?? false, o.validFrom ?? null,
  o.validTo ?? null, o.vr ?? null, o.isActive ?? true, DATE, DATE,
];

const build = (results: Rows[]) => {
  const fake = makeFakeDb(results);
  return {
    lists: new PriceListsService(fake.db),
    items: new PriceListItemsService(fake.db),
    prices: new EffectivePricesService(fake.db),
    ...fake,
  };
};

describe('Visibilidad de aranceles', () => {
  it.each([
    ['admin', [BASE, CLINIC], ''],
    ['reception', [BASE, CLINIC], ''],
    ['dentist', [BASE, CLINIC, ME], '("price_lists"."professional_id" is null or "price_lists"."professional_id" = $3)'],
    ['assistant', [BASE, CLINIC], 'and "price_lists"."professional_id" is null'],
  ] as [Role, string[], string][])('%s: get', async (role, params, condition) => {
    const { lists, queries } = build([[list(BASE)]]);
    const res = await lists.get(ctx(role), BASE);
    expect(res).not.toHaveProperty('clinicId');
    expect(queries[0].params.slice(0, params.length)).toEqual(params);
    if (condition) expect(queries[0].sql).toContain(condition);
    else expect(queries[0].sql).not.toContain('"professional_id" is null');
  });

  it('lo que no se ve → 404', async () => {
    await expect(build([[]]).lists.get(ctx('assistant'), MINE)).rejects.toBeInstanceOf(NotFoundException);
    await expect(build([[]]).items.list(ctx('dentist'), MINE)).rejects.toBeInstanceOf(NotFoundException);
  });

  it('?professionalId= ajeno (dentist) o cualquiera (assistant) → 404 sin tocar la base', async () => {
    for (const [role, professionalId] of [['dentist', OTHER], ['assistant', OTHER], ['assistant', ME]] as const) {
      const { lists, prices, withClinic } = build([]);
      await expect(lists.list(ctx(role), { archived: false, professionalId })).rejects.toBeInstanceOf(NotFoundException);
      await expect(prices.find(ctx(role), { serviceIds: [S1], professionalId })).rejects.toBeInstanceOf(NotFoundException);
      expect(withClinic).not.toHaveBeenCalled();
    }
  });

  it('dentist: editar uno de la clínica → 403; uno que no ve → 404', async () => {
    const put: PutPriceListItemDto = { pricingMode: 'fixed', priceClp: 1, allowsDiscount: true };
    const actions = [
      (s: ReturnType<typeof build>) => s.lists.update(ctx('dentist'), BASE, { name: 'X' }),
      (s: ReturnType<typeof build>) => s.lists.setActive(ctx('dentist'), BASE, false),
      (s: ReturnType<typeof build>) => s.items.put(ctx('dentist'), BASE, S1, put),
      (s: ReturnType<typeof build>) => s.items.remove(ctx('dentist'), BASE, S1),
    ];
    for (const act of actions) {
      const seen = build([[list(BASE)]]);
      await expect(act(seen)).rejects.toBeInstanceOf(ForbiddenException);
      expect(seen.writes()).toEqual([]);
      await expect(act(build([[]]))).rejects.toBeInstanceOf(NotFoundException);
    }
  });
});

describe('PriceListsService.create', () => {
  it('dentist: ignora el professionalId del body y usa el suyo', async () => {
    const { lists, queries } = build([[list(MINE, { professionalId: ME })]]);
    await lists.create(ctx('dentist'), { name: 'Mío', professionalId: OTHER });
    expect(queries).toHaveLength(1);
    expect(queries[0].params).toEqual([CLINIC, 'Mío', ME]);
  });

  it('admin: el profesional debe ser miembro activo dentist o admin; si no, 404', async () => {
    const { lists, queries, writes } = build([[]]);
    await expect(lists.create(ctx(), { name: 'X', professionalId: OTHER })).rejects.toBeInstanceOf(NotFoundException);
    expect(queries[0].params.slice(0, 5)).toEqual([CLINIC, OTHER, true, 'dentist', 'admin']);
    expect(writes()).toEqual([]);
  });

  it('isDefault: bloquea, quita el anterior del ámbito y recién entonces inserta', async () => {
    const { lists, queries } = build([[], [], [list(PROMO, { isDefault: true })]]);
    await lists.create(ctx(), { name: 'Nuevo', isDefault: true });
    const [lock, clear, insert] = queries;
    expect(lock.sql).toContain('pg_advisory_xact_lock');
    expect(lock.params).toEqual([DEFAULT_PRICE_LIST_LOCK_NS, CLINIC]);
    expect(clear.sql).toMatch(/^update "price_lists" set "is_default" = \$1 .*"professional_id" is null/);
    expect(insert.sql).toMatch(/^insert into "price_lists"/);
  });

  it.each([
    ['por defecto con vigencia', { isDefault: true, validFrom: '2026-01-01' }],
    ['validTo < validFrom', { validFrom: '2026-02-01', validTo: '2026-01-31' }],
  ])('%s en el mismo body → 400 sin tocar la base (POST y PATCH)', async (_label, dto) => {
    const { lists, withClinic } = build([]);
    await expect(lists.create(ctx(), { name: 'X', ...dto })).rejects.toBeInstanceOf(BadRequestException);
    await expect(lists.update(ctx(), PROMO, dto)).rejects.toBeInstanceOf(BadRequestException);
    expect(withClinic).not.toHaveBeenCalled();
  });
});

describe('PriceListsService.update', () => {
  it('bloquea la fila del arancel y escribe solo lo presente', async () => {
    const { lists, queries } = build([[list(PROMO)], [list(PROMO)]]);
    await lists.update(ctx(), PROMO, { validTo: null });
    expect(queries[0].sql).toMatch(/for no key update$/);
    expect(queries[1].sql).toMatch(/^update "price_lists" set "valid_to" = \$1 where/);
  });

  it('isDefault en uno de un profesional: solo reemplaza al de ese profesional', async () => {
    const { lists, queries } = build([[], [list(PROMO, { professionalId: OTHER })], [], [list(PROMO)]]);
    await lists.update(ctx(), PROMO, { isDefault: true });
    expect(queries[0].sql).toContain('pg_advisory_xact_lock'); // antes que la fila
    expect(queries[2].params).toEqual([false, CLINIC, true, OTHER]);
    expect(queries[3].params).toEqual([true, PROMO, CLINIC]);
  });

  it('ya era el por defecto: no lo quita', async () => {
    const { lists, writes } = build([[], [list(BASE, { isDefault: true })], [list(BASE)]]);
    await lists.update(ctx(), BASE, { isDefault: true });
    expect(writes()).toHaveLength(1);
  });

  it.each([
    ['desmarcar el por defecto de la clínica', { isDefault: true }, { isDefault: false }],
    ['vigencia en un por defecto', { isDefault: true }, { validTo: '2026-12-31' }],
  ])('%s → 409', async (_label, current, dto) => {
    const { lists, writes } = build([[list(BASE, current)]]);
    await expect(lists.update(ctx(), BASE, dto)).rejects.toBeInstanceOf(ConflictException);
    expect(writes()).toEqual([]);
  });

  it.each([
    ['con vigencia guardada', { validFrom: '2026-01-01' }],
    ['archivado', { isActive: false }],
  ])('marcar por defecto uno %s → 409', async (_label, current) => {
    const { lists, writes } = build([[], [list(PROMO, current)]]);
    await expect(lists.update(ctx(), PROMO, { isDefault: true })).rejects.toBeInstanceOf(ConflictException);
    expect(writes()).toEqual([]);
  });

  it('marcar por defecto y vaciar la vigencia a la vez es válido', async () => {
    const { lists } = build([[], [list(PROMO, { validFrom: '2026-01-01' })], [], [list(PROMO)]]);
    await expect(lists.update(ctx(), PROMO, { isDefault: true, validFrom: null })).resolves.toBeDefined();
  });

  it('desmarcar el de un profesional es válido', async () => {
    const { lists } = build([[list(MINE, { professionalId: ME, isDefault: true })], [list(MINE)]]);
    await expect(lists.update(ctx('dentist'), MINE, { isDefault: false })).resolves.toBeDefined();
  });

  it('validTo anterior al validFrom guardado → 400', async () => {
    const { lists } = build([[list(PROMO, { validFrom: '2026-06-01' })]]);
    await expect(lists.update(ctx(), PROMO, { validTo: '2026-05-31' })).rejects.toBeInstanceOf(BadRequestException);
  });

  it('quitar el V.R.: 409 si hay ítems por V.R.; si no, se quita', async () => {
    const used = build([[list(PROMO, { vr: 1000 })], [['item']]]);
    await expect(used.lists.update(ctx(), PROMO, { vrValueClp: null })).rejects.toBeInstanceOf(ConflictException);
    expect(used.writes()).toEqual([]);
    const free = build([[list(PROMO, { vr: 1000 })], [], [list(PROMO)]]);
    await expect(free.lists.update(ctx(), PROMO, { vrValueClp: null })).resolves.toBeDefined();
  });

  it('vacío → 400', async () => {
    await expect(build([]).lists.update(ctx(), PROMO, {})).rejects.toBeInstanceOf(BadRequestException);
  });
});

describe('PriceListsService.setActive', () => {
  it('el por defecto de la clínica no se archiva (409)', async () => {
    const { lists, writes } = build([[list(BASE, { isDefault: true })]]);
    await expect(lists.setActive(ctx(), BASE, false)).rejects.toBeInstanceOf(ConflictException);
    expect(writes()).toEqual([]);
  });

  it('el por defecto de un profesional se archiva y deja de serlo', async () => {
    const { lists, writes } = build([
      [list(MINE, { professionalId: ME, isDefault: true })], [list(MINE, { isActive: false })],
    ]);
    await lists.setActive(ctx('dentist'), MINE, false);
    expect(writes()[0].sql).toContain('set "is_default" = $1, "is_active" = $2');
    expect(writes()[0].params).toEqual([false, false, MINE, CLINIC]);
  });

  it.each([true, false])('idempotente con isActive=%s: no escribe', async (isActive) => {
    const { lists, writes } = build([[list(PROMO, { isActive })]]);
    await expect(lists.setActive(ctx(), PROMO, isActive)).resolves.toMatchObject({ id: PROMO, isActive });
    expect(writes()).toEqual([]);
  });
});

describe('PriceListItemsService', () => {
  /** Fila en el orden de selectItems */
  const item = (mode: 'fixed' | 'vr', price: number | null, units: string | null): unknown[] =>
    [S1, 'Limpieza', null, 'clinical', true, 'cat', 'Prevención', mode, price, units, true];
  const vr = (vrUnits = 1.5): PutPriceListItemDto => ({ pricingMode: 'vr', vrUnits, allowsDiscount: true });

  it('list: calcula el precio final e informa el arancel de origen', async () => {
    const { items } = build([[list(PROMO, { vr: 1001 })], [item('vr', null, '1.50'), item('fixed', 9000, null)]]);
    const [a, b] = await items.list(ctx(), PROMO);
    expect(a).toMatchObject({
      vrUnits: 1.5, effectivePriceClp: 1502, nullPriceReason: null, sourcePriceListId: PROMO,
      sourcePriceListName: 'Arancel 3', service: { id: S1, category: { id: 'cat', name: 'Prevención' } },
    });
    expect(b).toMatchObject({ priceClp: 9000, effectivePriceClp: 9000 });
  });

  it('list: vr sin V.R. → precio null con motivo', async () => {
    const { items } = build([[list(PROMO)], [item('vr', null, '1.50')]]);
    await expect(items.list(ctx(), PROMO)).resolves.toMatchObject([
      { effectivePriceClp: null, nullPriceReason: 'missing_vr_value' },
    ]);
  });

  it('put: bloquea el arancel, hace upsert y devuelve el ítem', async () => {
    const { items, queries } = build([
      [list(PROMO, { vr: 1000 })], [['clinical', true]], [], [item('vr', null, '1.50')],
    ]);
    await expect(items.put(ctx(), PROMO, S1, vr())).resolves.toMatchObject({ effectivePriceClp: 1500 });
    expect(queries[0].sql).toMatch(/for no key update$/);
    expect(queries[2].sql).toContain('on conflict ("price_list_id","service_id") do update set');
    // Solo columnas con GRANT UPDATE
    expect(queries[2].sql.split('do update set')[1]).not.toMatch(/clinic_id|created_at|updated_at/);
  });

  it.each([
    ['fixed sin priceClp', { pricingMode: 'fixed' }],
    ['fixed con vrUnits', { pricingMode: 'fixed', priceClp: 1, vrUnits: 1 }],
    ['vr sin vrUnits', { pricingMode: 'vr' }],
    ['vr con priceClp', { pricingMode: 'vr', vrUnits: 1, priceClp: 1 }],
  ] as [string, Omit<PutPriceListItemDto, 'allowsDiscount'>][])('put: %s → 400', async (_label, dto) => {
    const { items, withClinic } = build([]);
    await expect(items.put(ctx(), PROMO, S1, { ...dto, allowsDiscount: true }))
      .rejects.toBeInstanceOf(BadRequestException);
    expect(withClinic).not.toHaveBeenCalled();
  });

  it.each([
    ['prestación inexistente → 404', 1000, [], NotFoundException],
    ['prestación archivada → 409', 1000, [['clinical', false]], ConflictException],
    ['laboratorio en vr → 409', 1000, [['laboratory', true]], ConflictException],
    ['vr sin V.R. en el arancel → 409', null, [['clinical', true]], ConflictException],
  ] as [string, number | null, Rows, typeof NotFoundException][])('put: %s', async (_l, value, service, error) => {
    const { items, writes } = build([[list(PROMO, { vr: value })], service]);
    await expect(items.put(ctx(), PROMO, S1, vr())).rejects.toBeInstanceOf(error);
    expect(writes()).toEqual([]);
  });

  it('put: laboratorio con precio fijo es válido', async () => {
    const { items } = build([[list(PROMO)], [['laboratory', true]], [], [item('fixed', 5, null)]]);
    await expect(items.put(ctx(), PROMO, S1, { pricingMode: 'fixed', priceClp: 5, allowsDiscount: true }))
      .resolves.toMatchObject({ effectivePriceClp: 5 });
  });

  it('remove: 404 si la prestación no estaba en el arancel', async () => {
    await expect(build([[list(PROMO)], [['x']]]).items.remove(ctx(), PROMO, S1)).resolves.toBeUndefined();
    await expect(build([[list(PROMO)], []]).items.remove(ctx(), PROMO, S1)).rejects.toBeInstanceOf(NotFoundException);
  });
});

describe('EffectivePricesService', () => {
  /** Fila en el orden de la consulta de ítems */
  const priced = (listId: string, serviceId: string, price: number): unknown[] =>
    [listId, serviceId, 'fixed', price, null, true];
  const base = list(BASE, { isDefault: true });
  const mine = list(MINE, { professionalId: ME, isDefault: true });

  afterEach(() => jest.useRealTimers());

  it('cascada por prestación: indicado → profesional → clínica → sin precio', async () => {
    const S4 = '5e5e0000-0000-4000-8000-000000000004';
    const { prices } = build([
      [[S1], [S2], [S3], [S4]], [list(PROMO)], [base, mine],
      [
        priced(BASE, S1, 1), priced(MINE, S1, 2), priced(PROMO, S1, 3),
        priced(BASE, S2, 1), priced(MINE, S2, 2),
        priced(BASE, S3, 1),
      ],
    ]);
    const res = await prices.find(ctx('dentist'), { serviceIds: [S1, S2, S3, S4], priceListId: PROMO });
    expect(res.map((r) => [r.serviceId, r.effectivePriceClp, r.sourcePriceListId, r.nullPriceReason])).toEqual([
      [S1, 3, PROMO, null], [S2, 2, MINE, null], [S3, 1, BASE, null], [S4, null, null, 'not_priced'],
    ]);
  });

  it('dentist sin professionalId consulta por sí mismo; admin sin él, solo la clínica', async () => {
    const dentist = build([[[S1]], [mine, base], []]);
    await dentist.prices.find(ctx('dentist'), { serviceIds: [S1] });
    expect(dentist.queries[1].params).toEqual([CLINIC, ME, true, true, ME]);
    const admin = build([[[S1]], [base], []]);
    await admin.prices.find(ctx(), { serviceIds: [S1] });
    expect(admin.queries[1].params).toEqual([CLINIC, true, true]);
  });

  // 2026-12-23 01:30 UTC = 2026-12-22 22:30 en Santiago
  it.each([
    ['termina hoy en la clínica', 'America/Santiago', { validTo: '2026-12-22' }, PROMO],
    ['ya terminó en la zona de la clínica', 'UTC', { validTo: '2026-12-22' }, BASE],
    ['empieza hoy', 'UTC', { validFrom: '2026-12-23' }, PROMO],
    ['aún no empieza en la clínica', 'America/Santiago', { validFrom: '2026-12-23' }, BASE],
  ])('indicado que %s (%s)', async (_label, timezone, validity, expected) => {
    jest.useFakeTimers({ now: new Date('2026-12-23T01:30:00Z') });
    const { prices } = build([
      [[S1]], [list(PROMO, validity)], [[timezone]], [base], [priced(PROMO, S1, 3), priced(BASE, S1, 1)],
    ]);
    const [res] = await prices.find(ctx(), { serviceIds: [S1], priceListId: PROMO });
    expect(res.sourcePriceListId).toBe(expected);
  });

  it('indicado archivado: sigue la cascada sin considerarlo', async () => {
    const { prices, queries } = build([[[S1]], [list(PROMO, { isActive: false })], [base], [priced(BASE, S1, 1)]]);
    await expect(prices.find(ctx(), { serviceIds: [S1], priceListId: PROMO }))
      .resolves.toMatchObject([{ sourcePriceListId: BASE }]);
    expect(queries[3].params).toEqual([CLINIC, BASE, S1]);
  });

  it('indicado inexistente, o de otro profesional que el consultado → 404', async () => {
    await expect(build([[[S1]], []]).prices.find(ctx(), { serviceIds: [S1], priceListId: PROMO }))
      .rejects.toBeInstanceOf(NotFoundException);
    const other = list(PROMO, { professionalId: OTHER });
    await expect(build([[['x']], [[S1]], [other]]).prices.find(
      ctx(), { serviceIds: [S1], priceListId: PROMO, professionalId: ME },
    )).rejects.toBeInstanceOf(NotFoundException);
  });

  it('una prestación inexistente o de otra clínica → 404', async () => {
    await expect(build([[[S1]]]).prices.find(ctx(), { serviceIds: [S1, S2] }))
      .rejects.toBeInstanceOf(NotFoundException);
  });

  it('professionalId que no es un profesional activo de la clínica → 404', async () => {
    await expect(build([[]]).prices.find(ctx('reception'), { serviceIds: [S1], professionalId: OTHER }))
      .rejects.toBeInstanceOf(NotFoundException);
  });

  it('ítem vr en un arancel sin V.R. → 409', async () => {
    const { prices } = build([[[S1]], [base], [[BASE, S1, 'vr', null, '2.00', true]]]);
    await expect(prices.find(ctx(), { serviceIds: [S1] })).rejects.toBeInstanceOf(ConflictException);
  });
});
