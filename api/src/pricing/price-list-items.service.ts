import {
  BadRequestException, ConflictException, Injectable, NotFoundException,
} from '@nestjs/common';
import { and, asc, eq } from 'drizzle-orm';
import { effectivePriceClp, type PriceListItem } from '../../../shared/src/services';
import type { AuthUser } from '../auth/auth.types';
import { DatabaseService, type Tx } from '../db/database.service';
import { priceListItems, serviceCategories, services } from '../db/schema';
import type { PutPriceListItemDto } from './dto/price-list-item.dto';
import { findVisiblePriceList, lockEditablePriceList } from './price-list-access';
import { SERVICE_NOT_FOUND } from './services.service';

const ITEM_NOT_FOUND = 'La prestación no tiene precio en este arancel';
const INCOHERENT_PRICE = 'Con pricingMode fixed va solo priceClp; con vr, solo vrUnits';
const SERVICE_ARCHIVED = 'La prestación está archivada';
const LABORATORY_NOT_VR = 'Una prestación de laboratorio no puede ir por V.R.';
export const MISSING_VR_VALUE = 'El arancel no tiene V.R.';

type SourceList = Awaited<ReturnType<typeof findVisiblePriceList>>;

@Injectable()
export class PriceListItemsService {
  constructor(private readonly db: DatabaseService) {}

  async list(ctx: AuthUser, priceListId: string): Promise<PriceListItem[]> {
    return this.db.withClinic(ctx, async (tx) => {
      const list = await findVisiblePriceList(tx, ctx, priceListId);
      return this.selectItems(tx, ctx, list);
    });
  }

  /** Crea o reemplaza el precio de una prestación en el arancel */
  async put(
    ctx: AuthUser, priceListId: string, serviceId: string, dto: PutPriceListItemDto,
  ): Promise<PriceListItem> {
    const { pricingMode, allowsDiscount } = dto;
    const priceClp = dto.priceClp ?? null;
    const vrUnits = dto.vrUnits ?? null;
    const coherent = pricingMode === 'fixed'
      ? priceClp !== null && vrUnits === null
      : priceClp === null && vrUnits !== null;
    if (!coherent) throw new BadRequestException(INCOHERENT_PRICE);

    return this.db.withClinic(ctx, async (tx) => {
      const list = await lockEditablePriceList(tx, ctx, priceListId);
      const [service] = await tx
        .select({ kind: services.kind, isActive: services.isActive })
        .from(services)
        .where(and(eq(services.id, serviceId), eq(services.clinicId, ctx.clinicId)))
        .limit(1);
      if (!service) throw new NotFoundException(SERVICE_NOT_FOUND);
      if (!service.isActive) throw new ConflictException(SERVICE_ARCHIVED);
      if (pricingMode === 'vr') {
        // El trigger price_list_items_laboratory queda como red final
        if (service.kind === 'laboratory') throw new ConflictException(LABORATORY_NOT_VR);
        if (list.vrValueClp === null) throw new ConflictException(MISSING_VR_VALUE);
      }

      const price = { pricingMode, priceClp, vrUnits, allowsDiscount };
      await tx
        .insert(priceListItems)
        .values({ clinicId: ctx.clinicId, priceListId, serviceId, ...price })
        .onConflictDoUpdate({
          target: [priceListItems.priceListId, priceListItems.serviceId],
          set: price,
        });
      const [item] = await this.selectItems(tx, ctx, list, serviceId);
      return item;
    });
  }

  async remove(ctx: AuthUser, priceListId: string, serviceId: string): Promise<void> {
    await this.db.withClinic(ctx, async (tx) => {
      await lockEditablePriceList(tx, ctx, priceListId);
      const deleted = await tx
        .delete(priceListItems)
        .where(and(
          eq(priceListItems.clinicId, ctx.clinicId),
          eq(priceListItems.priceListId, priceListId),
          eq(priceListItems.serviceId, serviceId),
        ))
        .returning({ id: priceListItems.id });
      if (deleted.length === 0) throw new NotFoundException(ITEM_NOT_FOUND);
    });
  }

  // -------------------------------------------------------------------------

  /** Ítems de un arancel ya autorizado, por categoría y nombre. Con serviceId, solo ese. */
  private async selectItems(
    tx: Tx, ctx: AuthUser, list: SourceList, serviceId?: string,
  ): Promise<PriceListItem[]> {
    const rows = await tx
      .select({
        serviceId: services.id,
        serviceName: services.name,
        code: services.code,
        kind: services.kind,
        isActive: services.isActive,
        categoryId: serviceCategories.id,
        categoryName: serviceCategories.name,
        pricingMode: priceListItems.pricingMode,
        priceClp: priceListItems.priceClp,
        vrUnits: priceListItems.vrUnits,
        allowsDiscount: priceListItems.allowsDiscount,
      })
      .from(priceListItems)
      .innerJoin(services, and(
        eq(services.clinicId, priceListItems.clinicId), eq(services.id, priceListItems.serviceId),
      ))
      .innerJoin(serviceCategories, and(
        eq(serviceCategories.clinicId, services.clinicId), eq(serviceCategories.id, services.categoryId),
      ))
      .where(and(
        eq(priceListItems.clinicId, ctx.clinicId),
        eq(priceListItems.priceListId, list.id),
        serviceId ? eq(priceListItems.serviceId, serviceId) : undefined,
      ))
      .orderBy(
        asc(serviceCategories.sortOrder), asc(serviceCategories.name),
        asc(services.name), asc(services.id),
      );

    return rows.map((r) => {
      const effective = effectivePriceClp(r, list.vrValueClp);
      return {
        service: {
          id: r.serviceId,
          name: r.serviceName,
          code: r.code,
          kind: r.kind,
          isActive: r.isActive,
          category: { id: r.categoryId, name: r.categoryName },
        },
        pricingMode: r.pricingMode,
        priceClp: r.priceClp,
        vrUnits: r.vrUnits,
        allowsDiscount: r.allowsDiscount,
        effectivePriceClp: effective,
        nullPriceReason: effective === null ? 'missing_vr_value' : null,
        sourcePriceListId: list.id,
        sourcePriceListName: list.name,
      };
    });
  }
}
