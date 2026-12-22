import { BadRequestException, ConflictException, Injectable } from '@nestjs/common';
import { and, asc, desc, eq, isNull, sql } from 'drizzle-orm';
import type { AuthUser } from '../auth/auth.types';
import { DatabaseService, type Tx } from '../db/database.service';
import {
  PRICE_LISTS_CLINIC_DEFAULT_UNIQUE, PRICE_LISTS_PROFESSIONAL_DEFAULT_UNIQUE, priceListItems, priceLists,
} from '../db/schema';
import type { CreatePriceListDto, ListPriceListsQueryDto, UpdatePriceListDto } from './dto/price-list.dto';
import {
  assertActiveProfessional, assertProfessionalVisible, findVisiblePriceList, lockEditablePriceList,
  priceListColumns, visibleTo,
} from './price-list-access';
import { mapUniqueViolation } from './unique-conflict';

/**
 * Espacio de nombres del advisory lock que serializa el cambio de arancel por defecto
 * (el segundo argumento es hashtext(clinic_id)). Distinto del correlativo de pacientes (7301).
 */
export const DEFAULT_PRICE_LIST_LOCK_NS = 7_302;

const VALIDITY_ORDER = 'validTo no puede ser anterior a validFrom';
const DEFAULT_WITH_VALIDITY = 'Un arancel por defecto no puede tener vigencia';
const DEFAULT_ARCHIVED = 'Un arancel archivado no puede ser el por defecto';
const CLINIC_DEFAULT_REQUIRED =
  'La clínica debe tener un arancel por defecto: marca otro antes de cambiar este';
const VR_IN_USE = 'El arancel tiene prestaciones con precio por V.R.';
const DEFAULT_CONFLICT = 'Ya hay un arancel por defecto; vuelve a intentarlo';
const CONFLICTS = {
  [PRICE_LISTS_CLINIC_DEFAULT_UNIQUE]: DEFAULT_CONFLICT,
  [PRICE_LISTS_PROFESSIONAL_DEFAULT_UNIQUE]: DEFAULT_CONFLICT,
};

@Injectable()
export class PriceListsService {
  constructor(private readonly db: DatabaseService) {}

  async list(ctx: AuthUser, query: ListPriceListsQueryDto) {
    const { professionalId, archived } = query;
    if (professionalId) assertProfessionalVisible(ctx, professionalId);
    return this.db.withClinic(ctx, (tx) =>
      tx
        .select(priceListColumns)
        .from(priceLists)
        .where(and(
          visibleTo(ctx),
          eq(priceLists.isActive, !archived),
          professionalId ? eq(priceLists.professionalId, professionalId) : undefined,
        ))
        .orderBy(desc(priceLists.isDefault), asc(priceLists.name), asc(priceLists.id)),
    );
  }

  async get(ctx: AuthUser, id: string) {
    return this.db.withClinic(ctx, (tx) => findVisiblePriceList(tx, ctx, id));
  }

  /** Un dentist solo crea aranceles suyos: el professionalId del body se ignora */
  async create(ctx: AuthUser, dto: CreatePriceListDto) {
    this.assertCoherentBody(dto);
    const professionalId = ctx.role === 'dentist' ? ctx.userId : (dto.professionalId ?? null);
    try {
      return await this.db.withClinic(ctx, async (tx) => {
        if (professionalId && ctx.role !== 'dentist') {
          await assertActiveProfessional(tx, ctx, professionalId);
        }
        if (dto.isDefault) {
          await this.lockDefaults(tx, ctx);
          await this.clearDefault(tx, ctx, professionalId);
        }
        const [row] = await tx
          .insert(priceLists)
          .values({
            clinicId: ctx.clinicId,
            name: dto.name,
            professionalId,
            isDefault: dto.isDefault,
            validFrom: dto.validFrom,
            validTo: dto.validTo,
            vrValueClp: dto.vrValueClp,
          })
          .returning(priceListColumns);
        return row;
      });
    } catch (err) {
      throw mapUniqueViolation(err, CONFLICTS);
    }
  }

  /** Valida el estado RESULTANTE (lo guardado más los cambios), con el arancel bloqueado */
  async update(ctx: AuthUser, id: string, dto: UpdatePriceListDto) {
    // Coinciden con el GRANT UPDATE por columna de 0011; drizzle omite los undefined
    const changes = {
      name: dto.name, isDefault: dto.isDefault, validFrom: dto.validFrom, validTo: dto.validTo,
      vrValueClp: dto.vrValueClp,
    };
    if (Object.values(changes).every((v) => v === undefined)) {
      throw new BadRequestException('No hay campos para actualizar');
    }
    this.assertCoherentBody(dto);
    try {
      return await this.db.withClinic(ctx, async (tx) => {
        // Siempre antes que el bloqueo de la fila, para que dos cambios de por defecto
        // simultáneos no se esperen mutuamente
        if (dto.isDefault) await this.lockDefaults(tx, ctx);
        const current = await lockEditablePriceList(tx, ctx, id);

        const isDefault = dto.isDefault ?? current.isDefault;
        const validFrom = dto.validFrom === undefined ? current.validFrom : dto.validFrom;
        const validTo = dto.validTo === undefined ? current.validTo : dto.validTo;
        if (validFrom && validTo && validTo < validFrom) throw new BadRequestException(VALIDITY_ORDER);
        if (dto.isDefault && !current.isActive) throw new ConflictException(DEFAULT_ARCHIVED);
        if (current.isDefault && !isDefault && current.professionalId === null) {
          throw new ConflictException(CLINIC_DEFAULT_REQUIRED);
        }
        if (isDefault && (validFrom || validTo)) throw new ConflictException(DEFAULT_WITH_VALIDITY);
        if (dto.vrValueClp === null && current.vrValueClp !== null) {
          await this.assertNoVrItems(tx, ctx, id);
        }

        if (isDefault && !current.isDefault) await this.clearDefault(tx, ctx, current.professionalId);
        const [row] = await tx
          .update(priceLists)
          .set(changes)
          .where(and(eq(priceLists.id, id), eq(priceLists.clinicId, ctx.clinicId)))
          .returning(priceListColumns);
        return row;
      });
    } catch (err) {
      throw mapUniqueViolation(err, CONFLICTS);
    }
  }

  /**
   * Archiva (false) o desarchiva (true). Idempotente: si ya está en ese estado no escribe.
   * El por defecto de la clínica no se archiva (409). El de un profesional sí, y deja de
   * ser el por defecto (desarchivarlo no lo recupera).
   */
  async setActive(ctx: AuthUser, id: string, isActive: boolean) {
    return this.db.withClinic(ctx, async (tx) => {
      const current = await lockEditablePriceList(tx, ctx, id);
      if (current.isActive === isActive) return current;
      if (!isActive && current.isDefault && current.professionalId === null) {
        throw new ConflictException(CLINIC_DEFAULT_REQUIRED);
      }
      const [row] = await tx
        .update(priceLists)
        .set(isActive ? { isActive } : { isActive, isDefault: false })
        .where(and(eq(priceLists.id, id), eq(priceLists.clinicId, ctx.clinicId)))
        .returning(priceListColumns);
      return row;
    });
  }

  // -------------------------------------------------------------------------

  /** Contradicciones dentro del mismo body → 400, sin tocar la base */
  private assertCoherentBody({ isDefault, validFrom, validTo }: UpdatePriceListDto): void {
    if (validFrom && validTo && validTo < validFrom) throw new BadRequestException(VALIDITY_ORDER);
    if (isDefault && (validFrom || validTo)) throw new BadRequestException(DEFAULT_WITH_VALIDITY);
  }

  /** Un cambio de arancel por defecto a la vez por clínica. Se suelta al terminar la transacción. */
  private async lockDefaults(tx: Tx, ctx: AuthUser): Promise<void> {
    await tx.execute(
      sql`SELECT pg_advisory_xact_lock(${DEFAULT_PRICE_LIST_LOCK_NS}::int, hashtext(${ctx.clinicId}::text))`,
    );
  }

  /**
   * Quita el por defecto actual del ámbito (clínica si es null, o el profesional). Va antes
   * de poner el nuevo: el índice único parcial no admite dos ni por un instante.
   */
  private async clearDefault(tx: Tx, ctx: AuthUser, professionalId: string | null): Promise<void> {
    await tx
      .update(priceLists)
      .set({ isDefault: false })
      .where(and(
        eq(priceLists.clinicId, ctx.clinicId),
        eq(priceLists.isDefault, true),
        professionalId === null
          ? isNull(priceLists.professionalId)
          : eq(priceLists.professionalId, professionalId),
      ));
  }

  private async assertNoVrItems(tx: Tx, ctx: AuthUser, priceListId: string): Promise<void> {
    const rows = await tx
      .select({ id: priceListItems.id })
      .from(priceListItems)
      .where(and(
        eq(priceListItems.clinicId, ctx.clinicId),
        eq(priceListItems.priceListId, priceListId),
        eq(priceListItems.pricingMode, 'vr'),
      ))
      .limit(1);
    if (rows.length > 0) throw new ConflictException(VR_IN_USE);
  }
}
