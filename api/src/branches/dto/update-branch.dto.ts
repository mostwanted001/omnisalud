import { BRANCH_LIMITS as L } from '../../../../shared/src/branches';
import { LoosePhoneField, OptionalText, RequiredText } from '../../common/dto-fields';

/**
 * Edición parcial. Los opcionales aceptan null para vaciarlos; name no. isActive se
 * cambia con archive/unarchive, e id, clinicId e isMain no se editan (400 si vienen).
 */
export class UpdateBranchDto {
  @RequiredText(L.name, 'update')
  name?: string;

  @OptionalText(L.address)
  address?: string | null;

  @OptionalText(L.commune)
  commune?: string | null;

  @OptionalText(L.city)
  city?: string | null;

  @LoosePhoneField(L.phone)
  phone?: string | null;
}
