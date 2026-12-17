import {
  BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException,
} from '@nestjs/common';
import { and, eq, inArray, notInArray, sql } from 'drizzle-orm';
import type { SessionBranch } from '../../../shared/src/branches';
import type { AuthUser } from '../auth/auth.types';
import { DatabaseService, type Tx } from '../db/database.service';
import { branches, clinicMembers, memberBranches } from '../db/schema';
import { accessibleTo, assignedTo, BRANCH_NOT_FOUND, branchOrder } from './branch-access.service';
import type { CreateBranchDto } from './dto/create-branch.dto';
import type { UpdateBranchDto } from './dto/update-branch.dto';

/** Columnas de la respuesta: ver Branch en shared. Nunca clinic_id. */
const branchColumns = {
  id: branches.id,
  name: branches.name,
  address: branches.address,
  commune: branches.commune,
  city: branches.city,
  phone: branches.phone,
  isMain: branches.isMain,
  isActive: branches.isActive,
  createdAt: branches.createdAt,
  updatedAt: branches.updatedAt,
};

/** Campos que PATCH puede cambiar (coinciden con el GRANT UPDATE por columna de 0009) */
const EDITABLE_FIELDS = [
  'name', 'address', 'commune', 'city', 'phone',
] as const satisfies readonly (keyof UpdateBranchDto)[];

const MEMBER_NOT_FOUND = 'Miembro no encontrado';
const MAIN_NOT_ARCHIVABLE = 'La sucursal principal no se puede archivar';

@Injectable()
export class BranchesService {
  constructor(private readonly db: DatabaseService) {}

  /** Accesibles y activas según el rol; con all=true (solo admin), todas las de la clínica */
  async list(ctx: AuthUser, all: boolean) {
    if (all && ctx.role !== 'admin') throw new ForbiddenException();
    return this.db.withClinic(ctx, (tx) =>
      tx
        .select(branchColumns)
        .from(branches)
        .where(all ? eq(branches.clinicId, ctx.clinicId) : accessibleTo(ctx))
        .orderBy(...branchOrder()),
    );
  }

  async create(ctx: AuthUser, dto: CreateBranchDto) {
    return this.db.withClinic(ctx, async (tx) => {
      const [row] = await tx
        .insert(branches)
        .values({ ...this.pickEditable(dto), name: dto.name, clinicId: ctx.clinicId })
        .returning(branchColumns);
      return row;
    });
  }

  async update(ctx: AuthUser, id: string, dto: UpdateBranchDto) {
    const changes = this.pickEditable(dto);
    if (Object.keys(changes).length === 0) {
      throw new BadRequestException('No hay campos para actualizar');
    }
    return this.db.withClinic(ctx, async (tx) => {
      const [row] = await tx
        .update(branches)
        .set(changes)
        .where(and(eq(branches.id, id), eq(branches.clinicId, ctx.clinicId)))
        .returning(branchColumns);
      if (!row) throw new NotFoundException(BRANCH_NOT_FOUND);
      return row;
    });
  }

  /**
   * Archiva (false) o desarchiva (true). Idempotente: si ya está en ese estado no
   * escribe (no mueve updated_at). La principal no se archiva: 409.
   */
  async setActive(ctx: AuthUser, id: string, isActive: boolean) {
    return this.db.withClinic(ctx, async (tx) => {
      const current = await this.findById(tx, ctx, id);
      if (!current) throw new NotFoundException(BRANCH_NOT_FOUND);
      // is_main no cambia desde la app (sin GRANT): leerlo antes no abre una carrera.
      // El CHECK branches_principal_activa queda como red final.
      if (!isActive && current.isMain) throw new ConflictException(MAIN_NOT_ARCHIVABLE);

      const [updated] = await tx
        .update(branches)
        .set({ isActive })
        .where(and(
          eq(branches.id, id),
          eq(branches.clinicId, ctx.clinicId),
          eq(branches.isActive, !isActive),
        ))
        .returning(branchColumns);
      return updated ?? this.findById(tx, ctx, id);
    });
  }

  /**
   * Reemplaza las sucursales ACTIVAS asignadas a un miembro, en una transacción.
   * Las asignaciones a sucursales archivadas no se tocan: vuelven a regir si la
   * sucursal se desarchiva. Todo se valida antes de escribir.
   * Devuelve las sucursales activas asignadas (explícitas: si el miembro es admin,
   * accede a todas aunque aquí salga una lista menor).
   */
  async setMemberBranches(
    ctx: AuthUser, userId: string, branchIds: string[],
  ): Promise<SessionBranch[]> {
    return this.db.withClinic(ctx, async (tx) => {
      // Serializa dos PUT al mismo miembro: el segundo espera aquí y sus sentencias
      // siguientes ya ven lo que confirmó el primero (READ COMMITTED). NO KEY UPDATE
      // basta para eso y no bloquea las FKs que apuntan al miembro (p. ej. alta de pacientes).
      const [member] = await tx
        .select({ userId: clinicMembers.userId })
        .from(clinicMembers)
        .where(and(eq(clinicMembers.clinicId, ctx.clinicId), eq(clinicMembers.userId, userId)))
        .for('no key update');
      if (!member) throw new NotFoundException(MEMBER_NOT_FOUND);

      if (branchIds.length > 0) {
        const found = await tx
          .select({ id: branches.id })
          .from(branches)
          .where(and(
            eq(branches.clinicId, ctx.clinicId),
            eq(branches.isActive, true),
            inArray(branches.id, branchIds),
          ));
        // El DTO garantiza que no hay ids repetidos
        if (found.length !== branchIds.length) throw new NotFoundException(BRANCH_NOT_FOUND);
      }

      await tx.delete(memberBranches).where(and(
        eq(memberBranches.clinicId, ctx.clinicId),
        eq(memberBranches.userId, userId),
        branchIds.length > 0 ? notInArray(memberBranches.branchId, branchIds) : undefined,
        sql`EXISTS (
          SELECT 1 FROM ${branches}
          WHERE ${branches.clinicId} = ${memberBranches.clinicId}
            AND ${branches.id} = ${memberBranches.branchId}
            AND ${branches.isActive}
        )`,
      ));
      if (branchIds.length > 0) {
        await tx
          .insert(memberBranches)
          .values(branchIds.map((branchId) => ({ clinicId: ctx.clinicId, userId, branchId })))
          .onConflictDoNothing();
      }

      return tx
        .select({ id: branches.id, name: branches.name, isMain: branches.isMain })
        .from(branches)
        .where(and(
          eq(branches.clinicId, ctx.clinicId),
          eq(branches.isActive, true),
          assignedTo(userId),
        ))
        .orderBy(...branchOrder());
    });
  }

  // -------------------------------------------------------------------------

  private async findById(tx: Tx, ctx: AuthUser, id: string) {
    const [row] = await tx
      .select(branchColumns)
      .from(branches)
      .where(and(eq(branches.id, id), eq(branches.clinicId, ctx.clinicId)))
      .limit(1);
    return row;
  }

  /** Solo los campos editables presentes en el DTO (undefined = no se toca; null = vaciar) */
  private pickEditable(dto: CreateBranchDto | UpdateBranchDto) {
    const out: Partial<Pick<typeof branches.$inferInsert, (typeof EDITABLE_FIELDS)[number]>> = {};
    for (const key of EDITABLE_FIELDS) {
      const value = dto[key];
      if (value !== undefined) (out as Record<string, unknown>)[key] = value;
    }
    return out;
  }
}
