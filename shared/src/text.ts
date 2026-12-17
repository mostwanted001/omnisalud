/**
 * Reglas comunes de los campos de texto: cómo se cuenta el largo y qué caracteres no
 * se aceptan. TypeScript puro, sin dependencias: la API y los formularios deben usar
 * estas funciones para que un texto válido en uno no falle en el otro ni en la base.
 */

/**
 * Largo en code points, igual que char_length() de Postgres (los CHECK de largo).
 * No es value.length (unidades UTF-16: "😀" mide 2) ni cuenta caracteres visibles:
 * "❤️" es U+2764 + U+FE0F y mide 2, aunque se vea como uno.
 */
export function textLength(value: string): number {
  return [...value].length;
}

/** Categoría Cc de Unicode: U+0000–U+001F, U+007F y U+0080–U+009F */
const CONTROL_RE = /\p{Cc}/u;
/** Lo mismo, menos tabulación, salto de línea y retorno de carro */
const CONTROL_EXCEPT_LINE_BREAKS_RE = /(?![\t\n\r])\p{Cc}/u;

/**
 * true si el texto trae caracteres de control. Postgres no admite U+0000 en text, y los
 * demás no tienen sentido en un nombre o una dirección.
 * `multiline`: campos de varias líneas (notas), donde \t, \n y \r sí son válidos.
 */
export function hasControlChars(value: string, options: { multiline?: boolean } = {}): boolean {
  return (options.multiline ? CONTROL_EXCEPT_LINE_BREAKS_RE : CONTROL_RE).test(value);
}
