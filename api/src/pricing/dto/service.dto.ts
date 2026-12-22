import { Transform, Type } from 'class-transformer';
import { IsIn, IsInt, IsOptional, IsUUID, Max, Min } from 'class-validator';
import {
  SERVICE_KINDS, SERVICE_LIMITS as L, SERVICE_LIST_DEFAULT_LIMIT, SERVICE_LIST_MAX_LIMIT,
  SERVICE_MAX_DURATION_MIN, SERVICE_SEARCH_MAX_LENGTH, type ServiceKind,
} from '../../../../shared/src/services';
import { OptionalText, RequiredText, Text, trim } from '../../common/dto-fields';
import { ArchivedQueryDto } from './archived-query.dto';
import { OptionalInt, OptionalNotNull, OptionalUuid } from './pricing-fields';

/** POST /services */
export class CreateServiceDto {
  @IsUUID()
  categoryId!: string;

  @RequiredText(L.name, 'create')
  name!: string;

  @OptionalText(L.code)
  code?: string | null;

  @IsIn(SERVICE_KINDS)
  kind!: ServiceKind;

  @OptionalInt(1, SERVICE_MAX_DURATION_MIN)
  durationMin?: number | null;
}

/** PATCH /services/:id. kind es inmutable: si viene, 400 (forbidNonWhitelisted). */
export class UpdateServiceDto {
  @OptionalNotNull()
  @IsUUID()
  categoryId?: string;

  @RequiredText(L.name, 'update')
  name?: string;

  @OptionalText(L.code)
  code?: string | null;

  @OptionalInt(1, SERVICE_MAX_DURATION_MIN)
  durationMin?: number | null;
}

/** GET /services?q=&categoryId=&archived=&page=&limit= */
export class ListServicesQueryDto extends ArchivedQueryDto {
  /** Busca en nombre y código. Vacío = sin filtro. */
  @IsOptional()
  @Transform(trim)
  @Text(SERVICE_SEARCH_MAX_LENGTH)
  q?: string;

  @OptionalUuid()
  categoryId?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(10_000) // evita OFFSET gigantes
  page: number = 1;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(SERVICE_LIST_MAX_LIMIT)
  limit: number = SERVICE_LIST_DEFAULT_LIMIT;
}
