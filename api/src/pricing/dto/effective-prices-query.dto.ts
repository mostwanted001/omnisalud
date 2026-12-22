import { Transform } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, ArrayUnique, IsArray, IsUUID } from 'class-validator';
import { EFFECTIVE_PRICES_MAX_SERVICES } from '../../../../shared/src/services';
import { OptionalUuid } from './pricing-fields';

/** "a,b,c" → ['a', 'b', 'c'] en minúsculas. Otra cosa (parámetro repetido) falla IsArray. */
const splitIds = ({ value }: { value: unknown }): unknown =>
  typeof value === 'string' ? value.split(',').map((id) => id.trim().toLowerCase()) : null;

/** GET /prices/effective?serviceIds=a,b&professionalId=&priceListId= */
export class EffectivePricesQueryDto {
  @Transform(splitIds)
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(EFFECTIVE_PRICES_MAX_SERVICES)
  @ArrayUnique()
  @IsUUID(undefined, { each: true })
  serviceIds!: string[];

  @OptionalUuid()
  professionalId?: string;

  @OptionalUuid()
  priceListId?: string;
}
