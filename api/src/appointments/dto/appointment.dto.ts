import { applyDecorators } from '@nestjs/common';
import { IsIn, IsOptional } from 'class-validator';
import {
  APPOINTMENT_CHANNELS, APPOINTMENT_NOTES_MAX, APPOINTMENT_STATUSES, CANCELLATION_REASONS,
  type AppointmentChannel, type AppointmentStatus, type CancellationReason,
} from '../../../../shared/src/appointments';
import { OptionalText } from '../../common/dto-fields';
import { OptionalNotNull, OptionalUuid } from '../../pricing/dto/pricing-fields';
import { InstantField, LocalDateField, RequiredUuid } from '../../scheduling/dto/scheduling-fields';

/** Puede omitirse, pero si viene no puede ser null */
const PresentUuid = () => applyDecorators(OptionalNotNull(), RequiredUuid());
const PresentInstant = () => applyDecorators(OptionalNotNull(), InstantField());

/** GET /appointments. from y to: días locales de la clínica, ambos incluidos. */
export class ListAppointmentsQueryDto {
  @RequiredUuid()
  branchId!: string;

  @LocalDateField()
  from!: string;

  @LocalDateField()
  to!: string;

  @OptionalUuid()
  professionalId?: string;

  @OptionalUuid()
  chairId?: string;
}

/** POST /appointments. Toda cita nace en scheduled. */
export class CreateAppointmentDto {
  @RequiredUuid()
  branchId!: string;

  @RequiredUuid()
  patientId!: string;

  /** Un dentist solo puede indicar el suyo */
  @RequiredUuid()
  professionalId!: string;

  /** Puede omitirse si la sucursal tiene un único sillón activo */
  @OptionalUuid()
  chairId?: string | null;

  @InstantField()
  startsAt!: string;

  @InstantField()
  endsAt!: string;

  @IsIn(APPOINTMENT_CHANNELS)
  channel!: AppointmentChannel;

  @OptionalText(APPOINTMENT_NOTES_MAX, { multiline: true })
  notes?: string | null;
}

/** PATCH /appointments/:id. Paciente y sucursal son inmutables; el estado va en /status. */
export class UpdateAppointmentDto {
  @PresentUuid()
  professionalId?: string;

  @PresentUuid()
  chairId?: string;

  @PresentInstant()
  startsAt?: string;

  @PresentInstant()
  endsAt?: string;

  @OptionalText(APPOINTMENT_NOTES_MAX, { multiline: true })
  notes?: string | null;
}

/** PATCH /appointments/:id/status */
export class ChangeAppointmentStatusDto {
  @IsIn(APPOINTMENT_STATUSES)
  status!: AppointmentStatus;

  /** Obligatorio con status = cancelled; prohibido con los demás */
  @IsOptional()
  @IsIn(CANCELLATION_REASONS)
  cancellationReason?: CancellationReason | null;

  /** Por dónde se hizo este contacto. Sin él, la cita conserva el canal que tenía. */
  @OptionalNotNull()
  @IsIn(APPOINTMENT_CHANNELS)
  channel?: AppointmentChannel;
}
