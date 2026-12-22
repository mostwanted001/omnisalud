import { Transform } from 'class-transformer';
import { IsBoolean, IsOptional } from 'class-validator';
import { parseBool } from '../../common/dto-fields';

/** ?archived= común a los listados. GET /service-categories la usa tal cual. */
export class ArchivedQueryDto {
  /** false (defecto): solo activos. true: solo archivados. */
  @IsOptional()
  @Transform(parseBool)
  @IsBoolean()
  archived: boolean = false;
}
