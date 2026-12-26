import { LocalDateField, RequiredUuid } from './scheduling-fields';

/** GET /availability. from y to: días locales de la clínica, ambos incluidos. */
export class AvailabilityQueryDto {
  @RequiredUuid()
  branchId!: string;

  @RequiredUuid()
  professionalId!: string;

  @LocalDateField()
  from!: string;

  @LocalDateField()
  to!: string;
}
