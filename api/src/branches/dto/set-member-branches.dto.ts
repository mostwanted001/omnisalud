import { Transform } from 'class-transformer';
import { ArrayMaxSize, ArrayUnique, IsArray, IsUUID } from 'class-validator';
import { MEMBER_BRANCHES_MAX } from '../../../../shared/src/branches';

/** En minúsculas, como los devuelve Postgres: "A..." y "a..." son el mismo UUID */
const lowercaseItems = ({ value }: { value: unknown }): unknown =>
  Array.isArray(value)
    ? value.map((v: unknown) => (typeof v === 'string' ? v.toLowerCase() : v))
    : value;

/** PUT /members/:userId/branches. [] es válido: quita el acceso a todas. */
export class SetMemberBranchesDto {
  @Transform(lowercaseItems)
  @IsArray()
  @ArrayMaxSize(MEMBER_BRANCHES_MAX)
  @ArrayUnique()
  @IsUUID(undefined, { each: true })
  branchIds!: string[];
}
