import {
  Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Post, Query,
} from '@nestjs/common';
import type { AuthUser } from '../auth/auth.types';
import { CurrentUser, Roles } from '../auth/decorators';
import { CreateScheduleBlockDto, ListScheduleBlocksQueryDto } from './dto/schedule-block.dto';
import { ScheduleBlocksService } from './schedule-blocks.service';

/**
 * Bloqueos de la agenda. Ver: cualquier rol con acceso a la sucursal. Crear y quitar: admin,
 * y el dentist solo los suyos. No se editan: se quitan y se crean de nuevo.
 */
@Controller('schedule-blocks')
export class ScheduleBlocksController {
  constructor(private readonly blocks: ScheduleBlocksService) {}

  @Get()
  list(@CurrentUser() user: AuthUser, @Query() query: ListScheduleBlocksQueryDto) {
    return this.blocks.list(user, query);
  }

  @Roles('admin', 'dentist')
  @Post()
  create(@CurrentUser() user: AuthUser, @Body() dto: CreateScheduleBlockDto) {
    return this.blocks.create(user, dto);
  }

  @Roles('admin', 'dentist')
  @Delete(':id')
  @HttpCode(204)
  remove(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.blocks.remove(user, id);
  }
}
