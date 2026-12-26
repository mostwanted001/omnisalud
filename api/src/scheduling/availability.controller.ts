import { Controller, Get, Query } from '@nestjs/common';
import type { AuthUser } from '../auth/auth.types';
import { CurrentUser } from '../auth/decorators';
import { AvailabilityService } from './availability.service';
import { AvailabilityQueryDto } from './dto/availability-query.dto';

/** Franjas libres para pintar la cuadrícula. Cualquier rol con acceso a la sucursal. */
@Controller('availability')
export class AvailabilityController {
  constructor(private readonly availability: AvailabilityService) {}

  @Get()
  find(@CurrentUser() user: AuthUser, @Query() query: AvailabilityQueryDto) {
    return this.availability.find(user, query);
  }
}
