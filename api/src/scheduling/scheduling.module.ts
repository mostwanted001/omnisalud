import { Module } from '@nestjs/common';
import { BranchesModule } from '../branches/branches.module';
import { AvailabilityController } from './availability.controller';
import { AvailabilityService } from './availability.service';
import { ChairsController } from './chairs.controller';
import { ChairsService } from './chairs.service';
import { ScheduleBlocksController } from './schedule-blocks.controller';
import { ScheduleBlocksService } from './schedule-blocks.service';
import { SchedulesController } from './schedules.controller';
import { SchedulesService } from './schedules.service';

// Base de la agenda. DatabaseService viene de DatabaseModule (global); BranchAccessService,
// de BranchesModule. Las citas (OMNI-32) se apoyan en este módulo.
@Module({
  imports: [BranchesModule],
  controllers: [ChairsController, SchedulesController, ScheduleBlocksController, AvailabilityController],
  providers: [ChairsService, SchedulesService, ScheduleBlocksService, AvailabilityService],
})
export class SchedulingModule {}
