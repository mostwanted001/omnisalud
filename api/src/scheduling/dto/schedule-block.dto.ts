import { SCHEDULING_LIMITS as L } from '../../../../shared/src/scheduling';
import { RequiredText } from '../../common/dto-fields';
import { OptionalUuid } from '../../pricing/dto/pricing-fields';
import { InstantField, LocalDateField, RequiredUuid } from './scheduling-fields';

/** POST /schedule-blocks. Sin professionalId ni chairId: toda la sucursal. */
export class CreateScheduleBlockDto {
  @RequiredUuid()
  branchId!: string;

  @InstantField()
  startsAt!: string;

  @InstantField()
  endsAt!: string;

  @RequiredText(L.blockReason, 'create')
  reason!: string;

  /** Si lo crea un dentist, se ignora: el bloqueo es suyo. */
  @OptionalUuid()
  professionalId?: string | null;

  /** Excluyente con professionalId. Un dentist no puede bloquear sillones. */
  @OptionalUuid()
  chairId?: string | null;
}

/** GET /schedule-blocks. from y to: días locales de la clínica, ambos incluidos. */
export class ListScheduleBlocksQueryDto {
  @RequiredUuid()
  branchId!: string;

  @LocalDateField()
  from!: string;

  @LocalDateField()
  to!: string;

  @OptionalUuid()
  professionalId?: string;
}
