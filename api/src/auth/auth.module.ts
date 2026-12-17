import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtModule } from '@nestjs/jwt';
import { BranchesModule } from '../branches/branches.module';
import type { Env } from '../config/env';
import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';

@Module({
  imports: [
    BranchesModule, // BranchAccessService: sucursales de la sesión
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
  providers: [AuthService],
  // JwtModule se exporta para que JwtAuthGuard (registrado como APP_GUARD en AppModule)
  // pueda inyectar JwtService con la misma configuración.
  exports: [AuthService, JwtModule],
})
export class AuthModule {}
