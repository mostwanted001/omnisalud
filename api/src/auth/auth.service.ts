import { Injectable, UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { and, eq, sql } from 'drizzle-orm';
import * as argon2 from 'argon2';
import { BranchAccessService } from '../branches/branch-access.service';
import { DatabaseService, type Tx } from '../db/database.service';
import { clinicMembers, clinics, users } from '../db/schema';
import type { AuthUser, JwtPayload, MeResponse, Role, SessionContext } from './auth.types';

// Hash falso para que "el email no existe" tarde lo mismo que "clave incorrecta"
const DUMMY_HASH = argon2.hash('esta-clave-no-pertenece-a-nadie');

@Injectable()
export class AuthService {
  constructor(
    private readonly db: DatabaseService,
    private readonly jwt: JwtService,
    private readonly branchAccess: BranchAccessService,
  ) {}

  async login(email: string, password: string, clinicId?: string) {
    const user = await this.db.withoutClinic(async (db) => {
      const r = await db.execute<{
        id: string; password_hash: string; full_name: string; is_active: boolean;
      }>(sql`SELECT * FROM auth_find_user(${email})`);
      return r.rows[0];
    });

    // Siempre verificamos un hash, exista o no el usuario (evita enumeración por tiempo)
    const valid = await argon2.verify(user?.password_hash ?? (await DUMMY_HASH), password);
    if (!user || !valid || !user.is_active) {
      throw new UnauthorizedException('Credenciales inválidas');
    }

    const clinics = await this.db.withoutClinic(async (db) => {
      const r = await db.execute<{ clinic_id: string; clinic_name: string; role: Role }>(
        sql`SELECT * FROM auth_user_clinics(${user.id})`,
      );
      return r.rows;
    });
    if (clinics.length === 0) throw new UnauthorizedException('Credenciales inválidas');

    const chosen = clinicId
      ? clinics.find((c) => c.clinic_id === clinicId)
      : clinics.length === 1 ? clinics[0] : undefined;

    if (!chosen) {
      if (clinicId) throw new UnauthorizedException('Credenciales inválidas');
      // Trabaja en varias clínicas: el front le pide elegir y reintenta con clinicId
      return {
        requiresClinic: true,
        clinics: clinics.map((c) => ({ id: c.clinic_id, name: c.clinic_name, role: c.role })),
      };
    }

    const payload: JwtPayload = { sub: user.id, cid: chosen.clinic_id, role: chosen.role };
    return this.buildLoginResponse(payload, user);
  }

  /**
   * Perfil del usuario autenticado en la clínica del token.
   * Pasa por withClinic: RLS limita la lectura a la clínica del JWT.
   * Exige usuario activo y membresía activa en esa clínica; si no, 401 sin detalles.
   */
  async me(ctx: AuthUser): Promise<MeResponse> {
    return this.db.withClinic(ctx, async (tx) => {
      const [row] = await tx
        .select({
          id: users.id,
          email: users.email,
          fullName: users.fullName,
          clinicId: clinicMembers.clinicId,
          role: clinicMembers.role,
        })
        .from(users)
        .innerJoin(clinicMembers, eq(clinicMembers.userId, users.id))
        .where(and(
          eq(users.id, ctx.userId),
          eq(clinicMembers.clinicId, ctx.clinicId),
          eq(users.isActive, true),
          eq(clinicMembers.isActive, true),
        ))
        .limit(1);
      if (!row) throw new UnauthorizedException();
      return { ...row, ...(await this.loadSession(tx, ctx)) };
    });
  }

  /**
   * Clínica y sucursales accesibles del usuario. status solo se informa: una clínica
   * suspendida o cancelada no bloquea el acceso aquí.
   */
  private async loadSession(tx: Tx, ctx: AuthUser): Promise<SessionContext> {
    const [clinic] = await tx
      .select({
        id: clinics.id,
        name: clinics.name,
        slug: clinics.slug,
        status: clinics.status,
        trialEndsAt: clinics.trialEndsAt,
        timezone: clinics.timezone,
      })
      .from(clinics)
      .where(eq(clinics.id, ctx.clinicId))
      .limit(1);
    if (!clinic) throw new UnauthorizedException();

    return {
      clinic: { ...clinic, trialEndsAt: clinic.trialEndsAt?.toISOString() ?? null },
      branches: await this.branchAccess.listForSession(tx, ctx),
    };
  }

  private async buildLoginResponse(
    payload: JwtPayload,
    user: { id: string; full_name: string },
  ) {
    // La clínica ya está elegida y validada: desde aquí se lee con RLS, como en /auth/me
    const ctx: AuthUser = { userId: payload.sub, clinicId: payload.cid, role: payload.role };
    const session = await this.db.withClinic(ctx, (tx) => this.loadSession(tx, ctx));
    return {
      accessToken: await this.jwt.signAsync(payload),
      user: { id: user.id, fullName: user.full_name },
      role: payload.role,
      ...session,
    };
  }
}