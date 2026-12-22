import { SERVICE_LIMITS as L, VR_VALUE_CLP_MAX } from '../../../../shared/src/services';
import { RequiredText } from '../../common/dto-fields';
import { ArchivedQueryDto } from './archived-query.dto';
import { OptionalBoolean, OptionalInt, OptionalIsoDate, OptionalUuid } from './pricing-fields';

/** PATCH /price-lists/:id. professionalId es inmutable: si viene, 400. */
export class UpdatePriceListDto {
  @RequiredText(L.priceListName, 'update')
  name?: string;

  @OptionalBoolean()
  isDefault?: boolean;

  @OptionalIsoDate()
  validFrom?: string | null;

  @OptionalIsoDate()
  validTo?: string | null;

  @OptionalInt(1, VR_VALUE_CLP_MAX)
  vrValueClp?: number | null;
}

/** POST /price-lists */
export class CreatePriceListDto {
  @RequiredText(L.priceListName, 'create')
  name!: string;

  /** null u omitido: arancel de la clínica. Si lo crea un dentist, se ignora: es suyo. */
  @OptionalUuid()
  professionalId?: string | null;

  @OptionalBoolean()
  isDefault?: boolean;

  @OptionalIsoDate()
  validFrom?: string | null;

  @OptionalIsoDate()
  validTo?: string | null;

  @OptionalInt(1, VR_VALUE_CLP_MAX)
  vrValueClp?: number | null;
}

/** GET /price-lists?professionalId=&archived= */
export class ListPriceListsQueryDto extends ArchivedQueryDto {
  @OptionalUuid()
  professionalId?: string;
}
