import { IsInt, Max, Min } from 'class-validator';
import { SERVICE_CATEGORY_MAX_SORT_ORDER, SERVICE_LIMITS as L } from '../../../../shared/src/services';
import { RequiredText } from '../../common/dto-fields';
import { OptionalNotNull } from './pricing-fields';

/** POST /service-categories */
export class CreateServiceCategoryDto {
  @RequiredText(L.categoryName, 'create')
  name!: string;

  /** Si se omite, queda al final de la lista */
  @OptionalNotNull()
  @IsInt()
  @Min(0)
  @Max(SERVICE_CATEGORY_MAX_SORT_ORDER)
  sortOrder?: number;
}

/** PATCH /service-categories/:id. isActive se cambia con archive/unarchive. */
export class UpdateServiceCategoryDto {
  @RequiredText(L.categoryName, 'update')
  name?: string;

  @OptionalNotNull()
  @IsInt()
  @Min(0)
  @Max(SERVICE_CATEGORY_MAX_SORT_ORDER)
  sortOrder?: number;
}
