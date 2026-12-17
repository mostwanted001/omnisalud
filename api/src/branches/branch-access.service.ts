import { Injectable, NotFoundException } from '@nestjs/common';
import { and, asc, desc, eq, sql, type SQL } from 'drizzle-orm';
import type { SessionBranch } from '../../../shared/src/branches';
import type { AuthUser } from '../auth/auth.types';
import { DatabaseService, type Tx } from '../db/database.service';
import { branches, memberBranches } from '../db/schema';

export const BRANCH_NOT_FOUND = 'Sucursal no encontrada';

/** Orden único de las sucursales: principal primero, luego nombre (id desempata) */
export const branchOrder = () => [desc(branches.isMain), asc(branches.name), asc(branches.id)];

/** Condición sobre branches: el usuario la tiene asignada */
export const assignedTo = (userId: string): SQL => sql`EXISTS (
  SELECT 1 FROM ${memberBranches}
  WHERE ${memberBranches.clinicId} = ${branches.clinicId}
    AND ${memberBranches.branchId} = ${branches.id}
    AND ${memberBranches.userId} = ${userId}
)`;

/**
 * Única definición de "sucursal accesible": admin, toda sucursal activa de su
 * clínica; los demás roles, solo las activas que tienen asignadas. La usan
 * GET /branches, /auth/me, login y assertBranchAccess.
 * clinic_id explícito además de RLS (defensa en profundidad).
 */
export const accessibleTo = (ctx: AuthUser): SQL =>
  and(
    eq(branches.clinicId, ctx.clinicId),
    eq(branches.isActive, true),
    ctx.role === 'admin' ? undefined : assignedTo(ctx.userId),
  )!;

@Injectable()
export class BranchAccessService {
  constructor(private readonly db: DatabaseService) {}

  /** Sucursales accesibles en su forma mínima, dentro de una transacción de withClinic */
  listForSession(tx: Tx, ctx: AuthUser): Promise<SessionBranch[]> {
    return tx
      .select({ id: branches.id, name: branches.name, isMain: branches.isMain })
      .from(branches)
      .where(accessibleTo(ctx))
      .orderBy(...branchOrder());
  }

  /**
   * Lanza 404 si ctx no puede usar la sucursal (no existe, es de otra clínica, está
   * archivada o no la tiene asignada: no se distingue el motivo).
   * Si ya hay una transacción de withClinic abierta, pásala en `tx` para no abrir otra.
   * `branchId` debe venir validado como UUID (DTO o ParseUUIDPipe).
   */
  async assertBranchAccess(ctx: AuthUser, branchId: string, tx?: Tx): Promise<void> {
    const find = (t: Tx) =>
      t
        .select({ id: branches.id })
        .from(branches)
        .where(and(eq(branches.id, branchId), accessibleTo(ctx)))
        .limit(1);

    const rows = tx ? await find(tx) : await this.db.withClinic(ctx, find);
    if (rows.length === 0) throw new NotFoundException(BRANCH_NOT_FOUND);
  }
}
