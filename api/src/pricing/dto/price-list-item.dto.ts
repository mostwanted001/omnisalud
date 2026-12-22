import { IsBoolean, IsIn } from 'class-validator';
import { PRICE_CLP_MAX, PRICING_MODES, VR_UNITS_MAX, type PricingMode } from '../../../../shared/src/services';
import { OptionalInt, OptionalTwoDecimals } from './pricing-fields';

/**
 * PUT /price-lists/:id/items/:serviceId. fixed exige priceClp; vr exige vrUnits. Mandar
 * el otro campo con un valor es 400 (lo valida el servicio).
 */
export class PutPriceListItemDto {
  @IsIn(PRICING_MODES)
  pricingMode!: PricingMode;

  @OptionalInt(0, PRICE_CLP_MAX)
  priceClp?: number | null;

  @OptionalTwoDecimals(0, VR_UNITS_MAX)
  vrUnits?: number | null;

  @IsBoolean()
  allowsDiscount: boolean = true;
}
