import { Injectable, UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { sql } from 'drizzle-orm';
import * as argon2 from 'argon2';
import { DatabaseService } from '../db/database.service';

export type Role = 'admin' | 'dentist' | 'assistant' | 'reception';
export interface JwtPayload { sub: string; cid: string; role: Role }

// Hash falso para que "el email no existe" tarde lo mismo que "clave incorrecta"
const DUMMY_HASH = argon2.hash('esta-clave-no-pertenece-a-nadie');

@Injectable()
export class AuthService {
  constructor(
    private readonly db: DatabaseService,
    private readonly jwt: JwtService,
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
    return {
      accessToken: await this.jwt.signAsync(payload),
      user: { id: user.id, fullName: user.full_name },
      clinic: { id: chosen.clinic_id, name: chosen.clinic_name },
      role: chosen.role,
    };
  }
}