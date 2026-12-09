import { memberRole } from '../db/schema';

/**
 * Roles válidos. Salen del enum `member_role` del esquema: una sola fuente de verdad.
 * Si un rol llega desde el JWT o desde la BD y no está aquí, se rechaza (401).
 */
export const VALID_ROLES = memberRole.enumValues;
export type Role = (typeof VALID_ROLES)[number];

export function isRole(value: unknown): value is Role {
  return typeof value === 'string' && (VALID_ROLES as readonly string[]).includes(value);
}

/** Contenido del JWT. El rol viaja solo como dato informativo: el guard usa el de la BD. */
export interface JwtPayload {
  sub: string;
  cid: string;
  role: Role;
}

/** Usuario autenticado en `req.user`. Lo pone JwtAuthGuard; el rol viene de la BD. */
export interface AuthUser {
  userId: string;
  clinicId: string;
  role: Role;
}

export interface MeResponse {
  id: string;
  email: string;
  fullName: string;
  clinicId: string;
  role: Role;
}
