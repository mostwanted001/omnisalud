import { BRANCH_LIMITS as L } from '../../../../shared/src/branches';
import { LoosePhoneField, OptionalText, RequiredText } from '../../common/dto-fields';

/**
 * Alta de sucursal. id, clinicId, isMain, isActive y fechas los pone la API: si
 * vienen en el body, ValidationPipe responde 400 (forbidNonWhitelisted).
 */
export class CreateBranchDto {
  @RequiredText(L.name, 'create')
  name!: string;

  @OptionalText(L.address)
  address?: string | null;

  @OptionalText(L.commune)
  commune?: string | null;

  @OptionalText(L.city)
  city?: string | null;

  @LoosePhoneField(L.phone)
  phone?: string | null;
}
