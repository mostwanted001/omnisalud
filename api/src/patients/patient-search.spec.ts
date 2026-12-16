import {
  containsPattern, escapeLike, parseInternalNumberQuery, PG_INT4_MAX, rutSearchVariant,
} from './patient-search';

describe('patient-search', () => {
  describe('parseInternalNumberQuery', () => {
    it('solo dígitos dentro de integer → número', () => {
      expect(parseInternalNumberQuery('42')).toBe(42);
      expect(parseInternalNumberQuery('007')).toBe(7);
      expect(parseInternalNumberQuery('2147483647')).toBe(PG_INT4_MAX);
    });

    it.each([
      ['con letras', '42a'],
      ['con espacio', '4 2'],
      ['negativo', '-1'],
      ['decimal', '1.5'],
      ['con puntos (RUT)', '12.345'],
      ['cero', '0'],
      ['solo ceros', '000'],
      ['int4 + 1', '2147483648'],
      ['11 dígitos', '99999999999'],
      ['100 dígitos', '9'.repeat(100)],
      ['ceros y luego enorme', `000${'9'.repeat(20)}`],
      ['vacío', ''],
    ])('null: %s', (_label, q) => {
      expect(parseInternalNumberQuery(q)).toBeNull();
    });
  });

  describe('escapeLike', () => {
    it('escapa %, _ y \\ (la barra primero, sin duplicar)', () => {
      expect(escapeLike('100%')).toBe('100\\%');
      expect(escapeLike('a_b')).toBe('a\\_b');
      expect(escapeLike('c:\\x')).toBe('c:\\\\x');
      expect(escapeLike('\\%_')).toBe('\\\\\\%\\_');
    });

    it('deja intacto el texto sin comodines', () => {
      expect(escapeLike('Pérez')).toBe('Pérez');
    });
  });

  it('containsPattern envuelve con % el texto escapado', () => {
    expect(containsPattern('50%')).toBe('%50\\%%');
    expect(containsPattern('%')).toBe('%\\%%');
  });

  describe('rutSearchVariant', () => {
    it('RUT completo válido → forma normalizada', () => {
      expect(rutSearchVariant('12.345.678-5')).toBe('12345678-5');
      expect(rutSearchVariant('10000013k')).toBe('10000013-K');
    });

    it('RUT parcial con puntos → sin puntos', () => {
      expect(rutSearchVariant('12.345')).toBe('12345');
      expect(rutSearchVariant('12.345.678-')).toBe('12345678-');
    });

    it('null si no parece RUT o si ya está normalizado', () => {
      expect(rutSearchVariant('Pérez')).toBeNull();
      expect(rutSearchVariant('12345678-5')).toBeNull();
      expect(rutSearchVariant('12345')).toBeNull();
      expect(rutSearchVariant('%')).toBeNull();
    });
  });
});
