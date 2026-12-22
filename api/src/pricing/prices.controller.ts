import { Controller, Get, Query } from '@nestjs/common';
import type { AuthUser } from '../auth/auth.types';
import { CurrentUser } from '../auth/decorators';
import { EffectivePricesQueryDto } from './dto/effective-prices-query.dto';
import { EffectivePricesService } from './effective-prices.service';

/** Precios vigentes de la clínica del JWT. Cualquier rol, según los aranceles que ve. */
@Controller('prices')
export class PricesController {
  constructor(private readonly prices: EffectivePricesService) {}

  @Get('effective')
  effective(@CurrentUser() user: AuthUser, @Query() query: EffectivePricesQueryDto) {
    return this.prices.find(user, query);
  }
}
