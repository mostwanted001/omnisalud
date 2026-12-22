import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { and, eq, inArray, isNull, or } from 'drizzle-orm';
import { todayInTimeZone } from '../../../shared/src/patients';
import { effectivePriceClp, isWithinValidity, type EffectivePrice } from '../../../shared/src/services';
import type { AuthUser } from '../auth/auth.types';
import { DatabaseService, type Tx } from '../db/database.service';
import { clinics, priceListItems, priceLists, services } from '../db/schema';
import type { EffectivePricesQueryDto } from './dto/effective-prices-query.dto';
import {
  assertActiveProfessional, assertProfessionalVisible, findVisiblePriceList, PRICE_LIST_NOT_FOUND,
  priceListColumns, visibleTo,
} from './price-list-access';
import { MISSING_VR_VALUE } from './price-list-items.service';
import { SERVICE_NOT_FOUND } from './services.service';

type CandidateList = Awaited<ReturnType<typeof findVisiblePriceList>>;

@Injectable()
export class EffectivePricesService {
  constructor(private readonly db: DatabaseService) {}

  /**
   * Precio de cada prestación, buscándolo en cascada POR PRESTACIÓN:
   * 1. el arancel indicado, si está activo y vigente hoy;
   * 2. el por defecto del profesional;
   * 3. el por defecto de la clínica.
   * Una prestación que no está en ninguno va con precio null y motivo 'not_priced'.
   */
  async find(ctx: AuthUser, query: EffectivePricesQueryDto): Promise<EffectivePrice[]> {
    const { serviceIds, priceListId } = query;
    if (query.professionalId) assertProfessionalVisible(ctx, query.professionalId);
    // Un dentist consulta por sí mismo si no dice otra cosa
    const professionalId = query.professionalId ?? (ctx.role === 'dentist' ? ctx.userId : null);

    return this.db.withClinic(ctx, async (tx) => {
      // Si consulta un dentist, es él mismo: el guard ya comprobó su membresía
      if (professionalId && ctx.role !== 'dentist') {
        await assertActiveProfessional(tx, ctx, professionalId);
      }
      await this.assertServicesExist(tx, ctx, serviceIds);
      const lists = await this.candidateLists(tx, ctx, professionalId, priceListId);

      const items = lists.length === 0 ? [] : await tx
        .select({
          priceListId: priceListItems.priceListId,
          serviceId: priceListItems.serviceId,
          pricingMode: priceListItems.pricingMode,
          priceClp: priceListItems.priceClp,
          vrUnits: priceListItems.vrUnits,
          allowsDiscount: priceListItems.allowsDiscount,
        })
        .from(priceListItems)
        .where(and(
          eq(priceListItems.clinicId, ctx.clinicId),
          inArray(priceListItems.priceListId, lists.map((l) => l.id)),
          inArray(priceListItems.serviceId, serviceIds),
        ));

      return serviceIds.map((serviceId): EffectivePrice => {
        for (const list of lists) {
          const item = items.find((i) => i.priceListId === list.id && i.serviceId === serviceId);
          if (!item) continue;
          const price = effectivePriceClp(item, list.vrValueClp);
          // La API no deja llegar a este estado; si ocurre, no se inventa otro precio
          if (price === null) throw new ConflictException(MISSING_VR_VALUE);
          return {
            serviceId,
            sourcePriceListId: list.id,
            sourcePriceListName: list.name,
            pricingMode: item.pricingMode,
            allowsDiscount: item.allowsDiscount,
            effectivePriceClp: price,
            nullPriceReason: null,
          };
        }
        return {
          serviceId,
          sourcePriceListId: null,
          sourcePriceListName: null,
          pricingMode: null,
          allowsDiscount: null,
          effectivePriceClp: null,
          nullPriceReason: 'not_priced',
        };
      });
    });
  }

  // -------------------------------------------------------------------------

  /** El DTO garantiza que no hay ids repetidos. Las archivadas sí se pueden consultar. */
  private async assertServicesExist(tx: Tx, ctx: AuthUser, serviceIds: string[]): Promise<void> {
    const found = await tx
      .select({ id: services.id })
      .from(services)
      .where(and(eq(services.clinicId, ctx.clinicId), inArray(services.id, serviceIds)));
    if (found.length !== serviceIds.length) throw new NotFoundException(SERVICE_NOT_FOUND);
  }

  /** Aranceles aplicables, en orden de prioridad */
  private async candidateLists(
    tx: Tx, ctx: AuthUser, professionalId: string | null, priceListId?: string,
  ): Promise<CandidateList[]> {
    const lists: CandidateList[] = [];

    if (priceListId) {
      const indicated = await findVisiblePriceList(tx, ctx, priceListId);
      // De un profesional distinto del consultado: 404, igual que si no existiera
      if (indicated.professionalId !== null && indicated.professionalId !== professionalId) {
        throw new NotFoundException(PRICE_LIST_NOT_FOUND);
      }
      if (indicated.isActive && (await this.isInForceToday(tx, ctx, indicated))) lists.push(indicated);
    }

    const defaults = await tx
      .select(priceListColumns)
      .from(priceLists)
      .where(and(
        visibleTo(ctx),
        eq(priceLists.isActive, true),
        eq(priceLists.isDefault, true),
        professionalId
          ? or(isNull(priceLists.professionalId), eq(priceLists.professionalId, professionalId))
          : isNull(priceLists.professionalId),
      ));
    // Como máximo uno de cada ámbito (índices únicos parciales): primero el del profesional
    const ofProfessional = defaults.find((l) => l.professionalId !== null);
    const ofClinic = defaults.find((l) => l.professionalId === null);
    if (ofProfessional) lists.push(ofProfessional);
    if (ofClinic) lists.push(ofClinic);
    return lists;
  }

  /** Ambas fechas inclusive; "hoy" en la zona horaria de la clínica */
  private async isInForceToday(tx: Tx, ctx: AuthUser, list: CandidateList): Promise<boolean> {
    if (list.validFrom === null && list.validTo === null) return true;
    const [clinic] = await tx
      .select({ timezone: clinics.timezone })
      .from(clinics)
      .where(eq(clinics.id, ctx.clinicId))
      .limit(1);
    return isWithinValidity(list.validFrom, list.validTo, todayInTimeZone(clinic?.timezone));
  }
}
