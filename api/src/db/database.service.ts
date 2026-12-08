import { Injectable, OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Pool } from 'pg';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import { sql } from 'drizzle-orm';
import type { Env } from '../config/env';

type Db = NodePgDatabase;
export type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

export interface TenantContext {
  clinicId: string;
  userId: string;
}

@Injectable()
export class DatabaseService implements OnModuleDestroy {
  private readonly pool: Pool;
  private readonly db: Db;

  constructor(config: ConfigService<Env, true>) {
    this.pool = new Pool({
      connectionString: config.get('DATABASE_URL', { infer: true }),
      max: 10,
    });
    this.db = drizzle({ client: this.pool });
  }

  /**
   * Única puerta de entrada a los datos de una clínica.
   * Abre una transacción, fija clínica y usuario, y ejecuta fn.
   * El `true` de set_config hace que el valor muera con la transacción:
   * nunca se filtra a otro request que reutilice la conexión.
   */
  async withClinic<T>(ctx: TenantContext, fn: (tx: Tx) => Promise<T>): Promise<T> {
    return this.db.transaction(async (tx) => {
      await tx.execute(sql`
        SELECT set_config('app.clinic_id', ${ctx.clinicId}, true),
               set_config('app.user_id',   ${ctx.userId},   true)
      `);
      return fn(tx);
    });
  }

  async ping(): Promise<void> {
    await this.pool.query('SELECT 1');
  }

  async onModuleDestroy(): Promise<void> {
    await this.pool.end();
  }

  /**
   * Solo para llamar a las funciones auth_* (SECURITY DEFINER).
   * Sin clínica fijada, RLS no deja ver datos en ninguna tabla.
   */
  async withoutClinic<T>(fn: (db: Db) => Promise<T>): Promise<T> {
    return fn(this.db);
  }

}