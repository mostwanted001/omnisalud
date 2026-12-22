/**
 * Prestaciones y aranceles: valores de enums, límites, cálculo del precio y forma de
 * las respuestas de la API. TypeScript puro, sin dependencias.
 *
 * Los límites se usan en los DTOs, en los CHECKs de la base (schema.ts) y en los
 * formularios: cambiarlos exige una migración nueva.
 */

export const SERVICE_KINDS = ['clinical', 'laboratory'] as const;
export type ServiceKind = (typeof SERVICE_KINDS)[number];

/** fixed: precio en pesos. vr: unidades multiplicadas por el V.R. del arancel. */
export const PRICING_MODES = ['fixed', 'vr'] as const;
export type PricingMode = (typeof PRICING_MODES)[number];

/** Largo máximo de cada campo de texto, medido con textLength() (ver text.ts) */
export const SERVICE_LIMITS = {
  categoryName: 100,
  name: 200,
  code: 30,
  priceListName: 100,
} as const;

export const SERVICE_MAX_DURATION_MIN = 1440; // 24 horas
export const SERVICE_CATEGORY_MAX_SORT_ORDER = 10_000;
/** Precio fijo máximo en pesos (cabe en un integer de Postgres) */
export const PRICE_CLP_MAX = 1_000_000_000;
/** V.R. (valor de referencia) máximo de un arancel, en pesos */
export const VR_VALUE_CLP_MAX = 10_000_000;
/** Unidades V.R. máximas de una prestación, con 2 decimales */
export const VR_UNITS_MAX = 99_999.99;

/** Máximo de prestaciones por consulta en GET /prices/effective */
export const EFFECTIVE_PRICES_MAX_SERVICES = 100;

export const SERVICE_SEARCH_MAX_LENGTH = 100;
export const SERVICE_LIST_DEFAULT_LIMIT = 20;
export const SERVICE_LIST_MAX_LIMIT = 50;

// ---------------------------------------------------------------------------
// Reglas
// ---------------------------------------------------------------------------

/** true si es un número finito con 2 decimales como máximo */
export function hasMaxTwoDecimals(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && Math.round(value * 100) / 100 === value;
}

/** Vigencia de un arancel: ambas fechas (YYYY-MM-DD) inclusive; null = sin límite */
export function isWithinValidity(validFrom: string | null, validTo: string | null, today: string): boolean {
  return (validFrom === null || validFrom <= today) && (validTo === null || today <= validTo);
}

export interface PriceDefinition {
  pricingMode: PricingMode;
  priceClp: number | null;
  vrUnits: number | null;
}

/**
 * Precio final en pesos. Única implementación del cálculo: la usan la API y las apps.
 * - fixed: priceClp.
 * - vr: vrUnits × vrValueClp, redondeado al peso (.5 hacia arriba). Se calcula en
 *   centésimas enteras: 1.15 × 100 no es exacto en coma flotante, 115 × 100 sí. El
 *   máximo (9.999.999 × 10.000.000) cabe en un entero seguro.
 * null si falta el dato que el modo necesita (p. ej. vr en un arancel sin V.R.).
 */
export function effectivePriceClp(price: PriceDefinition, vrValueClp: number | null): number | null {
  if (price.pricingMode === 'fixed') return price.priceClp;
  if (price.vrUnits === null || vrValueClp === null) return null;
  const hundredths = Math.round(price.vrUnits * 100) * vrValueClp;
  return Math.floor((hundredths + 50) / 100);
}

// ---------------------------------------------------------------------------
// Forma de las respuestas (JSON de la API)
// ---------------------------------------------------------------------------

/** GET /service-categories (lista), POST, PATCH, archive y unarchive */
export interface ServiceCategory {
  id: string;
  name: string;
  sortOrder: number;
  isActive: boolean;
  createdAt: string; // ISO 8601
  updatedAt: string; // ISO 8601
}

/** GET /services (ítems), POST, PATCH, archive y unarchive */
export interface Service {
  id: string;
  categoryId: string;
  name: string;
  code: string | null;
  kind: ServiceKind;
  durationMin: number | null;
  isActive: boolean;
  createdAt: string; // ISO 8601
  updatedAt: string; // ISO 8601
}

export interface ServiceListResponse {
  items: Service[];
  total: number;
  page: number;
  limit: number;
}

/** GET /price-lists (lista) y /:id, POST, PATCH, archive y unarchive */
export interface PriceList {
  id: string;
  name: string;
  /** null: arancel de la clínica; si no, del profesional indicado (userId) */
  professionalId: string | null;
  isDefault: boolean;
  validFrom: string | null; // YYYY-MM-DD
  validTo: string | null; // YYYY-MM-DD
  vrValueClp: number | null;
  isActive: boolean;
  createdAt: string; // ISO 8601
  updatedAt: string; // ISO 8601
}

/** Arancel del que sale un precio */
export interface PriceSource {
  sourcePriceListId: string;
  sourcePriceListName: string;
}

/** missing_vr_value: el ítem es por V.R. y el arancel no tiene V.R. */
export type PriceListItemNullReason = 'missing_vr_value';

/** GET /price-lists/:id/items (lista) y PUT /price-lists/:id/items/:serviceId */
export interface PriceListItem extends PriceDefinition, PriceSource {
  service: {
    id: string;
    name: string;
    code: string | null;
    kind: ServiceKind;
    isActive: boolean;
    category: { id: string; name: string };
  };
  allowsDiscount: boolean;
  effectivePriceClp: number | null;
  /** null cuando hay precio */
  nullPriceReason: PriceListItemNullReason | null;
}

/** GET /prices/effective: un elemento por prestación, en el orden pedido */
export type EffectivePrice =
  | (PriceSource & {
      serviceId: string;
      pricingMode: PricingMode;
      allowsDiscount: boolean;
      effectivePriceClp: number;
      nullPriceReason: null;
    })
  | {
      serviceId: string;
      sourcePriceListId: null;
      sourcePriceListName: null;
      pricingMode: null;
      allowsDiscount: null;
      effectivePriceClp: null;
      /** La prestación no tiene precio en ninguno de los aranceles aplicables */
      nullPriceReason: 'not_priced';
    };
