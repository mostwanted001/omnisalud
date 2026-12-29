/**
 * Compara los CSV con lo que ya hay en la clínica y, si se pide, crea lo que falta. Todo
 * pasa por los servicios de pricing (withClinic, RLS, validaciones y 409) y por los DTO.
 *
 * Re-ejecutable: las prestaciones se reconocen por su código. Lo que ya existe nunca se
 * sobrescribe; si difiere del CSV, se informa. Cada servicio abre su propia transacción: si
 * la importación se corta, volver a ejecutarla completa lo que falte.
 */
import type { INestApplicationContext, Type } from '@nestjs/common';
import type { PriceList, PriceListItem, Service } from '../../../shared/src/services';
import { createValidationPipe } from '../../src/app.setup';
import type { AuthUser } from '../../src/auth/auth.types';
import { PutPriceListItemDto } from '../../src/pricing/dto/price-list-item.dto';
import { CreatePriceListDto, UpdatePriceListDto } from '../../src/pricing/dto/price-list.dto';
import { CreateServiceDto } from '../../src/pricing/dto/service.dto';
import { PriceListItemsService } from '../../src/pricing/price-list-items.service';
import { PriceListsService } from '../../src/pricing/price-lists.service';
import { ServiceCategoriesService } from '../../src/pricing/service-categories.service';
import { ServicesService } from '../../src/pricing/services.service';
import {
  DEFAULT_LIST_NAME, LIST_NAMES, resolvePrices, SEEDED_LIST_NAME, VR_VALUE_CLP,
  type CatalogRow, type ImportInput, type PriceRow, type ResolvedPrices,
} from './csv';

type Existing<T> = Omit<T, 'createdAt' | 'updatedAt'>;

export interface ListPlan {
  name: string;
  /** null: hay que crearlo */
  id: string | null;
  action: 'crear' | 'renombrar' | 'fijar V.R.' | 'ya existe';
  /** Tiene precios por V.R. */
  needsVr: boolean;
  /** V.R. que tiene hoy el arancel; null si no tiene o si no existe */
  currentVr: number | null;
  newPrices: number;
  existingPrices: number;
}

export interface ImportPlan {
  input: ImportInput;
  resolved: ResolvedPrices;
  /** Impiden importar */
  errors: string[];
  /** Lo que ya existe y no coincide con el CSV: no se toca */
  differences: string[];
  lists: ListPlan[];
  services: { row: CatalogRow; id: string | null; prices: PriceRow[] }[];
  categoryIds: Map<string, string>;
}

const pipe = createValidationPipe();
const toDto = <T>(metatype: Type<T>, value: object): Promise<T> => pipe.transform(value, { type: 'body', metatype });

const itemBody = (p: PriceRow) =>
  p.mode === 'vr' ? { pricingMode: 'vr', vrUnits: p.value } : { pricingMode: 'fixed', priceClp: p.value };

const samePrice = (item: PriceListItem, p: PriceRow) =>
  item.pricingMode === p.mode && (p.mode === 'vr' ? item.vrUnits : item.priceClp) === p.value;

const sameName = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

export class PricingImporter {
  private readonly categories: ServiceCategoriesService;
  private readonly services: ServicesService;
  private readonly lists: PriceListsService;
  private readonly items: PriceListItemsService;

  constructor(app: INestApplicationContext, private readonly ctx: AuthUser) {
    this.categories = app.get(ServiceCategoriesService, { strict: false });
    this.services = app.get(ServicesService, { strict: false });
    this.lists = app.get(PriceListsService, { strict: false });
    this.items = app.get(PriceListItemsService, { strict: false });
  }

  /** Solo lee */
  async plan(input: ImportInput, chosen: ReadonlySet<string> = new Set()): Promise<ImportPlan> {
    const resolved = resolvePrices(input, chosen);
    const errors = [...input.errors, ...resolved.errors];
    const differences: string[] = [];

    const categoryIds = await this.matchCategories(input, errors);
    const found = await this.matchServices(input, categoryIds, errors, differences);
    const lists = await this.matchLists(resolved, errors, differences);

    const services = input.catalog.map((row) => ({ row, id: found.get(row.code)?.id ?? null, prices: [] as PriceRow[] }));
    const byCode = new Map(services.map((s) => [s.row.code, s]));
    for (const list of lists) {
      const items = list.id ? await this.items.list(this.ctx, list.id) : [];
      const itemByService = new Map(items.map((i) => [i.service.id, i]));
      for (const price of resolved.selected.filter((p) => p.list === list.name)) {
        const service = byCode.get(price.code)!;
        const item = service.id ? itemByService.get(service.id) : undefined;
        if (item) {
          list.existingPrices++;
          if (!samePrice(item, price)) differences.push(`${list.name} ${price.code}: el precio guardado no es el del CSV`);
        } else if (service.id && !found.get(price.code)!.isActive) {
          differences.push(`${list.name} ${price.code}: falta el precio, pero la prestación ya está archivada`);
        } else {
          list.newPrices++;
          service.prices.push(price);
        }
      }
    }

    const plan = { input, resolved, errors, differences, lists, services, categoryIds };
    await this.validateBodies(plan);
    return plan;
  }

  /** Crea lo que falta. Se niega si queda algún error o precio por decidir. */
  async apply(plan: ImportPlan): Promise<void> {
    if (plan.errors.length > 0 || plan.resolved.conflicts.length > 0) {
      throw new Error('Hay errores o precios por decidir: no se importó nada');
    }
    const listIds = new Map<string, string>();
    for (const list of plan.lists) listIds.set(list.name, await this.applyList(list));

    // Prestación por prestación, y archivarla al final: una archivada no admite precios
    for (const { row, id, prices } of plan.services) {
      const serviceId = id ?? (await this.services.create(
        this.ctx, await toDto(CreateServiceDto, this.serviceBody(row, plan.categoryIds)),
      )).id;
      for (const p of prices) {
        await this.items.put(this.ctx, listIds.get(p.list)!, serviceId, await toDto(PutPriceListItemDto, itemBody(p)));
      }
      if (id === null && !row.isActive) await this.services.setActive(this.ctx, serviceId, false);
    }
  }

  // -------------------------------------------------------------------------

  /** Nunca crea categorías: una que no calce detiene la importación */
  private async matchCategories(input: ImportInput, errors: string[]): Promise<Map<string, string>> {
    const active = new Map((await this.categories.list(this.ctx, false)).map((c) => [c.name, c.id]));
    for (const name of new Set(input.catalog.map((r) => r.category))) {
      if (!active.has(name)) errors.push(`La categoría "${name}" no existe o está archivada en la clínica`);
    }
    return active;
  }

  private async matchServices(
    input: ImportInput, categoryIds: Map<string, string>, errors: string[], differences: string[],
  ): Promise<Map<string, Existing<Service>>> {
    const all = [...await this.allServices(false), ...await this.allServices(true)];
    const found = new Map<string, Existing<Service>>();
    for (const row of input.catalog) {
      const matches = all.filter((s) => s.code === row.code);
      if (matches.length > 1) {
        errors.push(`Hay ${matches.length} prestaciones con el código ${row.code} en la clínica`);
      } else if (matches.length === 1) {
        const [s] = matches;
        found.set(row.code, s);
        const changed = [
          s.name !== row.name && 'nombre',
          s.categoryId !== categoryIds.get(row.category) && 'categoría',
          s.kind !== row.kind && 'tipo',
          s.isActive !== row.isActive && 'estado',
        ].filter(Boolean);
        if (changed.length > 0) differences.push(`Prestación ${row.code}: cambió ${changed.join(', ')}`);
      } else if (all.some((s) => s.isActive && sameName(s.name, row.name))) {
        errors.push(`${row.code}: ya hay una prestación activa llamada "${row.name}", con otro código o sin código`);
      }
    }
    return found;
  }

  private async allServices(archived: boolean): Promise<Existing<Service>[]> {
    const out: Existing<Service>[] = [];
    for (let page = 1; ; page++) {
      const { items, total } = await this.services.list(this.ctx, { page, limit: 50, archived });
      out.push(...items);
      if (items.length === 0 || out.length >= total) return out;
    }
  }

  private async matchLists(resolved: ResolvedPrices, errors: string[], differences: string[]): Promise<ListPlan[]> {
    const all: Existing<PriceList>[] = [
      ...await this.lists.list(this.ctx, { archived: false }), ...await this.lists.list(this.ctx, { archived: true }),
    ].filter((l) => l.professionalId === null);
    const clinicDefault = all.find((l) => l.isDefault);

    return LIST_NAMES.map((name): ListPlan => {
      const needsVr = resolved.selected.some((p) => p.list === name && p.mode === 'vr');
      const plan: ListPlan = {
        name, id: null, action: 'crear', needsVr, currentVr: null, newPrices: 0, existingPrices: 0,
      };
      const matches = all.filter((l) => sameName(l.name, name));
      if (matches.length > 1 || matches.some((l) => !l.isActive)) {
        errors.push(`El arancel "${name}" está archivado o repetido en la clínica`);
        return plan;
      }
      const [match] = matches;
      if (name === DEFAULT_LIST_NAME && !match) {
        if (!clinicDefault || clinicDefault.name !== SEEDED_LIST_NAME) {
          errors.push(`El arancel por defecto de la clínica no es "${SEEDED_LIST_NAME}" ni "${name}"`);
          return plan;
        }
        return { ...plan, id: clinicDefault.id, currentVr: clinicDefault.vrValueClp, action: 'renombrar' };
      }
      if (!match) return plan;
      const existing = { ...plan, id: match.id, currentVr: match.vrValueClp };
      if (match.isDefault !== (name === DEFAULT_LIST_NAME)) {
        errors.push(`"${name}" ${match.isDefault ? 'es' : 'no es'} el arancel por defecto de la clínica`);
      }
      if (needsVr && match.vrValueClp === null) return { ...existing, action: 'fijar V.R.' };
      if (needsVr && match.vrValueClp !== VR_VALUE_CLP) {
        differences.push(`${name}: su V.R. es ${match.vrValueClp}, no ${VR_VALUE_CLP}`);
      }
      return { ...existing, action: 'ya existe' };
    });
  }

  /** Los mismos DTO de la API, también en la simulación: lo que fallaría se ve antes */
  private async validateBodies({ services, categoryIds, errors }: ImportPlan): Promise<void> {
    for (const { row, id, prices } of services) {
      try {
        if (id === null && categoryIds.has(row.category)) await toDto(CreateServiceDto, this.serviceBody(row, categoryIds));
        for (const p of prices) await toDto(PutPriceListItemDto, itemBody(p));
      } catch {
        errors.push(`${row.code}: el nombre, el código o un precio no cumple los límites de la API`);
      }
    }
  }

  private serviceBody(row: CatalogRow, categoryIds: Map<string, string>) {
    return { categoryId: categoryIds.get(row.category), name: row.name, code: row.code, kind: row.kind };
  }

  private async applyList({ name, id, action, needsVr }: ListPlan): Promise<string> {
    const vrValueClp = needsVr ? VR_VALUE_CLP : undefined;
    if (id === null) return (await this.lists.create(this.ctx, await toDto(CreatePriceListDto, { name, vrValueClp }))).id;
    if (action === 'renombrar') await this.lists.update(this.ctx, id, await toDto(UpdatePriceListDto, { name, vrValueClp }));
    if (action === 'fijar V.R.') await this.lists.update(this.ctx, id, await toDto(UpdatePriceListDto, { vrValueClp }));
    return id;
  }
}
