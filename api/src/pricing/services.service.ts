import {
  BadRequestException, ConflictException, Injectable, NotFoundException,
} from '@nestjs/common';
import { and, asc, eq, or, sql, type SQL } from 'drizzle-orm';
import type { AuthUser } from '../auth/auth.types';
import { containsPattern, ilike } from '../common/like';
import { DatabaseService, type Tx } from '../db/database.service';
import { serviceCategories, services, SERVICES_ACTIVE_NAME_UNIQUE } from '../db/schema';
import type { CreateServiceDto, ListServicesQueryDto, UpdateServiceDto } from './dto/service.dto';
import { CATEGORY_NOT_FOUND } from './service-categories.service';
import { mapUniqueViolation } from './unique-conflict';

/** Columnas de la respuesta: ver Service en shared. Nunca clinic_id ni created_by. */
const serviceColumns = {
  id: services.id,
  categoryId: services.categoryId,
  name: services.name,
  code: services.code,
  kind: services.kind,
  durationMin: services.durationMin,
  isActive: services.isActive,
  createdAt: services.createdAt,
  updatedAt: services.updatedAt,
};

export const SERVICE_NOT_FOUND = 'Prestación no encontrada';
const CATEGORY_ARCHIVED = 'La categoría está archivada';
const CONFLICTS = {
  [SERVICES_ACTIVE_NAME_UNIQUE]: 'Ya existe una prestación activa con ese nombre',
};

@Injectable()
export class ServicesService {
  constructor(private readonly db: DatabaseService) {}

  async list(ctx: AuthUser, query: ListServicesQueryDto) {
    const { page, limit, archived, categoryId } = query;
    const q = query.q?.trim();

    const filters: SQL[] = [
      eq(services.clinicId, ctx.clinicId),
      eq(services.isActive, !archived),
    ];
    if (categoryId) filters.push(eq(services.categoryId, categoryId));
    if (q) {
      const pattern = containsPattern(q);
      filters.push(or(ilike(services.name, pattern), ilike(services.code, pattern))!);
    }
    const where = and(...filters);

    return this.db.withClinic(ctx, async (tx) => {
      const [{ total }] = await tx
        .select({ total: sql<number>`count(*)::int` })
        .from(services)
        .where(where);
      const items = await tx
        .select(serviceColumns)
        .from(services)
        .where(where)
        .orderBy(asc(services.name), asc(services.id))
        .limit(limit)
        .offset((page - 1) * limit);
      return { items, total, page, limit };
    });
  }

  async create(ctx: AuthUser, dto: CreateServiceDto) {
    try {
      return await this.db.withClinic(ctx, async (tx) => {
        await this.assertUsableCategory(tx, ctx, dto.categoryId);
        const [row] = await tx
          .insert(services)
          .values({
            clinicId: ctx.clinicId,
            categoryId: dto.categoryId,
            name: dto.name,
            code: dto.code,
            kind: dto.kind,
            durationMin: dto.durationMin,
            createdBy: ctx.userId,
          })
          .returning(serviceColumns);
        return row;
      });
    } catch (err) {
      throw mapUniqueViolation(err, CONFLICTS);
    }
  }

  async update(ctx: AuthUser, id: string, dto: UpdateServiceDto) {
    // Coinciden con el GRANT UPDATE por columna de 0011; drizzle omite los undefined
    const changes = {
      categoryId: dto.categoryId, name: dto.name, code: dto.code, durationMin: dto.durationMin,
    };
    if (Object.values(changes).every((v) => v === undefined)) {
      throw new BadRequestException('No hay campos para actualizar');
    }
    try {
      return await this.db.withClinic(ctx, async (tx) => {
        if (dto.categoryId !== undefined) {
          // Bloqueada para que la categoría actual no cambie entre esta lectura y el UPDATE
          const [current] = await tx
            .select({ categoryId: services.categoryId })
            .from(services)
            .where(and(eq(services.id, id), eq(services.clinicId, ctx.clinicId)))
            .for('no key update');
          if (!current) throw new NotFoundException(SERVICE_NOT_FOUND);
          // Una categoría archivada conserva sus prestaciones, pero no admite nuevas:
          // reenviar la actual es válido; cambiar a otra exige que esté activa
          if (dto.categoryId.toLowerCase() !== current.categoryId) {
            await this.assertUsableCategory(tx, ctx, dto.categoryId);
          }
        }
        const [row] = await tx
          .update(services)
          .set(changes)
          .where(and(eq(services.id, id), eq(services.clinicId, ctx.clinicId)))
          .returning(serviceColumns);
        if (!row) throw new NotFoundException(SERVICE_NOT_FOUND);
        return row;
      });
    } catch (err) {
      throw mapUniqueViolation(err, CONFLICTS);
    }
  }

  /**
   * Archiva (false) o desarchiva (true). Idempotente: si ya está en ese estado no escribe.
   * Desarchivar da 409 si otra prestación activa tomó el nombre.
   */
  async setActive(ctx: AuthUser, id: string, isActive: boolean) {
    try {
      return await this.db.withClinic(ctx, async (tx) => {
        const [updated] = await tx
          .update(services)
          .set({ isActive })
          .where(and(
            eq(services.id, id),
            eq(services.clinicId, ctx.clinicId),
            eq(services.isActive, !isActive),
          ))
          .returning(serviceColumns);
        const row = updated ?? (await this.findById(tx, ctx, id));
        if (!row) throw new NotFoundException(SERVICE_NOT_FOUND);
        return row;
      });
    } catch (err) {
      throw mapUniqueViolation(err, CONFLICTS);
    }
  }

  // -------------------------------------------------------------------------

  private async findById(tx: Tx, ctx: AuthUser, id: string) {
    const [row] = await tx
      .select(serviceColumns)
      .from(services)
      .where(and(eq(services.id, id), eq(services.clinicId, ctx.clinicId)))
      .limit(1);
    return row;
  }

  /** 404 si no existe o es de otra clínica; 409 si está archivada */
  private async assertUsableCategory(tx: Tx, ctx: AuthUser, categoryId: string): Promise<void> {
    const [category] = await tx
      .select({ isActive: serviceCategories.isActive })
      .from(serviceCategories)
      .where(and(eq(serviceCategories.id, categoryId), eq(serviceCategories.clinicId, ctx.clinicId)))
      .limit(1);
    if (!category) throw new NotFoundException(CATEGORY_NOT_FOUND);
    if (!category.isActive) throw new ConflictException(CATEGORY_ARCHIVED);
  }
}
