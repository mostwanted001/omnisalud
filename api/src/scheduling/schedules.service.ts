import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { and, asc, eq } from 'drizzle-orm';
import { minutesOfDay, SLOT_MINUTES_DEFAULT } from '../../../shared/src/scheduling';
import type { AuthUser } from '../auth/auth.types';
import { accessibleTo, BranchAccessService } from '../branches/branch-access.service';
import { isExclusionViolation } from '../common/pg-errors';
import { DatabaseService, type Tx } from '../db/database.service';
import { branches, PROFESSIONAL_SCHEDULES_NO_OVERLAP, professionalSchedules } from '../db/schema';
import type { CreateScheduleDto, ListSchedulesQueryDto, UpdateScheduleDto } from './dto/schedule.dto';
import { assertProfessionalInBranch, lockMember } from './scheduling-access';

/** Columnas de la respuesta: ver ProfessionalSchedule en shared. Nunca clinic_id. */
const scheduleColumns = {
  id: professionalSchedules.id,
  branchId: professionalSchedules.branchId,
  professionalId: professionalSchedules.professionalId,
  weekday: professionalSchedules.weekday,
  startTime: professionalSchedules.startTime,
  endTime: professionalSchedules.endTime,
  slotMinutes: professionalSchedules.slotMinutes,
  isActive: professionalSchedules.isActive,
  createdAt: professionalSchedules.createdAt,
  updatedAt: professionalSchedules.updatedAt,
};

/** Postgres devuelve time como HH:mm:ss; la API usa HH:mm */
export const toLocalTimes = <T extends { startTime: string; endTime: string }>(row: T): T =>
  ({ ...row, startTime: row.startTime.slice(0, 5), endTime: row.endTime.slice(0, 5) });

const SCHEDULE_NOT_FOUND = 'Horario no encontrado';
const TIMES_ORDER = 'endTime debe ser posterior a startTime';
const SLOT_TOO_LONG = 'slotMinutes no cabe entre startTime y endTime';
const OVERLAP = 'El profesional ya tiene un horario que se cruza con ese en la sucursal';

@Injectable()
export class SchedulesService {
  constructor(
    private readonly db: DatabaseService,
    private readonly branchAccess: BranchAccessService,
  ) {}

  async list(ctx: AuthUser, { branchId, professionalId, archived }: ListSchedulesQueryDto) {
    return this.db.withClinic(ctx, async (tx) => {
      await this.branchAccess.assertBranchAccess(ctx, branchId, tx);
      const rows = await tx
        .select(scheduleColumns)
        .from(professionalSchedules)
        .where(and(
          eq(professionalSchedules.clinicId, ctx.clinicId),
          eq(professionalSchedules.branchId, branchId),
          eq(professionalSchedules.isActive, !archived),
          professionalId ? eq(professionalSchedules.professionalId, professionalId) : undefined,
        ))
        .orderBy(
          asc(professionalSchedules.professionalId), asc(professionalSchedules.weekday),
          asc(professionalSchedules.startTime), asc(professionalSchedules.id),
        );
      return rows.map(toLocalTimes);
    });
  }

  async create(ctx: AuthUser, dto: CreateScheduleDto) {
    const { branchId, professionalId, weekday, startTime, endTime } = dto;
    const slotMinutes = dto.slotMinutes ?? SLOT_MINUTES_DEFAULT;
    this.assertCoherent({ startTime, endTime, slotMinutes });
    return this.write(ctx, async (tx) => {
      await this.branchAccess.assertBranchAccess(ctx, branchId, tx);
      await lockMember(tx, ctx, professionalId);
      await assertProfessionalInBranch(tx, ctx, professionalId, branchId);
      const [row] = await tx
        .insert(professionalSchedules)
        .values({
          clinicId: ctx.clinicId, branchId, professionalId, weekday, startTime, endTime, slotMinutes,
        })
        .returning(scheduleColumns);
      return toLocalTimes(row);
    });
  }

  /** Valida el estado RESULTANTE (lo guardado más los cambios) */
  async update(ctx: AuthUser, id: string, dto: UpdateScheduleDto) {
    // Coinciden con el GRANT UPDATE por columna de 0013; drizzle omite los undefined
    const changes = {
      weekday: dto.weekday, startTime: dto.startTime, endTime: dto.endTime, slotMinutes: dto.slotMinutes,
    };
    if (Object.values(changes).every((v) => v === undefined)) {
      throw new BadRequestException('No hay campos para actualizar');
    }
    return this.write(ctx, async (tx) => {
      const current = await this.findForWrite(tx, ctx, id);
      this.assertCoherent({
        startTime: dto.startTime ?? current.startTime,
        endTime: dto.endTime ?? current.endTime,
        slotMinutes: dto.slotMinutes ?? current.slotMinutes,
      });
      return this.save(tx, ctx, id, changes);
    });
  }

  /**
   * Archiva (false) o desarchiva (true). Idempotente: si ya está en ese estado no escribe.
   * Desarchivar uno que se cruza con otro activo: 409.
   */
  async setActive(ctx: AuthUser, id: string, isActive: boolean) {
    return this.write(ctx, async (tx) => {
      const current = await this.findForWrite(tx, ctx, id);
      if (current.isActive === isActive) return current;
      return this.save(tx, ctx, id, { isActive });
    });
  }

  // -------------------------------------------------------------------------

  private assertCoherent(
    { startTime, endTime, slotMinutes }: { startTime: string; endTime: string; slotMinutes: number },
  ): void {
    const minutes = minutesOfDay(endTime) - minutesOfDay(startTime);
    if (minutes <= 0) throw new BadRequestException(TIMES_ORDER);
    if (minutes < slotMinutes) throw new BadRequestException(SLOT_TOO_LONG);
  }

  /** Cruce con otro tramo activo → 409 genérico */
  private async write<T>(ctx: AuthUser, fn: (tx: Tx) => Promise<T>): Promise<T> {
    try {
      return await this.db.withClinic(ctx, fn);
    } catch (err) {
      if (isExclusionViolation(err, PROFESSIONAL_SCHEDULES_NO_OVERLAP)) throw new ConflictException(OVERLAP);
      throw err;
    }
  }

  /**
   * El horario, con su profesional bloqueado, o 404 (tampoco distingue si la sucursal está
   * archivada o no es accesible). Se lee otra vez tras el bloqueo: pudo cambiar en la espera.
   */
  private async findForWrite(tx: Tx, ctx: AuthUser, id: string) {
    const first = await this.findById(tx, ctx, id);
    await lockMember(tx, ctx, first.professionalId); // professional_id es inmutable
    return this.findById(tx, ctx, id);
  }

  private async findById(tx: Tx, ctx: AuthUser, id: string) {
    const [row] = await tx
      .select(scheduleColumns)
      .from(professionalSchedules)
      .innerJoin(branches, eq(branches.id, professionalSchedules.branchId))
      .where(and(
        eq(professionalSchedules.id, id),
        eq(professionalSchedules.clinicId, ctx.clinicId),
        accessibleTo(ctx),
      ))
      .limit(1);
    if (!row) throw new NotFoundException(SCHEDULE_NOT_FOUND);
    return toLocalTimes(row);
  }

  private async save(
    tx: Tx, ctx: AuthUser, id: string, changes: Partial<typeof professionalSchedules.$inferInsert>,
  ) {
    const [row] = await tx
      .update(professionalSchedules)
      .set(changes)
      .where(and(eq(professionalSchedules.id, id), eq(professionalSchedules.clinicId, ctx.clinicId)))
      .returning(scheduleColumns);
    return toLocalTimes(row);
  }
}
