import {
  Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Put, Query,
} from '@nestjs/common';
import type { AuthUser } from '../auth/auth.types';
import { CurrentUser, Roles } from '../auth/decorators';
import { PutPriceListItemDto } from './dto/price-list-item.dto';
import { CreatePriceListDto, ListPriceListsQueryDto, UpdatePriceListDto } from './dto/price-list.dto';
import { PriceListItemsService } from './price-list-items.service';
import { PriceListsService } from './price-lists.service';

/**
 * Aranceles de la clínica del JWT y sus ítems. Leer: cualquier rol, cada uno los que ve.
 * Escribir: admin, y dentist solo en los suyos. Las reglas están en price-list-access.ts.
 */
@Controller('price-lists')
export class PriceListsController {
  constructor(
    private readonly priceLists: PriceListsService,
    private readonly items: PriceListItemsService,
  ) {}

  @Get()
  list(@CurrentUser() user: AuthUser, @Query() query: ListPriceListsQueryDto) {
    return this.priceLists.list(user, query);
  }

  @Get(':id')
  get(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.priceLists.get(user, id);
  }

  @Roles('admin', 'dentist')
  @Post()
  create(@CurrentUser() user: AuthUser, @Body() dto: CreatePriceListDto) {
    return this.priceLists.create(user, dto);
  }

  @Roles('admin', 'dentist')
  @Patch(':id')
  update(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdatePriceListDto,
  ) {
    return this.priceLists.update(user, id, dto);
  }

  @Roles('admin', 'dentist')
  @Patch(':id/archive')
  archive(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.priceLists.setActive(user, id, false);
  }

  @Roles('admin', 'dentist')
  @Patch(':id/unarchive')
  unarchive(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.priceLists.setActive(user, id, true);
  }

  @Get(':id/items')
  listItems(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.items.list(user, id);
  }

  @Roles('admin', 'dentist')
  @Put(':id/items/:serviceId')
  putItem(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('serviceId', ParseUUIDPipe) serviceId: string,
    @Body() dto: PutPriceListItemDto,
  ) {
    return this.items.put(user, id, serviceId, dto);
  }

  @Roles('admin', 'dentist')
  @Delete(':id/items/:serviceId')
  @HttpCode(204)
  removeItem(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('serviceId', ParseUUIDPipe) serviceId: string,
  ) {
    return this.items.remove(user, id, serviceId);
  }
}
