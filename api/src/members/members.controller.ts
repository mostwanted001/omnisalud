import { Controller, Get } from '@nestjs/common';
import type { AuthUser } from '../auth/auth.types';
import { CurrentUser } from '../auth/decorators';
import { MembersService } from './members.service';

/**
 * Equipo de la clínica del JWT, solo lectura y para cualquier rol: recepción lo necesita para
 * elegir profesional. Asignar sucursales (PUT /members/:userId/branches) está en branches/.
 */
@Controller('members')
export class MembersController {
  constructor(private readonly members: MembersService) {}

  @Get()
  list(@CurrentUser() user: AuthUser) {
    return this.members.list(user);
  }
}
