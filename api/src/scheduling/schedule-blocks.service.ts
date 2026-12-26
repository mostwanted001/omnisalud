import {
  BadRequestException, ForbiddenException, Injectable, NotFoundException,
} from '@nestjs/common';
import { and, asc, eq, gt, isNull, lt, or, type SQL } from 'drizzle-orm';
import {
  BLOCK_MAX_DAYS, BLOCKS_MAX_RANGE_DAYS, localDaysToInterval, type Interval,
} from '../../../shared/src/scheduling';
import type { AuthUser } from '../auth/auth.types';
import { accessibleTo, BranchAccessService } from '../branches/branch-access.service';
import { DatabaseService, type Tx } from '../db/database.service';
import { branches, chairs, scheduleBlocks } from '../db/schema';
import { CHAIR_NOT_FOUND } from './chairs.service';
import type { CreateScheduleBlockDto, ListScheduleBlocksQueryDto } from './dto/schedule-block.dto';
import { assertDayRange, assertProfessionalInBranch, clinicTimeZone } from './scheduling-access';

/** Columnas de la respuesta: ver ScheduleBlock en shared. Nunca clinic_id ni created_by. */
const blockColumns = {
  id: scheduleBlocks.id,
  branchId: scheduleBlocks.branchId,
  startsAt: scheduleBlocks.startsAt,
  endsAt: scheduleBlocks.endsAt,
  reason: scheduleBlocks.reason,
  professionalId: scheduleBlocks.professionalId,
  chairId: scheduleBlocks.chairId,
  createdAt: scheduleBlocks.createdAt,
};

const BLOCK_NOT_FOUND = 'Bloqueo no encontrado';
const BLOCK_ORDER = 'endsAt debe ser posterior a startsAt';
const BLOCK_TOO_LONG = `Un bloqueo no puede superar ${BLOCK_MAX_DAYS} días`;
const ONE_SCOPE = 'Indica professionalId o chairId, no ambos';
const DAY_MS = 86_400_000;

/** Condición: bloqueos de la sucursal que tocan el intervalo (el final es exclusivo) */
export const blocksTouching = (ctx: AuthUser, branchId: string, { start, end }: Interval): SQL =>
  and(
    eq(scheduleBlocks.clinicId, ctx.clinicId),
    eq(scheduleBlocks.branchId, branchId),
    lt(scheduleBlocks.startsAt, new Date(end)),
    gt(scheduleBlocks.endsAt, new Date(start)),
  )!;

/**
 * El motivo del bloqueo de un profesional puede ser un dato de salud suyo: solo lo ven él y
 * el admin. Los demás ven las horas bloqueadas, sin el motivo.
 */
function hideReason<T extends { reason: string; professionalId: string | null }>(ctx: AuthUser, block: T) {
  const visible =
    block.professionalId === null || ctx.role === 'admin' || block.professionalId === ctx.userId;
  return { ...block, reason: visible ? block.reason : null };
}

@Injectable()
export class ScheduleBlocksService {
  constructor(
    private readonly db: DatabaseService,
    private readonly branchAccess: BranchAccessService,
  ) {}

  /**
   * Con professionalId: los suyos, los de toda la sucursal y los de sillones (que también
   * pueden afectarlo). Solo quita los de otros profesionales.
   */
  async list(ctx: AuthUser, { branchId, from, to, professionalId }: ListScheduleBlocksQueryDto) {
    assertDayRange(from, to, BLOCKS_MAX_RANGE_DAYS);
    return this.db.withClinic(ctx, async (tx) => {
      await this.branchAccess.assertBranchAccess(ctx, branchId, tx);
      const range = localDaysToInterval(from, to, await clinicTimeZone(tx, ctx));
      const rows = await tx
        .select(blockColumns)
        .from(scheduleBlocks)
        .where(and(
          blocksTouching(ctx, branchId, range),
          professionalId
            ? or(isNull(scheduleBlocks.professionalId), eq(scheduleBlocks.professionalId, professionalId))
            : undefined,
        ))
        .orderBy(asc(scheduleBlocks.startsAt), asc(scheduleBlocks.id));
      return rows.map((row) => hideReason(ctx, row));
    });
  }

  /** Un dentist solo crea bloqueos suyos: su professionalId del body se ignora */
  async create(ctx: AuthUser, dto: CreateScheduleBlockDto) {
    const { branchId, reason } = dto;
    const chairId = dto.chairId ?? null;
    const isDentist = ctx.role === 'dentist';
    if (isDentist && chairId) throw new ForbiddenException();
    const professionalId = isDentist ? ctx.userId : (dto.professionalId ?? null);
    if (professionalId && chairId) throw new BadRequestException(ONE_SCOPE);

    const startsAt = new Date(dto.startsAt);
    const endsAt = new Date(dto.endsAt);
    const duration = endsAt.getTime() - startsAt.getTime();
    if (duration <= 0) throw new BadRequestException(BLOCK_ORDER);
    if (duration > BLOCK_MAX_DAYS * DAY_MS) throw new BadRequestException(BLOCK_TOO_LONG);

    return this.db.withClinic(ctx, async (tx) => {
      await this.branchAccess.assertBranchAccess(ctx, branchId, tx);
      if (professionalId && !isDentist) {
        await assertProfessionalInBranch(tx, ctx, professionalId, branchId);
      }
      if (chairId) await this.assertActiveChair(tx, ctx, branchId, chairId);
      const [row] = await tx
        .insert(scheduleBlocks)
        .values({
          clinicId: ctx.clinicId, branchId, startsAt, endsAt, reason, professionalId, chairId,
          createdBy: ctx.userId,
        })
        .returning(blockColumns);
      return hideReason(ctx, row);
    });
  }

  /**
   * Admin: cualquiera. Dentist: solo los suyos que creó él mismo; los que le puso un admin no
   * (403, porque sí los ve). El trigger schedule_blocks_log_deletion registra quién lo quitó.
   */
  async remove(ctx: AuthUser, id: string): Promise<void> {
    await this.db.withClinic(ctx, async (tx) => {
      const [block] = await tx
        .select({ professionalId: scheduleBlocks.professionalId, createdBy: scheduleBlocks.createdBy })
        .from(scheduleBlocks)
        .innerJoin(branches, eq(branches.id, scheduleBlocks.branchId))
        .where(and(
          eq(scheduleBlocks.id, id), eq(scheduleBlocks.clinicId, ctx.clinicId), accessibleTo(ctx),
        ))
        .limit(1);
      if (!block) throw new NotFoundException(BLOCK_NOT_FOUND);

      const isOwn = block.createdBy === ctx.userId && block.professionalId === ctx.userId;
      if (ctx.role !== 'admin' && !isOwn) throw new ForbiddenException();

      const deleted = await tx
        .delete(scheduleBlocks)
        .where(and(eq(scheduleBlocks.id, id), eq(scheduleBlocks.clinicId, ctx.clinicId)))
        .returning({ id: scheduleBlocks.id });
      // Otra solicitud lo quitó entre la lectura y el DELETE
      if (deleted.length === 0) throw new NotFoundException(BLOCK_NOT_FOUND);
    });
  }

  private async assertActiveChair(tx: Tx, ctx: AuthUser, branchId: string, chairId: string): Promise<void> {
    const rows = await tx
      .select({ id: chairs.id })
      .from(chairs)
      .where(and(
        eq(chairs.id, chairId),
        eq(chairs.clinicId, ctx.clinicId),
        eq(chairs.branchId, branchId),
        eq(chairs.isActive, true),
      ))
      .limit(1);
    if (rows.length === 0) throw new NotFoundException(CHAIR_NOT_FOUND);
  }
}
