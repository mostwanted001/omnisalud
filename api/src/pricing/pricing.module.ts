import { Module } from '@nestjs/common';
import { EffectivePricesService } from './effective-prices.service';
import { PriceListItemsService } from './price-list-items.service';
import { PriceListsController } from './price-lists.controller';
import { PriceListsService } from './price-lists.service';
import { PricesController } from './prices.controller';
import { ServiceCategoriesController } from './service-categories.controller';
import { ServiceCategoriesService } from './service-categories.service';
import { ServicesController } from './services.controller';
import { ServicesService } from './services.service';

// Prestaciones y aranceles. DatabaseService viene de DatabaseModule (global).
@Module({
  controllers: [ServiceCategoriesController, ServicesController, PriceListsController, PricesController],
  providers: [
    ServiceCategoriesService, ServicesService, PriceListsService, PriceListItemsService,
    EffectivePricesService,
  ],
})
export class PricingModule {}
