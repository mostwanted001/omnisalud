import {
  createParamDecorator,
  ExecutionContext,
  SetMetadata,
  UnauthorizedException,
} from '@nestjs/common';
import type { AuthUser, Role } from './auth.types';

export const IS_PUBLIC = 'isPublic';
export const Public = () => SetMetadata(IS_PUBLIC, true);

export const ROLES = 'roles';
export const Roles = (...roles: Role[]) => SetMetadata(ROLES, roles);

/**
 * Usuario autenticado (lo pone JwtAuthGuard). Si no hay, 401: evita que una ruta
 * marcada @Public() por error reciba `undefined` y siga como si nada.
 */
export const CurrentUser = createParamDecorator((_: unknown, ctx: ExecutionContext): AuthUser => {
  const user: AuthUser | undefined = ctx.switchToHttp().getRequest().user;
  if (!user) throw new UnauthorizedException();
  return user;
});
