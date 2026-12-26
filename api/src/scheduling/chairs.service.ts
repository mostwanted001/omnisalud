import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { and, asc, eq, max, ne } from 'drizzle-orm';
import { CHAIR_MAX_SORT_ORDER } from '../../../shared/src/scheduling';
import type { AuthUser } from '../auth/auth.types';
import { BranchAccessService } from '../branches/branch-access.service';
import { DatabaseService, type Tx } from '../db/database.service';
import { branches, chairs, CHAIRS_ACTIVE_NAME_UNIQUE } from '../db/schema';
import { mapUniqueViolation } from '../pricing/unique-conflict';
import type { CreateChairDto, UpdateChairDto } from './dto/chair.dto';

/** Columnas de la respuesta: ver Chair en shared. Nunca clinic_id. */
const chairColumns = {
  id: chairs.id,
  branchId: chairs.branchId,
  name: chairs.name,
  sortOrder: chairs.sortOrder,
  isActive: chairs.isActive,
  createdAt: chairs.createdAt,
  updatedAt: chairs.updatedAt,
};

/** Separación entre sillones nuevos: deja espacio para intercalar */
const SORT_ORDER_STEP = 10;

export const CHAIR_NOT_FOUND = 'Sillón no encontrado';
const LAST_ACTIVE_CHAIR = 'La sucursal debe tener al menos un sillón activo';
const CONFLICTS = {
  [CHAIRS_ACTIVE_NAME_UNIQUE]: 'Ya existe un sillón activo con ese nombre en la sucursal',
};

/** Sillones de una sucursal. Toda operación exige acceso a ella (404 si no). */
@Injectable()
export class ChairsService {
  constructor(
    private readonly db: DatabaseService,
    private readonly branchAccess: BranchAccessService,
  ) {}

  async list(ctx: AuthUser, branchId: string, archived: boolean) {
    return this.db.withClinic(ctx, async (tx) => {
      await this.branchAccess.assertBranchAccess(ctx, branchId, tx);
      return tx
        .select(chairColumns)
        .from(chairs)
        .where(and(this.ofBranch(ctx, branchId), eq(chairs.isActive, !archived)))
        .orderBy(asc(chairs.sortOrder), asc(chairs.name), asc(chairs.id));
    });
  }

  async create(ctx: AuthUser, branchId: string, dto: CreateChairDto) {
    return this.write(ctx, branchId, async (tx) => {
      const sortOrder = dto.sortOrder ?? (await this.nextSortOrder(tx, ctx, branchId));
      const [row] = await tx
        .insert(chairs)
        .values({ clinicId: ctx.clinicId, branchId, name: dto.name, sortOrder })
        .returning(chairColumns);
      return row;
    });
  }

  async update(ctx: AuthUser, branchId: string, id: string, { name, sortOrder }: UpdateChairDto) {
    if (name === undefined && sortOrder === undefined) {
      throw new BadRequestException('No hay campos para actualizar');
    }
    return this.write(ctx, branchId, async (tx) => {
      const [row] = await tx
        .update(chairs)
        .set({ name, sortOrder }) // drizzle omite los undefined
        .where(and(this.ofBranch(ctx, branchId), eq(chairs.id, id)))
        .returning(chairColumns);
      if (!row) throw new NotFoundException(CHAIR_NOT_FOUND);
      return row;
    });
  }

  /**
   * Archiva (false) o desarchiva (true). Idempotente: si ya está en ese estado no escribe.
   * El último sillón activo de la sucursal no se archiva: 409.
   */
  async setActive(ctx: AuthUser, branchId: string, id: string, isActive: boolean) {
    return this.write(ctx, branchId, async (tx) => {
      // Serializa los cambios de estado de la sucursal: dos archivados simultáneos no pueden
      // dejarla sin sillones. NO KEY UPDATE no bloquea las FKs que apuntan a la sucursal.
      await tx
        .select({ id: branches.id })
        .from(branches)
        .where(and(eq(branches.clinicId, ctx.clinicId), eq(branches.id, branchId)))
        .for('no key update');

      const [current] = await tx
        .select(chairColumns)
        .from(chairs)
        .where(and(this.ofBranch(ctx, branchId), eq(chairs.id, id)))
        .limit(1);
      if (!current) throw new NotFoundException(CHAIR_NOT_FOUND);
      if (current.isActive === isActive) return current;

      if (!isActive) {
        const others = await tx
          .select({ id: chairs.id })
          .from(chairs)
          .where(and(this.ofBranch(ctx, branchId), eq(chairs.isActive, true), ne(chairs.id, id)))
          .limit(1);
        if (others.length === 0) throw new ConflictException(LAST_ACTIVE_CHAIR);
      }
      const [row] = await tx
        .update(chairs)
        .set({ isActive })
        .where(and(this.ofBranch(ctx, branchId), eq(chairs.id, id)))
        .returning(chairColumns);
      return row;
    });
  }

  // -------------------------------------------------------------------------

  private ofBranch(ctx: AuthUser, branchId: string) {
    return and(eq(chairs.clinicId, ctx.clinicId), eq(chairs.branchId, branchId));
  }

  /** Transacción con acceso a la sucursal ya comprobado; nombre repetido → 409 */
  private async write<T>(ctx: AuthUser, branchId: string, fn: (tx: Tx) => Promise<T>): Promise<T> {
    try {
      return await this.db.withClinic(ctx, async (tx) => {
        await this.branchAccess.assertBranchAccess(ctx, branchId, tx);
        return fn(tx);
      });
    } catch (err) {
      throw mapUniqueViolation(err, CONFLICTS);
    }
  }

  /** Al final de la sucursal (archivados incluidos), sin pasar del máximo del DTO */
  private async nextSortOrder(tx: Tx, ctx: AuthUser, branchId: string): Promise<number> {
    const [{ last }] = await tx
      .select({ last: max(chairs.sortOrder) })
      .from(chairs)
      .where(this.ofBranch(ctx, branchId));
    return Math.min((last ?? 0) + SORT_ORDER_STEP, CHAIR_MAX_SORT_ORDER);
  }
}
