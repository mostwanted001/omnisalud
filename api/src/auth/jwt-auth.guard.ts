import { CanActivate, ExecutionContext, Injectable, UnauthorizedException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { isUUID } from 'class-validator';
import { sql } from 'drizzle-orm';
import { DatabaseService } from '../db/database.service';
import { IS_PUBLIC } from './decorators';
import { isRole, type AuthUser, type JwtPayload } from './auth.types';

@Injectable()
export class JwtAuthGuard implements CanActivate {
  constructor(
    private readonly jwt: JwtService,
    private readonly reflector: Reflector,
    private readonly db: DatabaseService,
  ) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC, [
      ctx.getHandler(), ctx.getClass(),
    ]);
    if (isPublic) return true;

    const req = ctx.switchToHttp().getRequest();
    const [type, token] = (req.headers.authorization ?? '').split(' ');
    if (type !== 'Bearer' || !token) throw new UnauthorizedException();

    let p: JwtPayload;
    try {
      p = await this.jwt.verifyAsync<JwtPayload>(token);
    } catch {
      throw new UnauthorizedException(); // token vencido, alterado o firmado con otra clave
    }
    // Aun con firma válida, el payload no llega a la BD sin validar su forma
    if (!isUUID(p.sub) || !isUUID(p.cid) || !isRole(p.role)) {
      throw new UnauthorizedException();
    }

    // El rol del token no se usa: se consulta el vigente. Así, desactivar un usuario o
    // una membresía, o cambiar su rol, tiene efecto inmediato aunque el JWT siga vivo.
    // Un error de BD aquí NO se convierte en 401: sube al filtro global como 500.
    const role = await this.db.withoutClinic(async (db) => {
      const r = await db.execute<{ role: string | null }>(
        sql`SELECT auth_membership(${p.sub}::uuid, ${p.cid}::uuid) AS role`,
      );
      return r.rows[0]?.role;
    });
    if (!isRole(role)) throw new UnauthorizedException(); // sin membresía activa o rol desconocido

    req.user = { userId: p.sub, clinicId: p.cid, role } satisfies AuthUser;
    return true;
  }
}
