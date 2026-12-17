import { Transform } from 'class-transformer';
import { IsBoolean, IsOptional } from 'class-validator';
import { parseBool } from '../../common/dto-fields';

/** GET /branches?all= */
export class ListBranchesQueryDto {
  /** true: incluye las archivadas (solo admin; otro rol → 403) */
  @IsOptional()
  @Transform(parseBool)
  @IsBoolean()
  all: boolean = false;
}
