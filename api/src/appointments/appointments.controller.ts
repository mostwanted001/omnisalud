import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import type { AuthUser } from '../auth/auth.types';
import { CurrentUser, Roles } from '../auth/decorators';
import { AppointmentsService } from './appointments.service';
import {
  ChangeAppointmentStatusDto, CreateAppointmentDto, ListAppointmentsQueryDto, UpdateAppointmentDto,
} from './dto/appointment.dto';

/**
 * Citas. Ver: cualquier rol con acceso a la sucursal. Crear, mover y cambiar de estado: admin y
 * reception, y el dentist solo las suyas. No se borran: se cancelan con PATCH /:id/status.
 */
@Controller('appointments')
export class AppointmentsController {
  constructor(private readonly appointments: AppointmentsService) {}

  @Get()
  list(@CurrentUser() user: AuthUser, @Query() query: ListAppointmentsQueryDto) {
    return this.appointments.list(user, query);
  }

  @Roles('admin', 'reception', 'dentist')
  @Post()
  create(@CurrentUser() user: AuthUser, @Body() dto: CreateAppointmentDto) {
    return this.appointments.create(user, dto);
  }

  @Roles('admin', 'reception', 'dentist')
  @Patch(':id')
  update(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateAppointmentDto,
  ) {
    return this.appointments.update(user, id, dto);
  }

  @Roles('admin', 'reception', 'dentist')
  @Patch(':id/status')
  changeStatus(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ChangeAppointmentStatusDto,
  ) {
    return this.appointments.changeStatus(user, id, dto);
  }
}
