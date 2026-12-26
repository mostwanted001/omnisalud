export type {
  ServiceKind, PricingMode, ServiceCategory, Service, ServiceListResponse,
  PriceList, PriceListItem, EffectivePrice,
} from '@shared/services';
export {
  SERVICE_KINDS, PRICING_MODES, SERVICE_LIMITS, SERVICE_MAX_DURATION_MIN,
  PRICE_CLP_MAX, VR_VALUE_CLP_MAX, VR_UNITS_MAX, effectivePriceClp, isWithinValidity,
} from '@shared/services';

export const KIND_LABEL = { clinical: 'Acción clínica', laboratory: 'Laboratorio' } as const;
export const MODE_LABEL = { fixed: 'Precio fijo', vr: 'Por V.R.' } as const;

export interface ServiceQuery {
  q?: string;
  categoryId?: string;
  archived?: boolean;
  page?: number;
  limit?: number;
}

export interface CreateServiceDto {
  categoryId: string;
  name: string;
  code?: string | null;
  kind: 'clinical' | 'laboratory';
  durationMin?: number | null;
}
export type UpdateServiceDto = Partial<Omit<CreateServiceDto, 'kind'>>;

export interface CreatePriceListDto {
  name: string;
  professionalId?: string | null;
  isDefault?: boolean;
  validFrom?: string | null;
  validTo?: string | null;
  vrValueClp?: number | null;
}
export type UpdatePriceListDto = Partial<Omit<CreatePriceListDto, 'professionalId'>>;

export type PutItemDto =
  | { pricingMode: 'fixed'; priceClp: number; allowsDiscount?: boolean }
  | { pricingMode: 'vr'; vrUnits: number; allowsDiscount?: boolean };