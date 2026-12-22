// Tests unitarios de categorías y prestaciones, y de los roles de todas las rutas del
// módulo. Datos inventados (regla 11).
import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { SERVICE_CATEGORY_MAX_SORT_ORDER } from '../../../shared/src/services';
import type { AuthUser, Role } from '../auth/auth.types';
import { IS_PUBLIC, ROLES } from '../auth/decorators';
import type { DatabaseService } from '../db/database.service';
import { SERVICE_CATEGORIES_NAME_UNIQUE, SERVICES_ACTIVE_NAME_UNIQUE } from '../db/schema';
import { makeFakeDb, type Rows } from '../test-utils/fake-db.util-spec';
import type { ListServicesQueryDto } from './dto/service.dto';
import { PriceListsController } from './price-lists.controller';
import { PricesController } from './prices.controller';
import { ServiceCategoriesController } from './service-categories.controller';
import { ServiceCategoriesService } from './service-categories.service';
import { ServicesController } from './services.controller';
import { ServicesService } from './services.service';

const CLINIC = 'c11a0000-0000-4000-8000-00000000000a';
const USER = 'a0a00000-0000-4000-8000-000000000001';
const CATEGORY = 'ca7e0000-0000-4000-8000-000000000001';
const OTHER_CATEGORY = 'ca7e0000-0000-4000-8000-000000000002';
const SERVICE ='5e5e0000-0000-4000-8000-000000000001';
const DATE = '2026-12-16T12:00:00.000Z';
const ctx = (role: Role = 'admin'): AuthUser => ({ clinicId: CLINIC, userId: USER, role });

/** Filas en el orden de categoryColumns y serviceColumns */
const categoryRow = (isActive = true): unknown[] => [CATEGORY, 'Cirugía', 2, isActive, DATE, DATE];
const serviceRow = (isActive = true): unknown[] =>
  [SERVICE, CATEGORY, 'Limpieza', null, 'clinical', 30, isActive, DATE, DATE];

const uniqueViolation = (constraint: string) =>
  Object.assign(new Error('Failed query: insert ... params: Limpieza'), {
    cause: { code: '23505', constraint },
  });
const failingDb = (err: Error) =>
  ({ withClinic: () => Promise.reject(err) }) as unknown as DatabaseService;

describe('ServiceCategoriesService', () => {
  const build = (results: Rows[]) => {
    const fake = makeFakeDb(results);
    return { service: new ServiceCategoriesService(fake.db), ...fake };
  };

  it('list: por clínica y estado, en orden; sin clinicId en la respuesta', async () => {
    const { service, queries } = build([[categoryRow()]]);
    const [row] = await service.list(ctx('assistant'), false);
    expect(row).toMatchObject({ id: CATEGORY, sortOrder: 2 });
    expect(row).not.toHaveProperty('clinicId');
    expect(queries[0].params).toEqual([CLINIC, true]);
    expect(queries[0].sql).toContain('order by "service_categories"."sort_order" asc');
  });

  it.each([
    ['tras la última', 15, 25],
    ['sin categorías', null, 10],
    ['cerca del tope', SERVICE_CATEGORY_MAX_SORT_ORDER - 5, SERVICE_CATEGORY_MAX_SORT_ORDER],
    ['en el tope', SERVICE_CATEGORY_MAX_SORT_ORDER, SERVICE_CATEGORY_MAX_SORT_ORDER],
  ])('create sin sortOrder, %s: último %p → %i', async (_label, last, expected) => {
    const { service, queries, withClinic } = build([[[last]], [categoryRow()]]);
    await service.create(ctx(), { name: 'Cirugía' });
    expect(withClinic).toHaveBeenCalledTimes(1); // misma transacción
    expect(queries[0].sql).toContain('select max("sort_order") from "service_categories"');
    expect(queries[0].params).toEqual([CLINIC]); // sin filtro de is_active: cuenta archivadas
    expect(queries[1].params).toEqual([CLINIC, 'Cirugía', expected]);
  });

  it.each([0, 7])('create con sortOrder %i: se respeta, sin consultar el último', async (sortOrder) => {
    const { service, queries } = build([[categoryRow()]]);
    await service.create(ctx(), { name: 'Cirugía', sortOrder });
    expect(queries).toHaveLength(1);
    expect(queries[0].params).toEqual([CLINIC, 'Cirugía', sortOrder]);
  });

  it('update: vacío → 400; inexistente o de otra clínica → 404', async () => {
    await expect(build([]).service.update(ctx(), CATEGORY, {})).rejects.toBeInstanceOf(BadRequestException);
    await expect(build([[]]).service.update(ctx(), CATEGORY, { name: 'X' }))
      .rejects.toBeInstanceOf(NotFoundException);
  });

  it.each([true, false])('setActive(%s) es idempotente', async (isActive) => {
    const { service } = build([[], [categoryRow(isActive)]]);
    await expect(service.setActive(ctx(), CATEGORY, isActive)).resolves.toMatchObject({ isActive });
  });

  it('nombre duplicado → 409 genérico; otro error sigue igual', async () => {
    const duplicated = new ServiceCategoriesService(failingDb(uniqueViolation(SERVICE_CATEGORIES_NAME_UNIQUE)));
    await expect(duplicated.create(ctx(), { name: 'X' })).rejects.toBeInstanceOf(ConflictException);
    await expect(duplicated.update(ctx(), CATEGORY, { name: 'X' })).rejects.toBeInstanceOf(ConflictException);
    const other = uniqueViolation('otra_constraint');
    await expect(new ServiceCategoriesService(failingDb(other)).create(ctx(), { name: 'X' })).rejects.toBe(other);
  });
});

describe('ServicesService', () => {
  const build = (results: Rows[]) => {
    const fake = makeFakeDb(results);
    return { service: new ServicesService(fake.db), ...fake };
  };
  const query = (over: Partial<ListServicesQueryDto> = {}): ListServicesQueryDto =>
    ({ page: 1, limit: 20, archived: false, ...over });
  const dto = { categoryId: CATEGORY, name: 'Limpieza', kind: 'clinical' as const };

  it('list: q busca literal en nombre y código, con categoría y paginación', async () => {
    const { service, queries } = build([[[1]], [serviceRow()]]);
    const res = await service.list(ctx(), query({ q: '50%', categoryId: CATEGORY, page: 3 }));
    expect(res).toMatchObject({ total: 1, page: 3, limit: 20 });
    expect(res.items[0]).not.toHaveProperty('createdBy');
    expect(queries[0].sql).toContain('"services"."name" ILIKE $4');
    expect(queries[0].sql).toContain('"services"."code" ILIKE $5');
    expect(queries[0].params).toEqual([CLINIC, true, CATEGORY, '%50\\%%', '%50\\%%']);
    expect(queries[1].params.slice(-2)).toEqual([20, 40]);
  });

  it('create: clínica y autor salen del ctx', async () => {
    const { service, writes } = build([[[true]], [serviceRow()]]);
    const res = await service.create(ctx('dentist'), dto);
    expect(res).not.toHaveProperty('createdBy');
    expect(writes()[0].params).toEqual([CLINIC, CATEGORY, 'Limpieza', 'clinical', USER]);
  });

  it.each([
    ['inexistente o de otra clínica → 404', [], NotFoundException],
    ['archivada → 409', [[false]], ConflictException],
  ] as [string, Rows, typeof NotFoundException][])('categoría %s, al crear y al cambiarla', async (_l, rows, error) => {
    const a = build([rows]);
    await expect(a.service.create(ctx(), dto)).rejects.toBeInstanceOf(error);
    expect(a.writes()).toEqual([]);
    const b = build([[[CATEGORY]], rows]);
    await expect(b.service.update(ctx(), SERVICE, { categoryId: OTHER_CATEGORY })).rejects.toBeInstanceOf(error);
    expect(b.queries[1].params.slice(0, 2)).toEqual([OTHER_CATEGORY, CLINIC]);
    expect(b.writes()).toEqual([]);
  });

  it.each([CATEGORY, CATEGORY.toUpperCase()])(
    'update con la categoría actual (%s): se acepta sin mirar si está archivada', async (categoryId) => {
      const { service, queries } = build([[[CATEGORY]], [serviceRow()]]);
      await expect(service.update(ctx(), SERVICE, { categoryId, name: 'Limpieza' }))
        .resolves.toMatchObject({ categoryId: CATEGORY });
      expect(queries).toHaveLength(2); // lectura de la prestación y UPDATE
      expect(queries[0].params).toEqual([SERVICE, CLINIC]);
      expect(queries[0].sql).toMatch(/for no key update$/);
    },
  );

  it('update a otra categoría activa: se acepta', async () => {
    const { service, writes } = build([[[CATEGORY]], [[true]], [serviceRow()]]);
    await service.update(ctx(), SERVICE, { categoryId: OTHER_CATEGORY });
    expect(writes()[0].params).toEqual([OTHER_CATEGORY, SERVICE, CLINIC]);
  });

  it('update con categoryId de una prestación inexistente o de otra clínica → 404', async () => {
    const { service, queries } = build([[]]);
    await expect(service.update(ctx(), SERVICE, { categoryId: CATEGORY })).rejects.toThrow('Prestación no encontrada');
    expect(queries).toHaveLength(1);
  });

  it('update: solo lo presente; vacío → 400; inexistente → 404', async () => {
    const { service, queries } = build([[serviceRow()]]);
    await service.update(ctx(), SERVICE, { code: null });
    expect(queries[0].sql).toMatch(/^update "services" set "code" = \$1 where/);
    expect(queries[0].params).toEqual([null, SERVICE, CLINIC]);
    await expect(build([]).service.update(ctx(), SERVICE, {})).rejects.toBeInstanceOf(BadRequestException);
    await expect(build([[]]).service.update(ctx(), SERVICE, { name: 'X' })).rejects.toBeInstanceOf(NotFoundException);
  });

  it('nombre duplicado → 409 al crear, editar y desarchivar', async () => {
    const service = new ServicesService(failingDb(uniqueViolation(SERVICES_ACTIVE_NAME_UNIQUE)));
    await expect(service.create(ctx(), dto)).rejects.toBeInstanceOf(ConflictException);
    await expect(service.update(ctx(), SERVICE, { name: 'X' })).rejects.toBeInstanceOf(ConflictException);
    const err = await service.setActive(ctx(), SERVICE, true).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ConflictException);
    expect((err as Error).message).toBe('Ya existe una prestación activa con ese nombre');
  });

  it.each([true, false])('setActive(%s): idempotente, y 404 si no existe', async (isActive) => {
    await expect(build([[], [serviceRow(isActive)]]).service.setActive(ctx(), SERVICE, isActive))
      .resolves.toMatchObject({ isActive });
    await expect(build([[], []]).service.setActive(ctx(), SERVICE, isActive))
      .rejects.toBeInstanceOf(NotFoundException);
  });
});

describe('Roles de las rutas', () => {
  const ADMIN = ['admin'];
  const EDITORS = ['admin', 'dentist'];
  it.each([
    [ServiceCategoriesController, { list: undefined, create: ADMIN, update: ADMIN, archive: ADMIN, unarchive: ADMIN }],
    [ServicesController, { list: undefined, create: EDITORS, update: ADMIN, archive: ADMIN, unarchive: ADMIN }],
    [PriceListsController, {
      list: undefined, get: undefined, listItems: undefined, create: EDITORS, update: EDITORS,
      archive: EDITORS, unarchive: EDITORS, putItem: EDITORS, removeItem: EDITORS,
    }],
    [PricesController, { effective: undefined }],
  ] as [{ prototype: object }, Record<string, string[] | undefined>][])('%p', (controller, expected) => {
    const methods = Object.getOwnPropertyNames(controller.prototype).filter((m) => m !== 'constructor');
    // Una ruta nueva sin rol declarado aquí hace fallar el test
    expect(methods.sort()).toEqual(Object.keys(expected).sort());
    for (const m of methods) {
      const handler = Object.getOwnPropertyDescriptor(controller.prototype, m)?.value as object;
      expect(Reflect.getMetadata(ROLES, handler)).toEqual(expected[m]);
      expect(Reflect.getMetadata(IS_PUBLIC, handler)).toBeUndefined();
    }
  });
});
