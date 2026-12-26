import { SLOT_MINUTES_MAX, SLOT_MINUTES_MIN } from '../../../../shared/src/scheduling';
import { ArchivedQueryDto } from '../../pricing/dto/archived-query.dto';
import { OptionalUuid } from '../../pricing/dto/pricing-fields';
import { IntField, LocalTimeField, RequiredUuid } from './scheduling-fields';

/** POST /schedules. Horas en hora local de la clínica. */
export class CreateScheduleDto {
  @RequiredUuid()
  branchId!: string;

  @RequiredUuid()
  professionalId!: string;

  /** 1 = lunes … 7 = domingo */
  @IntField(1, 7, 'create')
  weekday!: number;

  @LocalTimeField('create')
  startTime!: string;

  @LocalTimeField('create')
  endTime!: string;

  /** Omitido: 15 */
  @IntField(SLOT_MINUTES_MIN, SLOT_MINUTES_MAX, 'update')
  slotMinutes?: number;
}

/** PATCH /schedules/:id. branchId y professionalId son inmutables: si vienen, 400. */
export class UpdateScheduleDto {
  @IntField(1, 7, 'update')
  weekday?: number;

  @LocalTimeField('update')
  startTime?: string;

  @LocalTimeField('update')
  endTime?: string;

  @IntField(SLOT_MINUTES_MIN, SLOT_MINUTES_MAX, 'update')
  slotMinutes?: number;
}

/** GET /schedules?branchId=&professionalId=&archived= */
export class ListSchedulesQueryDto extends ArchivedQueryDto {
  @RequiredUuid()
  branchId!: string;

  @OptionalUuid()
  professionalId?: string;
}
