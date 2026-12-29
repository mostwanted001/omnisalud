import {
  BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException,
} from '@nestjs/common';
import { and, asc, eq, gt, lt, type SQL } from 'drizzle-orm';
import { APPOINTMENT_MAX_HOURS, APPOINTMENTS_MAX_RANGE_DAYS } from '../../../shared/src/appointments';
import { localDaysToInterval } from '../../../shared/src/scheduling';
import type { AuthUser } from '../auth/auth.types';
import { accessibleTo, BranchAccessService } from '../branches/branch-access.service';
import { isExclusionViolation } from '../common/pg-errors';
import { DatabaseService, type Tx } from '../db/database.service';
import {
  appointments, APPOINTMENTS_CHAIR_NO_OVERLAP, APPOINTMENTS_PROFESSIONAL_NO_OVERLAP, branches, chairs,
  patients, users,
} from '../db/schema';
import { CHAIR_NOT_FOUND } from '../scheduling/chairs.service';
import {
  assertDayRange, assertProfessionalInBranch, clinicTimeZone, lockMember,
} from '../scheduling/scheduling-access';
import type {
  ChangeAppointmentStatusDto, CreateAppointmentDto, ListAppointmentsQueryDto, UpdateAppointmentDto,
} from './dto/appointment.dto';

/** Columnas de la respuesta: ver Appointment en shared. Nunca clinic_id ni created_by. */
const appointmentColumns = {
  id: appointments.id,
  branchId: appointments.branchId,
  patient: {
    id: patients.id,
    firstName: patients.firstName,
    lastName: patients.lastName,
    socialName: patients.socialName,
  },
  professional: { id: users.id, fullName: users.fullName },
  chairId: appointments.chairId,
  startsAt: appointments.startsAt,
  endsAt: appointments.endsAt,
  status: appointments.status,
  cancellationReason: appointments.cancellationReason,
  channel: appointments.channel,
  notes: appointments.notes,
  createdAt: appointments.createdAt,
  updatedAt: appointments.updatedAt,
};

const APPOINTMENT_NOT_FOUND = 'Cita no encontrada';
const PATIENT_NOT_FOUND = 'Paciente no encontrado';
const PATIENT_ARCHIVED = 'El paciente está archivado';
const TIMES_ORDER = 'endsAt debe ser posterior a startsAt';
const TOO_LONG = `Una cita no puede durar más de ${APPOINTMENT_MAX_HOURS} horas`;
const CHAIR_REQUIRED = 'Indica chairId: la sucursal tiene más de un sillón activo';
const REASON_REQUIRED = 'cancellationReason es obligatorio al cancelar';
const REASON_NOT_ALLOWED = 'cancellationReason solo se admite al cancelar';
const CANCELLED_IS_FIXED = 'La cita está cancelada: no se puede mover';
const PROFESSIONAL_BUSY = 'El profesional ya tiene una cita en ese horario';
const CHAIR_BUSY = 'El sillón ya tiene una cita en ese horario';
const HOUR_MS = 3_600_000;

/**
 * Citas. La única regla dura de horario es el no traslape: caer fuera del horario del
 * profesional o sobre un bloqueo se permite, y lo advierte la interfaz.
 * Escribir: admin y reception, cualquiera de sus sucursales; dentist, solo las suyas.
 */
@Injectable()
export class AppointmentsService {
  constructor(
    private readonly db: DatabaseService,
    private readonly branchAccess: BranchAccessService,
  ) {}

  /** Las que tocan el rango, canceladas incluidas. Con acceso a la sucursal se ven todas. */
  async list(ctx: AuthUser, { branchId, from, to, professionalId, chairId }: ListAppointmentsQueryDto) {
    assertDayRange(from, to, APPOINTMENTS_MAX_RANGE_DAYS);
    return this.db.withClinic(ctx, async (tx) => {
      await this.branchAccess.assertBranchAccess(ctx, branchId, tx);
      const { start, end } = localDaysToInterval(from, to, await clinicTimeZone(tx, ctx));
      return this.select(tx, and(
        eq(appointments.clinicId, ctx.clinicId),
        eq(appointments.branchId, branchId),
        lt(appointments.startsAt, new Date(end)),
        gt(appointments.endsAt, new Date(start)),
        professionalId ? eq(appointments.professionalId, professionalId) : undefined,
        chairId ? eq(appointments.chairId, chairId) : undefined,
      )!);
    });
  }

  async create(ctx: AuthUser, dto: CreateAppointmentDto) {
    const { branchId, patientId, professionalId, channel, notes } = dto;
    this.assertOwn(ctx, professionalId);
    const startsAt = new Date(dto.startsAt);
    const endsAt = new Date(dto.endsAt);
    this.assertTimes(startsAt, endsAt);

    return this.write(ctx, async (tx) => {
      await this.branchAccess.assertBranchAccess(ctx, branchId, tx);
      await this.assertPatient(tx, ctx, patientId);
      await lockMember(tx, ctx, professionalId);
      await assertProfessionalInBranch(tx, ctx, professionalId, branchId);
      const chairId = dto.chairId ?? (await this.onlyChair(tx, ctx, branchId));
      await this.lockActiveChair(tx, ctx, branchId, chairId);
      const [{ id }] = await tx
        .insert(appointments)
        .values({
          clinicId: ctx.clinicId, branchId, patientId, professionalId, chairId, startsAt, endsAt, channel,
          notes, createdBy: ctx.userId,
        })
        .returning({ id: appointments.id });
      return this.findById(tx, ctx, id);
    });
  }

  /**
   * Mueve o edita. Valida el estado RESULTANTE (lo guardado más los cambios). El profesional y
   * el sillón solo se comprueban si cambian: una cita de un sillón ya archivado se puede correr.
   */
  async update(ctx: AuthUser, id: string, dto: UpdateAppointmentDto) {
    // Coinciden con el GRANT UPDATE por columna de 0015; drizzle omite los undefined
    const changes = {
      professionalId: dto.professionalId,
      chairId: dto.chairId,
      startsAt: dto.startsAt === undefined ? undefined : new Date(dto.startsAt),
      endsAt: dto.endsAt === undefined ? undefined : new Date(dto.endsAt),
      notes: dto.notes,
    };
    if (Object.values(changes).every((v) => v === undefined)) {
      throw new BadRequestException('No hay campos para actualizar');
    }
    return this.write(ctx, async (tx) => {
      const current = await this.findForWrite(tx, ctx, id);
      const next = {
        professionalId: changes.professionalId ?? current.professionalId,
        chairId: changes.chairId ?? current.chairId,
        startsAt: changes.startsAt ?? current.startsAt,
        endsAt: changes.endsAt ?? current.endsAt,
      };
      this.assertOwn(ctx, next.professionalId);
      this.assertTimes(next.startsAt, next.endsAt);
      const newProfessional = next.professionalId !== current.professionalId;
      const newChair = next.chairId !== current.chairId;
      const moved = newProfessional || newChair
        || next.startsAt.getTime() !== current.startsAt.getTime()
        || next.endsAt.getTime() !== current.endsAt.getTime();
      if (moved && current.status === 'cancelled') throw new ConflictException(CANCELLED_IS_FIXED);

      await lockMember(tx, ctx, next.professionalId);
      if (newProfessional) await assertProfessionalInBranch(tx, ctx, next.professionalId, current.branchId);
      if (newChair) await this.lockActiveChair(tx, ctx, current.branchId, next.chairId);
      else await this.lockChair(tx, ctx, current.branchId, next.chairId);
      return this.save(tx, ctx, id, changes);
    });
  }

  /**
   * Cambia el estado. Cualquier transición vale, para poder corregir errores; volver de
   * cancelled revalida el traslape. Si nada cambia no escribe. El historial lo llenan los
   * triggers appointments_log_* (0015).
   */
  async changeStatus(ctx: AuthUser, id: string, dto: ChangeAppointmentStatusDto) {
    const { status } = dto;
    const cancellationReason = dto.cancellationReason ?? null;
    if (status === 'cancelled' && !cancellationReason) throw new BadRequestException(REASON_REQUIRED);
    if (status !== 'cancelled' && cancellationReason) throw new BadRequestException(REASON_NOT_ALLOWED);

    return this.write(ctx, async (tx) => {
      const current = await this.findForWrite(tx, ctx, id);
      const channel = dto.channel ?? current.channel;
      if (
        current.status === status && current.cancellationReason === cancellationReason
        && current.channel === channel
      ) {
        return this.findById(tx, ctx, id);
      }
      await lockMember(tx, ctx, current.professionalId);
      await this.lockChair(tx, ctx, current.branchId, current.chairId);
      return this.save(tx, ctx, id, { status, cancellationReason, channel });
    });
  }

  // -------------------------------------------------------------------------

  /** Un dentist solo trabaja con citas suyas */
  private assertOwn(ctx: AuthUser, professionalId: string): void {
    if (ctx.role === 'dentist' && professionalId !== ctx.userId) throw new ForbiddenException();
  }

  private assertTimes(startsAt: Date, endsAt: Date): void {
    const duration = endsAt.getTime() - startsAt.getTime();
    if (duration <= 0) throw new BadRequestException(TIMES_ORDER);
    if (duration > APPOINTMENT_MAX_HOURS * HOUR_MS) throw new BadRequestException(TOO_LONG);
  }

  /** Traslape → 409, sin decir con qué cita */
  private async write<T>(ctx: AuthUser, fn: (tx: Tx) => Promise<T>): Promise<T> {
    try {
      return await this.db.withClinic(ctx, fn);
    } catch (err) {
      if (isExclusionViolation(err, APPOINTMENTS_PROFESSIONAL_NO_OVERLAP)) {
        throw new ConflictException(PROFESSIONAL_BUSY);
      }
      if (isExclusionViolation(err, APPOINTMENTS_CHAIR_NO_OVERLAP)) throw new ConflictException(CHAIR_BUSY);
      throw err;
    }
  }

  private select(tx: Tx, where: SQL) {
    return tx
      .select(appointmentColumns)
      .from(appointments)
      .innerJoin(patients, eq(patients.id, appointments.patientId))
      .innerJoin(users, eq(users.id, appointments.professionalId))
      .where(where)
      .orderBy(asc(appointments.startsAt), asc(appointments.id));
  }

  /** Para responder tras escribir: el acceso ya está comprobado */
  private async findById(tx: Tx, ctx: AuthUser, id: string) {
    const [row] = await this.select(
      tx, and(eq(appointments.id, id), eq(appointments.clinicId, ctx.clinicId))!,
    );
    return row;
  }

  /**
   * La cita, bloqueada hasta el fin de la transacción. 404 si no existe o su sucursal no es
   * accesible; 403 si es de otro profesional y quien escribe es dentist (la ve en la agenda).
   *
   * Orden de bloqueo de toda escritura: cita → profesional → sillón. Sin él, dos escrituras
   * simultáneas pueden esperarse mutuamente en las constraints de exclusión y terminar en un
   * deadlock (500) en vez de un 409. También al cambiar solo el estado: reescribe la fila en
   * esos índices.
   */
  private async findForWrite(tx: Tx, ctx: AuthUser, id: string) {
    const [row] = await tx
      .select({
        branchId: appointments.branchId,
        professionalId: appointments.professionalId,
        chairId: appointments.chairId,
        startsAt: appointments.startsAt,
        endsAt: appointments.endsAt,
        status: appointments.status,
        cancellationReason: appointments.cancellationReason,
        channel: appointments.channel,
      })
      .from(appointments)
      .innerJoin(branches, eq(branches.id, appointments.branchId))
      .where(and(eq(appointments.id, id), eq(appointments.clinicId, ctx.clinicId), accessibleTo(ctx)))
      .for('no key update', { of: appointments });
    if (!row) throw new NotFoundException(APPOINTMENT_NOT_FOUND);
    this.assertOwn(ctx, row.professionalId);
    return row;
  }

  private async save(tx: Tx, ctx: AuthUser, id: string, changes: Partial<typeof appointments.$inferInsert>) {
    await tx
      .update(appointments)
      .set(changes)
      .where(and(eq(appointments.id, id), eq(appointments.clinicId, ctx.clinicId)));
    return this.findById(tx, ctx, id);
  }

  private async assertPatient(tx: Tx, ctx: AuthUser, patientId: string): Promise<void> {
    const [patient] = await tx
      .select({ isActive: patients.isActive })
      .from(patients)
      .where(and(eq(patients.id, patientId), eq(patients.clinicId, ctx.clinicId)))
      .limit(1);
    if (!patient) throw new NotFoundException(PATIENT_NOT_FOUND);
    if (!patient.isActive) throw new ConflictException(PATIENT_ARCHIVED);
  }

  /** El único sillón activo de la sucursal, o 400 si hay que elegir */
  private async onlyChair(tx: Tx, ctx: AuthUser, branchId: string): Promise<string> {
    const rows = await tx
      .select({ id: chairs.id })
      .from(chairs)
      .where(and(eq(chairs.clinicId, ctx.clinicId), eq(chairs.branchId, branchId), eq(chairs.isActive, true)))
      .limit(2);
    if (rows.length !== 1) throw new BadRequestException(CHAIR_REQUIRED);
    return rows[0].id;
  }

  /** Bloquea el sillón (ver findForWrite) y devuelve si está activo; undefined si no existe ahí */
  private async lockChair(tx: Tx, ctx: AuthUser, branchId: string, chairId: string) {
    const [chair] = await tx
      .select({ isActive: chairs.isActive })
      .from(chairs)
      .where(and(eq(chairs.id, chairId), eq(chairs.clinicId, ctx.clinicId), eq(chairs.branchId, branchId)))
      .for('no key update');
    return chair;
  }

  private async lockActiveChair(tx: Tx, ctx: AuthUser, branchId: string, chairId: string): Promise<void> {
    const chair = await this.lockChair(tx, ctx, branchId, chairId);
    if (!chair?.isActive) throw new NotFoundException(CHAIR_NOT_FOUND);
  }
}
