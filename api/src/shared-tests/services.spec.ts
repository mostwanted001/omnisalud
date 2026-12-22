// Tests de shared/src/services.ts: cálculo del precio y vigencias
import {
  effectivePriceClp, hasMaxTwoDecimals, isWithinValidity, PRICE_CLP_MAX, VR_UNITS_MAX, VR_VALUE_CLP_MAX,
} from '../../../shared/src/services';

const vr = (vrUnits: number) => ({ pricingMode: 'vr' as const, priceClp: null, vrUnits });
const fixed = (priceClp: number) => ({ pricingMode: 'fixed' as const, priceClp, vrUnits: null });

describe('effectivePriceClp', () => {
  it.each([0, 1, 25_000, PRICE_CLP_MAX])('fixed: %i, con o sin V.R.', (price) => {
    expect(effectivePriceClp(fixed(price), null)).toBe(price);
    expect(effectivePriceClp(fixed(price), 9_999)).toBe(price);
  });

  it.each([
    [2, 15_000, 30_000],
    [0, 15_000, 0],
    [0.01, 1, 0], // 0,01
    [0.5, 1, 1], // 0,50 sube
    [0.49, 1, 0],
    [1.5, 3, 5], // 4,50 sube
    [2.5, 1, 3], // no es redondeo bancario
    [1.15, 100, 115], // 1.15 * 100 = 114.99999999999999 en coma flotante
    [1.005 + 0.005, 50, 51], // 1.01 × 50 = 50,50
    [8.35, 10, 84], // 83,50 sube
    [0.07, 150, 11], // 10,50 sube
  ])('vr: %d unidades × %i = %i', (units, value, expected) => {
    expect(effectivePriceClp(vr(units), value)).toBe(expected);
  });

  it('vr en los máximos: exacto y dentro de los enteros seguros', () => {
    expect(effectivePriceClp(vr(VR_UNITS_MAX), VR_VALUE_CLP_MAX)).toBe(999_999_900_000);
    // 99.999,99 × 9.999.999 = 999.999.800.000,01
    expect(effectivePriceClp(vr(VR_UNITS_MAX), VR_VALUE_CLP_MAX - 1)).toBe(999_999_800_000);
    expect(Number.isSafeInteger(Math.round(VR_UNITS_MAX * 100) * VR_VALUE_CLP_MAX + 50)).toBe(true);
  });

  it('vr sin V.R. → null', () => {
    expect(effectivePriceClp(vr(2), null)).toBeNull();
  });
});

describe('hasMaxTwoDecimals', () => {
  it.each([0, 1, 0.07, 1.1, 1.15, 8.35, VR_UNITS_MAX])('%d → true', (v) => {
    expect(hasMaxTwoDecimals(v)).toBe(true);
  });

  it.each([0.001, 1.155, 1e-7, 99_999.991, NaN, Infinity, '1.5', null])('%p → false', (v) => {
    expect(hasMaxTwoDecimals(v)).toBe(false);
  });
});

describe('isWithinValidity', () => {
  it.each([
    [null, null, true],
    ['2026-12-22', null, true], // empieza hoy
    ['2026-12-23', null, false],
    [null, '2026-12-22', true], // termina hoy
    [null, '2026-12-21', false],
    ['2026-12-22', '2026-12-22', true],
    ['2026-01-01', '2026-12-31', true],
  ])('%s a %s el 2026-12-22 → %s', (from, to, expected) => {
    expect(isWithinValidity(from, to, '2026-12-22')).toBe(expected);
  });
});
