// Validación de DTOs con el MISMO ValidationPipe global de la app. Datos inventados.
import { BadRequestException, type ArgumentMetadata, type Type } from '@nestjs/common';
import {
  EFFECTIVE_PRICES_MAX_SERVICES, PRICE_CLP_MAX, SERVICE_CATEGORY_MAX_SORT_ORDER, SERVICE_LIMITS as L,
  SERVICE_LIST_MAX_LIMIT, SERVICE_MAX_DURATION_MIN, SERVICE_SEARCH_MAX_LENGTH, VR_UNITS_MAX, VR_VALUE_CLP_MAX,
} from '../../../../shared/src/services';
import { createValidationPipe } from '../../app.setup';
import { EffectivePricesQueryDto } from './effective-prices-query.dto';
import { PutPriceListItemDto } from './price-list-item.dto';
import { CreatePriceListDto, ListPriceListsQueryDto, UpdatePriceListDto } from './price-list.dto';
import { CreateServiceCategoryDto, UpdateServiceCategoryDto } from './service-category.dto';
import { CreateServiceDto, ListServicesQueryDto, UpdateServiceDto } from './service.dto';

const pipe = createValidationPipe();
const parse = <T>(metatype: Type<T>, v: object, type: ArgumentMetadata['type'] = 'body') =>
  pipe.transform(v, { type, metatype }) as Promise<T>;
const rejects = (metatype: Type<object>, v: object, type: ArgumentMetadata['type'] = 'body') =>
  expect(parse(metatype, v, type)).rejects.toBeInstanceOf(BadRequestException);

const uuid = (n: number) => `5e5e0000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const SERVICE = { categoryId: uuid(1), name: 'Limpieza', kind: 'clinical' };

describe('Textos', () => {
  it.each([
    ['categoría (POST)', CreateServiceCategoryDto, {}, 'name', L.categoryName],
    ['categoría (PATCH)', UpdateServiceCategoryDto, {}, 'name', L.categoryName],
    ['prestación (POST)', CreateServiceDto, SERVICE, 'name', L.name],
    ['prestación (PATCH)', UpdateServiceDto, {}, 'name', L.name],
    ['código (POST)', CreateServiceDto, SERVICE, 'code', L.code],
    ['código (PATCH)', UpdateServiceDto, {}, 'code', L.code],
    ['arancel (POST)', CreatePriceListDto, {}, 'name', L.priceListName],
    ['arancel (PATCH)', UpdatePriceListDto, {}, 'name', L.priceListName],
  ] as [string, Type<object>, object, string, number][])(
    '%s: límite en code points, trim y sin caracteres de control', async (_label, dto, base, key, max) => {
      const exact = '😀'.repeat(max);
      await expect(parse(dto, { ...base, [key]: ` ${exact} ` })).resolves.toMatchObject({ [key]: exact });
      await rejects(dto, { ...base, [key]: `${exact}a` });
      await rejects(dto, { ...base, [key]: 5 });
      for (const c of ['\u0000', '\n', '\t', '\u007F']) await rejects(dto, { ...base, [key]: `a${c}b` });
    },
  );

  it.each([CreateServiceCategoryDto, UpdateServiceCategoryDto, CreatePriceListDto, UpdatePriceListDto])(
    '%p: name no acepta null ni vacío', async (dto) => {
      await rejects(dto, { name: null });
      await rejects(dto, { name: '  ' });
    },
  );
});

describe('Números del body: enteros, en rango y sin coerción', () => {
  it.each([
    ['sortOrder', CreateServiceCategoryDto, { name: 'X' }, 0, SERVICE_CATEGORY_MAX_SORT_ORDER],
    ['sortOrder', UpdateServiceCategoryDto, {}, 0, SERVICE_CATEGORY_MAX_SORT_ORDER],
    ['durationMin', CreateServiceDto, SERVICE, 1, SERVICE_MAX_DURATION_MIN],
    ['durationMin', UpdateServiceDto, {}, 1, SERVICE_MAX_DURATION_MIN],
    ['vrValueClp', CreatePriceListDto, { name: 'X' }, 1, VR_VALUE_CLP_MAX],
    ['vrValueClp', UpdatePriceListDto, {}, 1, VR_VALUE_CLP_MAX],
    ['priceClp', PutPriceListItemDto, { pricingMode: 'fixed' }, 0, PRICE_CLP_MAX],
  ] as [string, Type<object>, object, number, number][])('%s en %p', async (key, dto, base, min, max) => {
    for (const ok of [min, max]) {
      await expect(parse(dto, { ...base, [key]: ok })).resolves.toMatchObject({ [key]: ok });
    }
    for (const bad of [min - 1, max + 1, min + 0.5, String(min + 1), true, NaN]) {
      await rejects(dto, { ...base, [key]: bad });
    }
  });
});

describe('Servicios', () => {
  it('kind: obligatorio y válido al crear; en PATCH es 400', async () => {
    await expect(parse(CreateServiceDto, SERVICE)).resolves.toMatchObject(SERVICE);
    await rejects(CreateServiceDto, { ...SERVICE, kind: undefined });
    await rejects(CreateServiceDto, { ...SERVICE, kind: 'otro' });
    await rejects(UpdateServiceDto, { name: 'Limpieza', kind: 'laboratory' });
  });

  it('categoryId: UUID; en PATCH puede omitirse pero no ser null', async () => {
    await rejects(CreateServiceDto, { ...SERVICE, categoryId: 'x' });
    await expect(parse(UpdateServiceDto, { code: null })).resolves.toMatchObject({ code: null });
    await rejects(UpdateServiceDto, { categoryId: null });
  });

  it.each(['clinicId', 'createdBy', 'isActive', 'id'])('400 si el body trae %s', async (key) => {
    await rejects(CreateServiceDto, { ...SERVICE, [key]: uuid(9) });
    await rejects(UpdateServiceDto, { name: 'X', [key]: uuid(9) });
  });

  it('ListServicesQueryDto: valores por defecto, conversión y límites', async () => {
    await expect(parse(ListServicesQueryDto, {}, 'query'))
      .resolves.toMatchObject({ page: 1, limit: 20, archived: false });
    await expect(parse(ListServicesQueryDto, { q: ' a ', page: '2', limit: '50', archived: 'true' }, 'query'))
      .resolves.toMatchObject({ q: 'a', page: 2, limit: 50, archived: true });
    for (const bad of [
      { q: 'a'.repeat(SERVICE_SEARCH_MAX_LENGTH + 1) }, { q: 'a\u0000' }, { page: '0' },
      { limit: String(SERVICE_LIST_MAX_LIMIT + 1) }, { archived: '1' }, { categoryId: 'x' }, { clinicId: uuid(1) },
    ]) await rejects(ListServicesQueryDto, bad, 'query');
  });
});

describe('Aranceles', () => {
  it('fechas: reales, "" y null vacían', async () => {
    await expect(parse(UpdatePriceListDto, { validFrom: '2028-02-29', validTo: '' }))
      .resolves.toMatchObject({ validFrom: '2028-02-29', validTo: null });
    for (const bad of ['2026-02-29', '2026-1-1', '2026-01-01T00:00:00Z', 20260101]) {
      await rejects(UpdatePriceListDto, { validFrom: bad });
    }
  });

  it('isDefault: solo booleano', async () => {
    for (const bad of [null, 'true', 1]) await rejects(UpdatePriceListDto, { isDefault: bad });
  });

  it('professionalId: UUID en minúsculas o null al crear; en PATCH es 400', async () => {
    const id = 'ABCDEF00-0000-4000-8000-000000000001';
    await expect(parse(CreatePriceListDto, { name: 'X', professionalId: id }))
      .resolves.toMatchObject({ professionalId: id.toLowerCase() });
    await expect(parse(CreatePriceListDto, { name: 'X', professionalId: null }))
      .resolves.toMatchObject({ professionalId: null });
    await rejects(CreatePriceListDto, { name: 'X', professionalId: 'x' });
    await rejects(UpdatePriceListDto, { professionalId: uuid(1) });
    await rejects(ListPriceListsQueryDto, { professionalId: '' }, 'query');
  });
});

describe('PutPriceListItemDto', () => {
  it('allowsDiscount es true si se omite; no acepta null ni texto', async () => {
    await expect(parse(PutPriceListItemDto, { pricingMode: 'fixed', priceClp: 1 }))
      .resolves.toMatchObject({ allowsDiscount: true });
    await expect(parse(PutPriceListItemDto, { pricingMode: 'fixed', priceClp: 1, allowsDiscount: false }))
      .resolves.toMatchObject({ allowsDiscount: false });
    await rejects(PutPriceListItemDto, { pricingMode: 'fixed', priceClp: 1, allowsDiscount: null });
    await rejects(PutPriceListItemDto, { pricingMode: 'fixed', priceClp: 1, allowsDiscount: 'false' });
  });

  it.each([0, 0.07, 1.15, 8.35, VR_UNITS_MAX])('vrUnits %d es válido', async (vrUnits) => {
    await expect(parse(PutPriceListItemDto, { pricingMode: 'vr', vrUnits })).resolves.toMatchObject({ vrUnits });
  });

  it.each([-0.01, 1.155, 1e-7, VR_UNITS_MAX + 0.01, '1.5', NaN])('vrUnits %p → 400', async (vrUnits) => {
    await rejects(PutPriceListItemDto, { pricingMode: 'vr', vrUnits });
  });

  it('pricingMode inválido u omitido → 400', async () => {
    await rejects(PutPriceListItemDto, { pricingMode: 'uf', priceClp: 1 });
    await rejects(PutPriceListItemDto, { priceClp: 1 });
  });
});

describe('EffectivePricesQueryDto', () => {
  const ids = (n: number) => Array.from({ length: n }, (_, i) => uuid(i)).join(',');

  it('separa por comas y normaliza a minúsculas', async () => {
    await expect(parse(EffectivePricesQueryDto, { serviceIds: `${uuid(1).toUpperCase()},${uuid(2)}` }, 'query'))
      .resolves.toMatchObject({ serviceIds: [uuid(1), uuid(2)] });
    await expect(parse(EffectivePricesQueryDto, { serviceIds: ids(EFFECTIVE_PRICES_MAX_SERVICES) }, 'query'))
      .resolves.toBeDefined();
  });

  it.each([
    ['sin serviceIds', {}],
    ['vacío', { serviceIds: '' }],
    ['id inválido', { serviceIds: `${uuid(1)},x` }],
    ['coma final', { serviceIds: `${uuid(1)},` }],
    ['repetidos', { serviceIds: `${uuid(1)},${uuid(1)}` }],
    ['repetidos con distinta capitalización', { serviceIds: `${uuid(10)},${uuid(10).toUpperCase()}` }],
    ['más del máximo', { serviceIds: ids(EFFECTIVE_PRICES_MAX_SERVICES + 1) }],
    ['parámetro repetido', { serviceIds: [uuid(1), uuid(2)] }],
    ['priceListId inválido', { serviceIds: uuid(1), priceListId: 'x' }],
  ])('400: %s', async (_label, v) => {
    await rejects(EffectivePricesQueryDto, v, 'query');
  });
});
