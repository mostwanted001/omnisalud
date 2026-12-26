import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import type { AuthUser } from '../auth/auth.types';
import { CurrentUser, Roles } from '../auth/decorators';
import { ArchivedQueryDto } from '../pricing/dto/archived-query.dto';
import { ChairsService } from './chairs.service';
import { CreateChairDto, UpdateChairDto } from './dto/chair.dto';

/** Sillones de una sucursal. Ver: cualquier rol con acceso a ella. Cambiar: admin. */
@Controller('branches/:branchId/chairs')
export class ChairsController {
  constructor(private readonly chairs: ChairsService) {}

  @Get()
  list(
    @CurrentUser() user: AuthUser,
    @Param('branchId', ParseUUIDPipe) branchId: string,
    @Query() query: ArchivedQueryDto,
  ) {
    return this.chairs.list(user, branchId, query.archived);
  }

  @Roles('admin')
  @Post()
  create(
    @CurrentUser() user: AuthUser,
    @Param('branchId', ParseUUIDPipe) branchId: string,
    @Body() dto: CreateChairDto,
  ) {
    return this.chairs.create(user, branchId, dto);
  }

  @Roles('admin')
  @Patch(':id')
  update(
    @CurrentUser() user: AuthUser,
    @Param('branchId', ParseUUIDPipe) branchId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateChairDto,
  ) {
    return this.chairs.update(user, branchId, id, dto);
  }

  @Roles('admin')
  @Patch(':id/archive')
  archive(
    @CurrentUser() user: AuthUser,
    @Param('branchId', ParseUUIDPipe) branchId: string,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.chairs.setActive(user, branchId, id, false);
  }

  @Roles('admin')
  @Patch(':id/unarchive')
  unarchive(
    @CurrentUser() user: AuthUser,
    @Param('branchId', ParseUUIDPipe) branchId: string,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.chairs.setActive(user, branchId, id, true);
  }
}
