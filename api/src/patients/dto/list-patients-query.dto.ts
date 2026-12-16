import { Transform, Type } from 'class-transformer';
import { IsBoolean, IsInt, IsOptional, IsString, Max, MaxLength, Min } from 'class-validator';
import {
  PATIENT_LIST_DEFAULT_LIMIT, PATIENT_LIST_MAX_LIMIT, PATIENT_SEARCH_MAX_LENGTH,
} from '../../../../shared/src/patients';

/** Solo "true" o "false" (texto de la query); cualquier otra cosa queda tal cual y falla IsBoolean */
const parseBool = ({ value }: { value: unknown }): unknown =>
  value === 'true' ? true : value === 'false' ? false : value;

/** GET /patients?q=&page=&limit=&archived= */
export class ListPatientsQueryDto {
  /** Busca en documento, nombres, apellidos y nombre social. Vacío = sin filtro. */
  @IsOptional()
  @Transform(({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @MaxLength(PATIENT_SEARCH_MAX_LENGTH)
  q?: string;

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
  @Max(PATIENT_LIST_MAX_LIMIT)
  limit: number = PATIENT_LIST_DEFAULT_LIMIT;

  /** false (defecto): solo activos. true: solo archivados. */
  @IsOptional()
  @Transform(parseBool)
  @IsBoolean()
  archived: boolean = false;
}
