import { Body, Controller, Param, ParseUUIDPipe, Put } from '@nestjs/common';
import type { AuthUser } from '../auth/auth.types';
import { CurrentUser, Roles } from '../auth/decorators';
import { BranchesService } from './branches.service';
import { SetMemberBranchesDto } from './dto/set-member-branches.dto';

/** Asignación de sucursales a los miembros de la clínica del JWT. Solo admin. */
@Roles('admin')
@Controller('members')
export class MemberBranchesController {
  constructor(private readonly branches: BranchesService) {}

  @Put(':userId/branches')
  setBranches(
    @CurrentUser() user: AuthUser,
    @Param('userId', ParseUUIDPipe) userId: string,
    @Body() dto: SetMemberBranchesDto,
  ) {
    return this.branches.setMemberBranches(user, userId, dto.branchIds);
  }
}
