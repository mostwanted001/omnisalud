import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { and, asc, eq, max } from 'drizzle-orm';
import { SERVICE_CATEGORY_MAX_SORT_ORDER } from '../../../shared/src/services';
import type { AuthUser } from '../auth/auth.types';
import { DatabaseService, type Tx } from '../db/database.service';
import { SERVICE_CATEGORIES_NAME_UNIQUE, serviceCategories } from '../db/schema';
import type { CreateServiceCategoryDto, UpdateServiceCategoryDto } from './dto/service-category.dto';
import { mapUniqueViolation } from './unique-conflict';

/** Columnas de la respuesta: ver ServiceCategory en shared. Nunca clinic_id. */
const categoryColumns = {
  id: serviceCategories.id,
  name: serviceCategories.name,
  sortOrder: serviceCategories.sortOrder,
  isActive: serviceCategories.isActive,
  createdAt: serviceCategories.createdAt,
  updatedAt: serviceCategories.updatedAt,
};

/** Separación entre categorías nuevas: deja espacio para intercalar */
const SORT_ORDER_STEP = 10;

export const CATEGORY_NOT_FOUND = 'Categoría no encontrada';
const CONFLICTS = {
  [SERVICE_CATEGORIES_NAME_UNIQUE]: 'Ya existe una categoría con ese nombre (puede estar archivada)',
};

@Injectable()
export class ServiceCategoriesService {
  constructor(private readonly db: DatabaseService) {}

  async list(ctx: AuthUser, archived: boolean) {
    return this.db.withClinic(ctx, (tx) =>
      tx
        .select(categoryColumns)
        .from(serviceCategories)
        .where(and(
          eq(serviceCategories.clinicId, ctx.clinicId),
          eq(serviceCategories.isActive, !archived),
        ))
        .orderBy(asc(serviceCategories.sortOrder), asc(serviceCategories.name), asc(serviceCategories.id)),
    );
  }

  async create(ctx: AuthUser, dto: CreateServiceCategoryDto) {
    try {
      return await this.db.withClinic(ctx, async (tx) => {
        const sortOrder = dto.sortOrder ?? (await this.nextSortOrder(tx, ctx));
        const [row] = await tx
          .insert(serviceCategories)
          .values({ clinicId: ctx.clinicId, name: dto.name, sortOrder })
          .returning(categoryColumns);
        return row;
      });
    } catch (err) {
      throw mapUniqueViolation(err, CONFLICTS);
    }
  }

  async update(ctx: AuthUser, id: string, dto: UpdateServiceCategoryDto) {
    const { name, sortOrder } = dto;
    if (name === undefined && sortOrder === undefined) {
      throw new BadRequestException('No hay campos para actualizar');
    }
    try {
      return await this.db.withClinic(ctx, async (tx) => {
        const [row] = await tx
          .update(serviceCategories)
          .set({ name, sortOrder }) // drizzle omite los undefined
          .where(and(eq(serviceCategories.id, id), eq(serviceCategories.clinicId, ctx.clinicId)))
          .returning(categoryColumns);
        if (!row) throw new NotFoundException(CATEGORY_NOT_FOUND);
        return row;
      });
    } catch (err) {
      throw mapUniqueViolation(err, CONFLICTS);
    }
  }

  /**
   * Archiva (false) o desarchiva (true). Idempotente: si ya está en ese estado no escribe.
   * Sus prestaciones no cambian; solo deja de aceptar nuevas.
   */
  async setActive(ctx: AuthUser, id: string, isActive: boolean) {
    return this.db.withClinic(ctx, async (tx) => {
      const [updated] = await tx
        .update(serviceCategories)
        .set({ isActive })
        .where(and(
          eq(serviceCategories.id, id),
          eq(serviceCategories.clinicId, ctx.clinicId),
          eq(serviceCategories.isActive, !isActive),
        ))
        .returning(categoryColumns);
      const row = updated ?? (await this.findById(tx, ctx, id));
      if (!row) throw new NotFoundException(CATEGORY_NOT_FOUND);
      return row;
    });
  }

  /**
   * Al final de la lista: el mayor sort_order de la clínica (archivadas incluidas) más un
   * paso, sin pasar del máximo que acepta el DTO. Sin bloqueo: si dos altas simultáneas
   * reciben el mismo valor, el nombre desempata.
   */
  private async nextSortOrder(tx: Tx, ctx: AuthUser): Promise<number> {
    const [{ last }] = await tx
      .select({ last: max(serviceCategories.sortOrder) })
      .from(serviceCategories)
      .where(eq(serviceCategories.clinicId, ctx.clinicId));
    return Math.min((last ?? 0) + SORT_ORDER_STEP, SERVICE_CATEGORY_MAX_SORT_ORDER);
  }

  private async findById(tx: Tx, ctx: AuthUser, id: string) {
    const [row] = await tx
      .select(categoryColumns)
      .from(serviceCategories)
      .where(and(eq(serviceCategories.id, id), eq(serviceCategories.clinicId, ctx.clinicId)))
      .limit(1);
    return row;
  }
}
