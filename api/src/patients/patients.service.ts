import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { and, asc, eq, or, sql, type SQL } from 'drizzle-orm';
import type { AnyPgColumn } from 'drizzle-orm/pg-core';
import type { AuthUser } from '../auth/auth.types';
import { isUniqueViolation } from '../common/pg-errors';
import { DatabaseService, type Tx } from '../db/database.service';
import { patients, PATIENTS_DOCUMENT_UNIQUE } from '../db/schema';
import type { CreatePatientDto } from './dto/create-patient.dto';
import type { ListPatientsQueryDto } from './dto/list-patients-query.dto';
import type { UpdatePatientDto } from './dto/update-patient.dto';
import { containsPattern, parseInternalNumberQuery, rutSearchVariant } from './patient-search';

/**
 * Espacio de nombres del advisory lock del correlativo (primer argumento de
 * pg_advisory_xact_lock(int4, int4)). El segundo es hashtext(clinic_id).
 * Otros locks futuros deben usar otro número.
 */
export const INTERNAL_NUMBER_LOCK_NS = 7_301;

/**
 * Columnas del listado. Nunca clinic_id ni created_by: el cliente ya conoce su
 * clínica y el autor no se muestra hoy.
 */
const summaryColumns = {
  id: patients.id,
  internalNumber: patients.internalNumber,
  documentType: patients.documentType,
  documentNumber: patients.documentNumber,
  firstName: patients.firstName,
  lastName: patients.lastName,
  socialName: patients.socialName,
  birthDate: patients.birthDate,
  mobilePhone: patients.mobilePhone,
  email: patients.email,
  insurance: patients.insurance,
  isActive: patients.isActive,
};

/** Columnas del detalle (GET por id, POST, PATCH): ver PatientDetail en shared */
const detailColumns = {
  ...summaryColumns,
  sex: patients.sex,
  phone: patients.phone,
  address: patients.address,
  commune: patients.commune,
  city: patients.city,
  occupation: patients.occupation,
  referralSource: patients.referralSource,
  notes: patients.notes,
  guardianName: patients.guardianName,
  guardianDocument: patients.guardianDocument,
  guardianPhone: patients.guardianPhone,
  guardianRelationship: patients.guardianRelationship,
  createdAt: patients.createdAt,
  updatedAt: patients.updatedAt,
};

/** Campos que PATCH puede cambiar (coinciden con el GRANT UPDATE por columna de 0006) */
const EDITABLE_FIELDS = [
  'documentType', 'documentNumber', 'firstName', 'lastName', 'socialName', 'birthDate',
  'sex', 'mobilePhone', 'phone', 'email', 'address', 'commune', 'city', 'occupation',
  'insurance', 'referralSource', 'notes', 'guardianName', 'guardianDocument',
  'guardianPhone', 'guardianRelationship',
] as const satisfies readonly (keyof UpdatePatientDto)[];

const NOT_FOUND = 'Paciente no encontrado';
const DUPLICATE_DOCUMENT = 'Ya existe un paciente con ese documento en la clínica';

/** ILIKE con ESCAPE explícito: el patrón ya viene escapado por escapeLike */
const ilike = (col: AnyPgColumn | SQL, pattern: string): SQL =>
  sql`${col} ILIKE ${pattern} ESCAPE '\\'`;

@Injectable()
export class PatientsService {
  constructor(private readonly db: DatabaseService) {}

  async list(ctx: AuthUser, query: ListPatientsQueryDto) {
    const { page, limit, archived } = query;
    const q = query.q?.trim();

    // clinic_id explícito además de RLS (defensa en profundidad)
    const filters: SQL[] = [
      eq(patients.clinicId, ctx.clinicId),
      eq(patients.isActive, !archived),
    ];
    if (q) filters.push(this.searchCondition(q));
    const where = and(...filters);

    return this.db.withClinic(ctx, async (tx) => {
      const [{ total }] = await tx
        .select({ total: sql<number>`count(*)::int` })
        .from(patients)
        .where(where);
      const items = await tx
        .select(summaryColumns)
        .from(patients)
        .where(where)
        .orderBy(asc(patients.lastName), asc(patients.firstName), asc(patients.id))
        .limit(limit)
        .offset((page - 1) * limit);
      return { items, total, page, limit };
    });
  }

  /** No existe o es de otra clínica → 404 (RLS no la deja ver; nunca 403) */
  async get(ctx: AuthUser, id: string) {
    const row = await this.db.withClinic(ctx, (tx) => this.findById(tx, ctx, id));
    if (!row) throw new NotFoundException(NOT_FOUND);
    return row;
  }

  async create(ctx: AuthUser, dto: CreatePatientDto) {
    try {
      return await this.db.withClinic(ctx, async (tx) => {
        const internalNumber = await this.nextInternalNumber(tx, ctx.clinicId);
        const [row] = await tx
          .insert(patients)
          .values({
            ...this.pickEditable(dto),
            documentType: dto.documentType,
            documentNumber: dto.documentNumber,
            firstName: dto.firstName,
            lastName: dto.lastName,
            clinicId: ctx.clinicId,
            createdBy: ctx.userId,
            internalNumber,
          })
          .returning(detailColumns);
        return row;
      });
    } catch (err) {
      throw this.mapWriteError(err);
    }
  }

  async update(ctx: AuthUser, id: string, dto: UpdatePatientDto) {
    const changes = this.pickEditable(dto);
    if (Object.keys(changes).length === 0) {
      throw new BadRequestException('No hay campos para actualizar');
    }
    let row: Awaited<ReturnType<PatientsService['findById']>>;
    try {
      row = await this.db.withClinic(ctx, async (tx) => {
        const [updated] = await tx
          .update(patients)
          .set(changes)
          .where(and(eq(patients.id, id), eq(patients.clinicId, ctx.clinicId)))
          .returning(detailColumns);
        return updated;
      });
    } catch (err) {
      throw this.mapWriteError(err);
    }
    if (!row) throw new NotFoundException(NOT_FOUND);
    return row;
  }

  /**
   * Archiva (false) o desarchiva (true). Idempotente: si ya está en ese estado
   * no escribe (no mueve updated_at) y devuelve el paciente igual.
   */
  async setActive(ctx: AuthUser, id: string, isActive: boolean) {
    const row = await this.db.withClinic(ctx, async (tx) => {
      const [updated] = await tx
        .update(patients)
        .set({ isActive })
        .where(and(
          eq(patients.id, id),
          eq(patients.clinicId, ctx.clinicId),
          eq(patients.isActive, !isActive),
        ))
        .returning(detailColumns);
      return updated ?? this.findById(tx, ctx, id);
    });
    if (!row) throw new NotFoundException(NOT_FOUND);
    return row;
  }

  // -------------------------------------------------------------------------

  private async findById(tx: Tx, ctx: AuthUser, id: string) {
    const [row] = await tx
      .select(detailColumns)
      .from(patients)
      .where(and(eq(patients.id, id), eq(patients.clinicId, ctx.clinicId)))
      .limit(1);
    return row;
  }

  /**
   * Siguiente correlativo de la clínica, serializado por clínica:
   * 1. pg_advisory_xact_lock(ns, hashtext(clinic_id)): dos altas de la misma
   *    clínica esperan aquí una a la otra; el lock se suelta solo al terminar la
   *    transacción (COMMIT o ROLLBACK). No requiere privilegios especiales.
   * 2. MAX()+1 en una sentencia APARTE: en READ COMMITTED (el nivel de withClinic)
   *    cada sentencia toma su snapshot al empezar, así que ve la fila que el
   *    titular anterior del lock ya confirmó. Incluye archivados (no hay DELETE),
   *    así que un número nunca se reutiliza.
   * La UNIQUE (clinic_id, internal_number) queda como red final: si algo fallara,
   * el 23505 sale como 500 (no se disfraza de 409 de documento).
   */
  private async nextInternalNumber(tx: Tx, clinicId: string): Promise<number> {
    await tx.execute(
      sql`SELECT pg_advisory_xact_lock(${INTERNAL_NUMBER_LOCK_NS}::int, hashtext(${clinicId}::text))`,
    );
    const [{ next }] = await tx
      .select({ next: sql<number>`(COALESCE(MAX(${patients.internalNumber}), 0) + 1)::int` })
      .from(patients)
      .where(eq(patients.clinicId, clinicId));
    return next;
  }

  /** Solo los campos editables presentes en el DTO (undefined = no se toca; null = vaciar) */
  private pickEditable(dto: UpdatePatientDto | CreatePatientDto) {
    const out: Partial<Pick<typeof patients.$inferInsert, (typeof EDITABLE_FIELDS)[number]>> = {};
    for (const key of EDITABLE_FIELDS) {
      const value = dto[key];
      if (value !== undefined) (out as Record<string, unknown>)[key] = value;
    }
    return out;
  }

  /**
   * Busca en documento, nombre, apellido, nombre social y "nombre apellido".
   * Si q parece un RUT, también busca su forma normalizada en el documento.
   * Si q es solo dígitos (y cabe en integer), también internal_number = q.
   */
  private searchCondition(q: string): SQL {
    const pattern = containsPattern(q);
    const conditions: SQL[] = [
      ilike(patients.documentNumber, pattern),
      ilike(patients.firstName, pattern),
      ilike(patients.lastName, pattern),
      ilike(patients.socialName, pattern),
      ilike(sql`(${patients.firstName} || ' ' || ${patients.lastName})`, pattern),
    ];
    const rut = rutSearchVariant(q);
    if (rut) conditions.push(ilike(patients.documentNumber, containsPattern(rut)));
    // Solo dígitos: también el número interno exacto (si cabe en integer)
    const internalNumber = parseInternalNumberQuery(q);
    if (internalNumber !== null) conditions.push(eq(patients.internalNumber, internalNumber));
    return or(...conditions)!;
  }

  /** 23505 sobre la UNIQUE de documento → 409 genérico; cualquier otro error sigue igual (500) */
  private mapWriteError(err: unknown): unknown {
    if (isUniqueViolation(err, PATIENTS_DOCUMENT_UNIQUE)) {
      return new ConflictException(DUPLICATE_DOCUMENT);
    }
    return err;
  }
}
