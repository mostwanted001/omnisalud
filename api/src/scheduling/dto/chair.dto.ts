import { CHAIR_MAX_SORT_ORDER, SCHEDULING_LIMITS as L } from '../../../../shared/src/scheduling';
import { RequiredText } from '../../common/dto-fields';
import { IntField } from './scheduling-fields';

/** POST /branches/:branchId/chairs. Sin sortOrder, queda al final. */
export class CreateChairDto {
  @RequiredText(L.chairName, 'create')
  name!: string;

  @IntField(0, CHAIR_MAX_SORT_ORDER, 'update')
  sortOrder?: number;
}

/** PATCH /branches/:branchId/chairs/:id */
export class UpdateChairDto {
  @RequiredText(L.chairName, 'update')
  name?: string;

  @IntField(0, CHAIR_MAX_SORT_ORDER, 'update')
  sortOrder?: number;
}
