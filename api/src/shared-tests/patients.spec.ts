// Tests de shared/src/patients.ts (corren con `npm run test` de api). Datos inventados.
import {
  isIsoDate, isPlausibleBirthDate, normalizeDocumentNumber, normalizeMobilePhone,
  todayInTimeZone,
} from '../../../shared/src/patients';

describe('shared/patients', () => {
  describe('normalizeDocumentNumber', () => {
    it('rut: valida módulo 11 y normaliza', () => {
      expect(normalizeDocumentNumber('rut', '12.345.678-5')).toBe('12345678-5');
      expect(normalizeDocumentNumber('rut', '12.345.678-4')).toBeNull();
    });

    it('pasaporte/otro: trim, espacios colapsados y mayúsculas', () => {
      expect(normalizeDocumentNumber('pasaporte', '  ab 123   456 ')).toBe('AB 123 456');
      expect(normalizeDocumentNumber('otro', 'dni-12.345/6')).toBe('DNI-12.345/6');
    });

    it('rechaza tipo desconocido, vacío, caracteres raros y largo excesivo', () => {
      expect(normalizeDocumentNumber('cedula', '123')).toBeNull();
      expect(normalizeDocumentNumber(undefined, '123')).toBeNull();
      expect(normalizeDocumentNumber('pasaporte', '   ')).toBeNull();
      expect(normalizeDocumentNumber('pasaporte', 'AB<script>')).toBeNull();
      expect(normalizeDocumentNumber('pasaporte', '-AB123')).toBeNull();
      expect(normalizeDocumentNumber('otro', 'A'.repeat(21))).toBeNull();
      expect(normalizeDocumentNumber('otro', 123)).toBeNull();
    });
  });

  describe('normalizeMobilePhone', () => {
    it.each([
      ['+56912345678', '+56912345678'],
      ['+56 9 1234 5678', '+56912345678'],
      ['56912345678', '+56912345678'],
      ['912345678', '+56912345678'],
      ['9-1234-5678', '+56912345678'],
      ['+54 9 11 1234 5678', '+5491112345678'], // otro país, E.164 válido
      ['+1 (555) 010-0000', '+15550100000'],
    ])('%j → %s', (input, expected) => {
      expect(normalizeMobilePhone(input)).toBe(expected);
    });

    it.each([
      ['fijo chileno', '+56221234567'],
      ['celular chileno corto', '+5691234567'],
      ['sin + y sin formato chileno', '12345678'],
      ['código de país 0', '+0912345678'],
      ['demasiados dígitos', '+1234567890123456'],
      ['letras', '+56 9 ABCD 5678'],
      ['vacío', ''],
      ['no string', 912345678],
    ])('inválido: %s', (_label, input) => {
      expect(normalizeMobilePhone(input)).toBeNull();
    });
  });

  describe('fechas', () => {
    it('isIsoDate exige fechas reales del calendario', () => {
      expect(isIsoDate('2024-02-29')).toBe(true);
      expect(isIsoDate('2023-02-29')).toBe(false);
      expect(isIsoDate('2020-13-01')).toBe(false);
      expect(isIsoDate('2020-1-01')).toBe(false);
      expect(isIsoDate('2020-01-01T00:00:00Z')).toBe(false);
    });

    it('isPlausibleBirthDate: desde 1900-01-01 y no futura', () => {
      const today = '2026-12-10';
      expect(isPlausibleBirthDate('1900-01-01', today)).toBe(true);
      expect(isPlausibleBirthDate('2026-12-10', today)).toBe(true);
      expect(isPlausibleBirthDate('2026-12-11', today)).toBe(false);
      expect(isPlausibleBirthDate('1899-12-31', today)).toBe(false);
      expect(isPlausibleBirthDate(null, today)).toBe(false);
    });

    it('todayInTimeZone usa la zona indicada (Chile va detrás de UTC)', () => {
      // 2026-12-10 02:00 UTC = 2026-12-09 23:00 en Santiago (UTC-3 en verano)
      const now = new Date(Date.UTC(2026, 11, 10, 2, 0, 0));
      expect(todayInTimeZone('America/Santiago', now)).toBe('2026-12-09');
      expect(todayInTimeZone('UTC', now)).toBe('2026-12-10');
    });
  });
});
