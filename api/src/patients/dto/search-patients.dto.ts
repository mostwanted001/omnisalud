import { Transform } from 'class-transformer';
import { IsBoolean, IsInt, Max, Min, ValidateIf } from 'class-validator';
import {
  PATIENT_LIST_DEFAULT_LIMIT, PATIENT_LIST_MAX_LIMIT, PATIENT_SEARCH_MAX_LENGTH,
} from '../../../../shared/src/patients';
import { Text, trim } from '../../common/dto-fields';

/** Opcional, pero null no equivale a omitirlo: un page o limit null rompería la consulta */
const Optional = () => ValidateIf((_o: object, v: unknown) => v !== undefined);

/**
 * Body de POST /patients/search. Mismos campos, límites y valores por defecto que
 * ListPatientsQueryDto, pero con tipos JSON reales: "2" o "true" (texto) → 400.
 */
export class SearchPatientsDto {
  /** Busca en documento, nombres, apellidos y nombre social. Vacío = sin filtro. */
  @Optional()
  @Transform(trim)
  @Text(PATIENT_SEARCH_MAX_LENGTH)
  q?: string;

  @Optional()
  @IsInt()
  @Min(1)
  @Max(10_000) // evita OFFSET gigantes
  page: number = 1;

  @Optional()
  @IsInt()
  @Min(1)
  @Max(PATIENT_LIST_MAX_LIMIT)
  limit: number = PATIENT_LIST_DEFAULT_LIMIT;

  /** false (defecto): solo activos. true: solo archivados. */
  @Optional()
  @IsBoolean()
  archived: boolean = false;
}
