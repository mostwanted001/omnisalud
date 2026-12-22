/**
 * Única definición de qué aranceles ve y edita cada rol. La usan todas las rutas de
 * aranceles, sus ítems y GET /prices/effective.
 *
 *              ve                              edita
 * admin        todos                           todos
 * reception    todos                           ninguno (@Roles)
 * dentist      los de la clínica y los suyos   solo los suyos
 * assistant    solo los de la clínica          ninguno (@Roles)
 *
 * Lo que no se ve responde 404, igual que lo inexistente; lo que se ve pero no se puede
 * editar, 403.
 */
import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { and, eq, inArray, isNull, or, type SQL } from 'drizzle-orm';
import type { AuthUser } from '../auth/auth.types';
import type { Tx } from '../db/database.service';
import { clinicMembers, priceLists } from '../db/schema';

export const PRICE_LIST_NOT_FOUND = 'Arancel no encontrado';
export const PROFESSIONAL_NOT_FOUND = 'Profesional no encontrado';

/** Columnas de la respuesta: ver PriceList en shared. Nunca clinic_id. */
export const priceListColumns = {
  id: priceLists.id,
  name: priceLists.name,
  professionalId: priceLists.professionalId,
  isDefault: priceLists.isDefault,
  validFrom: priceLists.validFrom,
  validTo: priceLists.validTo,
  vrValueClp: priceLists.vrValueClp,
  isActive: priceLists.isActive,
  createdAt: priceLists.createdAt,
  updatedAt: priceLists.updatedAt,
};

/** Condición sobre price_lists. clinic_id explícito además de RLS (defensa en profundidad). */
export function visibleTo(ctx: AuthUser): SQL {
  const ofClinic = eq(priceLists.clinicId, ctx.clinicId);
  switch (ctx.role) {
    case 'admin':
    case 'reception':
      return ofClinic;
    case 'dentist':
      return and(
        ofClinic,
        or(isNull(priceLists.professionalId), eq(priceLists.professionalId, ctx.userId)),
      )!;
    default: // assistant, y cualquier rol futuro: lo más restrictivo
      return and(ofClinic, isNull(priceLists.professionalId))!;
  }
}

/** 404 si el rol no puede consultar los aranceles de ese profesional. No toca la base. */
export function assertProfessionalVisible(ctx: AuthUser, professionalId: string): void {
  const visible =
    ctx.role === 'admin' || ctx.role === 'reception' ||
    (ctx.role === 'dentist' && professionalId === ctx.userId);
  if (!visible) throw new NotFoundException(PROFESSIONAL_NOT_FOUND);
}

/** 404 si no es un miembro activo de la clínica con rol dentist o admin */
export async function assertActiveProfessional(tx: Tx, ctx: AuthUser, professionalId: string): Promise<void> {
  const rows = await tx
    .select({ userId: clinicMembers.userId })
    .from(clinicMembers)
    .where(and(
      eq(clinicMembers.clinicId, ctx.clinicId),
      eq(clinicMembers.userId, professionalId),
      eq(clinicMembers.isActive, true),
      inArray(clinicMembers.role, ['dentist', 'admin']),
    ))
    .limit(1);
  if (rows.length === 0) throw new NotFoundException(PROFESSIONAL_NOT_FOUND);
}

/** El arancel, o 404 si no existe, es de otra clínica o el rol no lo ve */
export async function findVisiblePriceList(tx: Tx, ctx: AuthUser, id: string) {
  const [row] = await tx
    .select(priceListColumns)
    .from(priceLists)
    .where(and(eq(priceLists.id, id), visibleTo(ctx)))
    .limit(1);
  if (!row) throw new NotFoundException(PRICE_LIST_NOT_FOUND);
  return row;
}

/**
 * El arancel, bloqueado hasta el fin de la transacción, para editarlo a él o a sus ítems.
 * 404 si no se ve; 403 si se ve pero no se puede editar.
 *
 * El bloqueo serializa las ediciones de un mismo arancel: sin él, quitar el V.R. y agregar
 * un ítem por V.R. a la vez pasarían ambas validaciones. Quien espera relee la fila ya
 * confirmada (READ COMMITTED). NO KEY UPDATE no bloquea las FKs que apuntan al arancel.
 */
export async function lockEditablePriceList(tx: Tx, ctx: AuthUser, id: string) {
  const [row] = await tx
    .select(priceListColumns)
    .from(priceLists)
    .where(and(eq(priceLists.id, id), visibleTo(ctx)))
    .for('no key update');
  if (!row) throw new NotFoundException(PRICE_LIST_NOT_FOUND);
  const editable =
    ctx.role === 'admin' || (ctx.role === 'dentist' && row.professionalId === ctx.userId);
  if (!editable) throw new ForbiddenException();
  return row;
}
