import {
  Body, Controller, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Patch, Post, Query,
} from '@nestjs/common';
import { CurrentUser, Roles } from '../auth/decorators';
import type { AuthUser } from '../auth/auth.types';
import { CreatePatientDto } from './dto/create-patient.dto';
import { ListPatientsQueryDto } from './dto/list-patients-query.dto';
import { SearchPatientsDto } from './dto/search-patients.dto';
import { UpdatePatientDto } from './dto/update-patient.dto';
import { PatientsService } from './patients.service';

/**
 * Pacientes de la clínica del JWT. Todas las rutas exigen JWT (guard global).
 * Listar, ver, crear y editar: cualquier rol de la clínica. Archivar/desarchivar: admin.
 * La clínica y el usuario salen siempre de @CurrentUser(), nunca del body ni de la URL.
 */
@Controller('patients')
export class PatientsController {
  constructor(private readonly patients: PatientsService) {}

  @Get()
  list(@CurrentUser() user: AuthUser, @Query() query: ListPatientsQueryDto) {
    return this.patients.list(user, query);
  }

  /**
   * Mismo listado que GET /patients, con los filtros en el body: así el nombre o el RUT
   * buscado no queda en la URL (historial del navegador, logs de proxies).
   * El GET se mantiene hasta que la web migre a esta ruta.
   */
  @Post('search')
  @HttpCode(HttpStatus.OK)
  search(@CurrentUser() user: AuthUser, @Body() dto: SearchPatientsDto) {
    return this.patients.list(user, dto);
  }

  @Get(':id')
  get(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.patients.get(user, id);
  }

  @Post()
  create(@CurrentUser() user: AuthUser, @Body() dto: CreatePatientDto) {
    return this.patients.create(user, dto);
  }

  @Patch(':id')
  update(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdatePatientDto,
  ) {
    return this.patients.update(user, id, dto);
  }

  @Roles('admin')
  @Patch(':id/archive')
  archive(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.patients.setActive(user, id, false);
  }

  @Roles('admin')
  @Patch(':id/unarchive')
  unarchive(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.patients.setActive(user, id, true);
  }
}
