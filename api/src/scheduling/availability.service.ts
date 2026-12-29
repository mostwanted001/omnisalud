import { Injectable, NotFoundException } from '@nestjs/common';
import { and, eq } from 'drizzle-orm';
import {
  AVAILABILITY_MAX_RANGE_DAYS, computeAvailability, localDaysToInterval, type AvailabilityResponse,
} from '../../../shared/src/scheduling';
import type { AuthUser } from '../auth/auth.types';
import { BranchAccessService } from '../branches/branch-access.service';
import { DatabaseService } from '../db/database.service';
import { chairs, professionalSchedules, scheduleBlocks } from '../db/schema';
import { PROFESSIONAL_NOT_FOUND } from '../pricing/price-list-access';
import type { AvailabilityQueryDto } from './dto/availability-query.dto';
import { blocksTouching } from './schedule-blocks.service';
import { assertDayRange, clinicTimeZone, findProfessional } from './scheduling-access';
import { toLocalTimes } from './schedules.service';

/** Franjas libres de un profesional: horario menos bloqueos. No resta las citas (GET /appointments). */
@Injectable()
export class AvailabilityService {
  constructor(
    private readonly db: DatabaseService,
    private readonly branchAccess: BranchAccessService,
  ) {}

  /**
   * 404 si no es miembro de la clínica. Si lo es pero ya no atiende ahí (inactivo, cambió de
   * rol o perdió la sucursal), lista vacía aunque conserve horarios.
   */
  async find(ctx: AuthUser, query: AvailabilityQueryDto): Promise<AvailabilityResponse> {
    const { branchId, professionalId, from, to } = query;
    assertDayRange(from, to, AVAILABILITY_MAX_RANGE_DAYS);
    return this.db.withClinic(ctx, async (tx) => {
      await this.branchAccess.assertBranchAccess(ctx, branchId, tx);
      const professional = await findProfessional(tx, ctx, professionalId, branchId);
      if (!professional) throw new NotFoundException(PROFESSIONAL_NOT_FOUND);
      const timezone = await clinicTimeZone(tx, ctx);
      if (!professional.canAttend || !professional.hasBranch) return { timezone, windows: [] };

      const hours = await tx
        .select({
          weekday: professionalSchedules.weekday,
          startTime: professionalSchedules.startTime,
          endTime: professionalSchedules.endTime,
          slotMinutes: professionalSchedules.slotMinutes,
        })
        .from(professionalSchedules)
        .where(and(
          eq(professionalSchedules.clinicId, ctx.clinicId),
          eq(professionalSchedules.branchId, branchId),
          eq(professionalSchedules.professionalId, professionalId),
          eq(professionalSchedules.isActive, true),
        ));
      const blocks = await tx
        .select({
          startsAt: scheduleBlocks.startsAt,
          endsAt: scheduleBlocks.endsAt,
          professionalId: scheduleBlocks.professionalId,
          chairId: scheduleBlocks.chairId,
        })
        .from(scheduleBlocks)
        .where(blocksTouching(ctx, branchId, localDaysToInterval(from, to, timezone)));
      const activeChairs = await tx
        .select({ id: chairs.id })
        .from(chairs)
        .where(and(
          eq(chairs.clinicId, ctx.clinicId), eq(chairs.branchId, branchId), eq(chairs.isActive, true),
        ));

      const windows = computeAvailability({
        professionalId,
        hours: hours.map(toLocalTimes),
        blocks: blocks.map(({ startsAt, endsAt, ...scope }) => ({
          ...scope, start: startsAt.getTime(), end: endsAt.getTime(),
        })),
        activeChairIds: activeChairs.map((c) => c.id),
        from, to, timeZone: timezone,
      });
      return {
        timezone,
        windows: windows.map(({ start, end, slotMinutes }) => ({
          startsAt: new Date(start).toISOString(), endsAt: new Date(end).toISOString(), slotMinutes,
        })),
      };
    });
  }
}
