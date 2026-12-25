import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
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
  private readonly logger = new Logger('Database');
  private readonly pool: Pool;
  private readonly db: Db;

  constructor(config: ConfigService<Env, true>) {
    this.pool = new Pool({
      connectionString: config.get('DATABASE_URL', { infer: true }),
      max: 10,
    });
    // Conexiones inactivas cortadas por Postgres. Sin este listener, Node termina el
    // proceso. El pool ya descartó la conexión y abre otra cuando haga falta.
    this.pool.on('error', (err) => this.logConnectionLost(err));
    this.db = drizzle({ client: this.pool });
  }

  /**
   * Única puerta de entrada a los datos de una clínica.
   * Abre una transacción, fija clínica y usuario, y ejecuta fn.
   * El `true` de set_config hace que el valor muera con la transacción:
   * nunca se filtra a otro request que reutilice la conexión.
   *
   * La conexión se toma y se devuelve aquí, no con db.transaction() sobre el pool: drizzle
   * no escucha los errores de la conexión en uso (un corte terminaba el proceso) y no la
   * devuelve si falla el BEGIN (tras `max` fallas, el pool quedaba bloqueado).
   */
  async withClinic<T>(ctx: TenantContext, fn: (tx: Tx) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    let broken = false;
    const onError = (err: Error) => {
      broken = true;
      this.logConnectionLost(err);
    };
    client.on('error', onError);

    let inner: { error: unknown } | undefined;
    try {
      return await drizzle({ client }).transaction(async (tx) => {
        try {
          await tx.execute(sql`
            SELECT set_config('app.clinic_id', ${ctx.clinicId}, true),
                   set_config('app.user_id',   ${ctx.userId},   true)
          `);
          return await fn(tx);
        } catch (error) {
          inner = { error };
          throw error;
        }
      });
    } catch (err) {
      // Si sale el mismo error de adentro, el ROLLBACK funcionó y la conexión está sana.
      // Si no, falló BEGIN, COMMIT o ROLLBACK: la conexión no vuelve al pool.
      if (inner && inner.error === err) throw err;
      broken = true;
      throw inner ? inner.error : err; // el error original dice más que el del ROLLBACK
    } finally {
      client.release(broken); // true: el pool la cierra en vez de reutilizarla
      client.removeListener('error', onError); // desde release() la escucha el pool
    }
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

  /** Solo el código (p. ej. 57P01, ECONNRESET): el mensaje o la conexión pueden traer datos */
  private logConnectionLost(err: Error): void {
    const { code } = err as { code?: unknown };
    const safe = typeof code === 'string' && /^[A-Z0-9_]{1,40}$/.test(code) ? code : '-';
    this.logger.error(`Conexión a Postgres perdida code=${safe}`);
  }
}
