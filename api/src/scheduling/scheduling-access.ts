/**
 * Reglas y consultas que comparten horarios, bloqueos y disponibilidad. Todas reciben la
 * transacción de withClinic. clinic_id explícito además de RLS (defensa en profundidad).
 */
import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { and, eq, sql } from 'drizzle-orm';
import { countDays } from '../../../shared/src/scheduling';
import type { AuthUser, Role } from '../auth/auth.types';
import type { Tx } from '../db/database.service';
import { clinicMembers, clinics, memberBranches, users } from '../db/schema';
import { PROFESSIONAL_NOT_FOUND } from '../pricing/price-list-access';

const PROFESSIONAL_WITHOUT_BRANCH = 'El profesional no tiene acceso a esa sucursal';

/** Roles que atienden pacientes */
const isProfessional = (role: Role): boolean => role === 'dentist' || role === 'admin';

/** Zona horaria (IANA) de la clínica */
export async function clinicTimeZone(tx: Tx, ctx: AuthUser): Promise<string> {
  const [row] = await tx
    .select({ timezone: clinics.timezone })
    .from(clinics)
    .where(eq(clinics.id, ctx.clinicId))
    .limit(1);
  return row.timezone;
}

/** Rango de días de una consulta: en orden y sin pasar del máximo. No toca la base. */
export function assertDayRange(from: string, to: string, maxDays: number): void {
  if (to < from) throw new BadRequestException('to no puede ser anterior a from');
  if (countDays(from, to) > maxDays) {
    throw new BadRequestException(`El rango no puede superar ${maxDays} días`);
  }
}

/**
 * Bloquea la membresía hasta el fin de la transacción. Serializa los cambios de horario de un
 * mismo profesional: sin esto, dos tramos simultáneos que se cruzan pueden esperarse
 * mutuamente en la constraint de exclusión y terminar en un deadlock (500) en vez de un 409.
 * NO KEY UPDATE no bloquea las FKs que apuntan al miembro. Mismo bloqueo que el
 * PUT /members/:userId/branches.
 */
export async function lockMember(tx: Tx, ctx: AuthUser, userId: string): Promise<void> {
  await tx
    .select({ userId: clinicMembers.userId })
    .from(clinicMembers)
    .where(and(eq(clinicMembers.clinicId, ctx.clinicId), eq(clinicMembers.userId, userId)))
    .for('no key update');
}

/**
 * Situación de un miembro como profesional de una sucursal, o undefined si no es miembro de
 * la clínica. `canAttend`: activo y con rol dentist o admin. `hasBranch`: accede a la sucursal
 * (un admin, a todas). No comprueba que la sucursal exista: eso es de assertBranchAccess.
 */
export async function findProfessional(tx: Tx, ctx: AuthUser, userId: string, branchId: string) {
  const [row] = await tx
    .select({
      role: clinicMembers.role,
      isActive: sql<boolean>`${clinicMembers.isActive} AND ${users.isActive}`,
      assigned: sql<boolean>`EXISTS (
        SELECT 1 FROM ${memberBranches}
        WHERE ${memberBranches.clinicId} = ${clinicMembers.clinicId}
          AND ${memberBranches.userId} = ${clinicMembers.userId}
          AND ${memberBranches.branchId} = ${branchId}
      )`,
    })
    .from(clinicMembers)
    .innerJoin(users, eq(users.id, clinicMembers.userId))
    .where(and(eq(clinicMembers.clinicId, ctx.clinicId), eq(clinicMembers.userId, userId)))
    .limit(1);
  if (!row) return undefined;
  return {
    canAttend: row.isActive && isProfessional(row.role),
    hasBranch: row.role === 'admin' || row.assigned,
  };
}

/** 404 si no es un profesional activo de la clínica; 409 si no accede a la sucursal */
export async function assertProfessionalInBranch(
  tx: Tx, ctx: AuthUser, userId: string, branchId: string,
): Promise<void> {
  const professional = await findProfessional(tx, ctx, userId, branchId);
  if (!professional?.canAttend) throw new NotFoundException(PROFESSIONAL_NOT_FOUND);
  if (!professional.hasBranch) throw new ConflictException(PROFESSIONAL_WITHOUT_BRANCH);
}
