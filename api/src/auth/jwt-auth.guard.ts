import { CanActivate, ExecutionContext, Injectable, UnauthorizedException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { isUUID } from 'class-validator';
import { IS_PUBLIC, type AuthUser } from './decorators';
import { VALID_ROLES, type JwtPayload } from './auth.service';

@Injectable()
export class JwtAuthGuard implements CanActivate {
  constructor(private readonly jwt: JwtService, private readonly reflector: Reflector) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC, [
      ctx.getHandler(), ctx.getClass(),
    ]);
    if (isPublic) return true;

    const req = ctx.switchToHttp().getRequest();
    const [type, token] = (req.headers.authorization ?? '').split(' ');
    if (type !== 'Bearer' || !token) throw new UnauthorizedException();

    try {
      const p = await this.jwt.verifyAsync<JwtPayload>(token);
      // Aun con firma válida, el payload no llega a la BD sin validar su forma
      if (!isUUID(p.sub) || !isUUID(p.cid) || !VALID_ROLES.includes(p.role)) {
        throw new UnauthorizedException();
      }
      req.user = { userId: p.sub, clinicId: p.cid, role: p.role } satisfies AuthUser;
      return true;
    } catch {
      throw new UnauthorizedException(); // token vencido, alterado o firmado con otra clave
    }
  }
}