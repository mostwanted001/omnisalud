import { Module } from '@nestjs/common';
import { BranchesModule } from '../branches/branches.module';
import { AppointmentsController } from './appointments.controller';
import { AppointmentsService } from './appointments.service';

// DatabaseService viene de DatabaseModule (global); BranchAccessService, de BranchesModule
@Module({
  imports: [BranchesModule],
  controllers: [AppointmentsController],
  providers: [AppointmentsService],
})
export class AppointmentsModule {}
