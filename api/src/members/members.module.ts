import { Module } from '@nestjs/common';
import { MembersController } from './members.controller';
import { MembersService } from './members.service';

// DatabaseService viene de DatabaseModule (global)
@Module({
  controllers: [MembersController],
  providers: [MembersService],
})
export class MembersModule {}
