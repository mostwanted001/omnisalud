import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtModule } from '@nestjs/jwt';
import type { Env } from '../config/env';
import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';
import { APP_GUARD } from '@nestjs/core';
import { JwtAuthGuard } from './jwt-auth.guard';
import { RolesGuard } from './roles.guard';

@Module({
  imports: [
    JwtModule.registerAsync({
      inject: [ConfigService],
      useFactory: (c: ConfigService<Env, true>) => ({
        secret: c.get('JWT_SECRET', { infer: true }),
        signOptions: { algorithm: 'HS256', expiresIn: c.get('JWT_TTL_SECONDS', { infer: true }) },
        verifyOptions: { algorithms: ['HS256'] }, // nunca aceptar otro algoritmo (ni "none")
      }),
    }),
  ],
  controllers: [AuthController],
  providers: [AuthService,
    { provide: APP_GUARD, useClass: JwtAuthGuard }, // primero: ¿quién eres?
    { provide: APP_GUARD, useClass: RolesGuard },   // después: ¿puedes hacer esto?
  ],
  exports: [AuthService, JwtModule],
})
export class AuthModule {}