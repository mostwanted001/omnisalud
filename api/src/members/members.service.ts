import { Injectable } from '@nestjs/common';
import { and, asc, eq } from 'drizzle-orm';
import type { ClinicMember } from '../../../shared/src/scheduling';
import type { AuthUser } from '../auth/auth.types';
import { branchOrder } from '../branches/branch-access.service';
import { DatabaseService } from '../db/database.service';
import { branches, clinicMembers, memberBranches, users } from '../db/schema';

@Injectable()
export class MembersService {
  constructor(private readonly db: DatabaseService) {}

  /**
   * Miembros activos de la clínica con las sucursales activas a las que accede cada uno (un
   * admin, todas). Columnas explícitas: nunca email, teléfono, RUT ni password_hash.
   */
  async list(ctx: AuthUser): Promise<ClinicMember[]> {
    return this.db.withClinic(ctx, async (tx) => {
      const members = await tx
        .select({ userId: clinicMembers.userId, fullName: users.fullName, role: clinicMembers.role })
        .from(clinicMembers)
        .innerJoin(users, eq(users.id, clinicMembers.userId))
        .where(and(
          eq(clinicMembers.clinicId, ctx.clinicId),
          eq(clinicMembers.isActive, true),
          eq(users.isActive, true),
        ))
        .orderBy(asc(users.fullName), asc(clinicMembers.userId));
      const activeBranches = await tx
        .select({ id: branches.id, name: branches.name, isMain: branches.isMain })
        .from(branches)
        .where(and(eq(branches.clinicId, ctx.clinicId), eq(branches.isActive, true)))
        .orderBy(...branchOrder());
      const assignments = await tx
        .select({ userId: memberBranches.userId, branchId: memberBranches.branchId })
        .from(memberBranches)
        .where(eq(memberBranches.clinicId, ctx.clinicId));

      const assigned = new Set(assignments.map((a) => `${a.userId} ${a.branchId}`));
      return members.map((m) => ({
        ...m,
        branches: activeBranches.filter((b) => m.role === 'admin' || assigned.has(`${m.userId} ${b.id}`)),
      }));
    });
  }
}
