import { Module } from '@nestjs/common';
import { BranchAccessService } from './branch-access.service';
import { BranchesController } from './branches.controller';
import { BranchesService } from './branches.service';
import { MemberBranchesController } from './member-branches.controller';

// DatabaseService viene de DatabaseModule (global).
// BranchAccessService se exporta para auth (sesión) y para la Agenda (assertBranchAccess).
@Module({
  controllers: [BranchesController, MemberBranchesController],
  providers: [BranchesService, BranchAccessService],
  exports: [BranchAccessService],
})
export class BranchesModule {}
