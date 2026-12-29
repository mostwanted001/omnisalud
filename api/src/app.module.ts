import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { ConfigModule } from '@nestjs/config';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { validateEnv } from './config/env';
import { DatabaseModule } from './db/database.module';
import { HealthController } from './health/health.controller';
import { AuthModule } from './auth/auth.module';
import { JwtAuthGuard } from './auth/jwt-auth.guard';
import { RolesGuard } from './auth/roles.guard';
import { PatientsModule } from './patients/patients.module';
import { BranchesModule } from './branches/branches.module';
import { PricingModule } from './pricing/pricing.module';
import { MembersModule } from './members/members.module';
import { SchedulingModule } from './scheduling/scheduling.module';
import { AppointmentsModule } from './appointments/appointments.module';

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true, cache: true, validate: validateEnv }),
    ThrottlerModule.forRoot([{ ttl: 60_000, limit: 100 }]), // límite general: 100/min por IP
    DatabaseModule,
    AuthModule,
    PatientsModule,
    BranchesModule,
    PricingModule,
    MembersModule,
    SchedulingModule,
    AppointmentsModule,
  ],
  controllers: [HealthController],
  // Guards globales, todos aquí para que el orden sea explícito (se ejecutan en este orden):
  providers: [
    { provide: APP_GUARD, useClass: ThrottlerGuard }, // 1. límite de requests (antes de tocar la BD)
    { provide: APP_GUARD, useClass: JwtAuthGuard },   // 2. ¿quién eres? (JWT + membresía vigente)
    { provide: APP_GUARD, useClass: RolesGuard },     // 3. ¿puedes hacer esto?
  ],
})
export class AppModule {}
