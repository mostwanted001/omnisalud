import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import type { AuthUser } from '../auth/auth.types';
import { CurrentUser, Roles } from '../auth/decorators';
import { ArchivedQueryDto } from './dto/archived-query.dto';
import { CreateServiceCategoryDto, UpdateServiceCategoryDto } from './dto/service-category.dto';
import { ServiceCategoriesService } from './service-categories.service';

/** Categorías de prestaciones de la clínica del JWT. Listar: cualquier rol. Escribir: admin. */
@Controller('service-categories')
export class ServiceCategoriesController {
  constructor(private readonly categories: ServiceCategoriesService) {}

  @Get()
  list(@CurrentUser() user: AuthUser, @Query() query: ArchivedQueryDto) {
    return this.categories.list(user, query.archived);
  }

  @Roles('admin')
  @Post()
  create(@CurrentUser() user: AuthUser, @Body() dto: CreateServiceCategoryDto) {
    return this.categories.create(user, dto);
  }

  @Roles('admin')
  @Patch(':id')
  update(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateServiceCategoryDto,
  ) {
    return this.categories.update(user, id, dto);
  }

  @Roles('admin')
  @Patch(':id/archive')
  archive(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.categories.setActive(user, id, false);
  }

  @Roles('admin')
  @Patch(':id/unarchive')
  unarchive(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.categories.setActive(user, id, true);
  }
}
