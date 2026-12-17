// Tests de shared/src/text.ts (shared no tiene runner propio)
import { hasControlChars, textLength } from '../../../shared/src/text';

// Los caracteres invisibles van por código para que se vean en el archivo
const cp = String.fromCodePoint;
const HEART = cp(0x2764, 0xfe0f); // ❤ + selector de variación
const DOCTOR = cp(0x1f469, 0x200d, 0x2695, 0xfe0f); // un solo emoji visible

describe('textLength (igual que char_length de Postgres)', () => {
  it.each([
    ['vacío', '', 0],
    ['tildes y ñ compuestas', 'Ñandú', 5],
    ['emoji de 2 unidades UTF-16', cp(0x1f600), 1],
    ['corazón con selector de variación', HEART, 2],
    ['é descompuesta (e + tilde)', `e${cp(0x301)}`, 2],
    ['emoji compuesto con ZWJ', DOCTOR, 4],
  ])('%s', (_n, value, expected) => {
    expect(textLength(value)).toBe(expected);
  });
});

describe('hasControlChars', () => {
  it.each([0x00, 0x01, 0x08, 0x1b, 0x1f, 0x7f, 0x80, 0x9f])(
    'U+%i se rechaza también en campos de varias líneas', (code) => {
      expect(hasControlChars(`a${cp(code)}b`)).toBe(true);
      expect(hasControlChars(`a${cp(code)}b`, { multiline: true })).toBe(true);
    },
  );

  it.each(['\t', '\n', '\r'])('%j solo se acepta en campos de varias líneas', (c) => {
    expect(hasControlChars(`a${c}b`)).toBe(true);
    expect(hasControlChars(`a${c}b`, { multiline: true })).toBe(false);
  });

  it('un salto de línea no tapa a otro carácter de control', () => {
    expect(hasControlChars(`línea 1\nlínea${cp(0)} 2`, { multiline: true })).toBe(true);
  });

  it.each([
    ['vacío', ''],
    ['tildes, ñ y apóstrofo', `José Ñuñoa-O${cp(0x2019)}Higgins`],
    ['emojis', `${HEART} ${DOCTOR}`],
    ['espacio duro', cp(0xa0)],
  ])('no marca: %s', (_n, value) => {
    expect(hasControlChars(value)).toBe(false);
  });
});
