// Tests de shared/src/rut.ts (shared no tiene runner propio: corren con `npm run test` de api).
// RUTs sintéticos: números generados solo por su dígito verificador, sin datos asociados.
import {
  computeRutCheckDigit, formatRut, isNormalizedRut, isValidRut, normalizeRut,
  RUT_NORMALIZED_PATTERN,
} from '../../../shared/src/rut';

describe('shared/rut', () => {
  describe('computeRutCheckDigit (módulo 11)', () => {
    it.each([
      ['12345678', '5'],
      ['10000004', '0'],
      ['10000013', 'K'],
      ['10000000', '8'],
      ['1', '9'],
    ])('%s → %s', (body, dv) => {
      expect(computeRutCheckDigit(body)).toBe(dv);
    });

    it('rechaza un cuerpo con caracteres no numéricos', () => {
      expect(() => computeRutCheckDigit('12a')).toThrow();
    });
  });

  describe('normalizeRut', () => {
    it.each([
      ['12.345.678-5', '12345678-5'],
      ['12345678-5', '12345678-5'],
      ['123456785', '12345678-5'],
      ['  12.345.678-5  ', '12345678-5'],
      ['10.000.013-k', '10000013-K'],
      ['10000013K', '10000013-K'],
      ['010000004-0', '10000004-0'], // ceros a la izquierda fuera
      ['1-9', '1-9'],
    ])('%j → %s', (input, expected) => {
      expect(normalizeRut(input)).toBe(expected);
    });

    it.each([
      ['dígito verificador incorrecto', '12.345.678-9'],
      ['K donde corresponde dígito', '12345678-K'],
      ['vacío', ''],
      ['solo guion', '-'],
      ['cuerpo cero', '0-0'],
      ['cuerpo de 9 dígitos', '123456789-0'],
      ['letras', 'abc'],
      ['guion doble', '12345678--5'],
      ['espacios internos', '12 345 678-5'],
      ['demasiado largo', '1'.repeat(25)],
    ])('inválido: %s', (_label, input) => {
      expect(normalizeRut(input)).toBeNull();
      expect(isValidRut(input)).toBe(false);
    });

    it('no acepta valores que no son string', () => {
      expect(normalizeRut(undefined as unknown as string)).toBeNull();
      expect(normalizeRut(12345678 as unknown as string)).toBeNull();
    });
  });

  it('isNormalizedRut: solo la forma guardada y con DV correcto', () => {
    expect(isNormalizedRut('12345678-5')).toBe(true);
    expect(isNormalizedRut('12.345.678-5')).toBe(false);
    expect(isNormalizedRut('10000013-k')).toBe(false);
    expect(isNormalizedRut('12345678-9')).toBe(false);
  });

  it('RUT_NORMALIZED_PATTERN (mismo del CHECK de la base) acepta la forma normalizada', () => {
    const re = new RegExp(RUT_NORMALIZED_PATTERN);
    expect(re.test('12345678-5')).toBe(true);
    expect(re.test('10000013-K')).toBe(true);
    expect(re.test('012345678-5')).toBe(false);
    expect(re.test('12.345.678-5')).toBe(false);
  });

  it('formatRut agrega puntos', () => {
    expect(formatRut('123456785')).toBe('12.345.678-5');
    expect(formatRut('1-9')).toBe('1-9');
    expect(formatRut('12345678-0')).toBeNull();
  });
});
