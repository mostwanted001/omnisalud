/**
 * Transformaciones y decoradores de validación genéricos, compartidos por los
 * DTOs de los distintos módulos. Los específicos de un dominio viven en su módulo.
 *
 * Modo 'create': el campo obligatorio debe venir.
 * Modo 'update': el campo puede omitirse; si viene, se valida igual (y no acepta null).
 * Los campos opcionales aceptan null (o "" tras el trim) para vaciarlos.
 */
import { applyDecorators } from '@nestjs/common';
import { Transform, type TransformFnParams } from 'class-transformer';
import { IsOptional, IsString, Matches, ValidateBy, ValidateIf } from 'class-validator';
import { LOOSE_PHONE_PATTERN } from '../../../shared/src/patients';
import { hasControlChars, textLength } from '../../../shared/src/text';

export type FieldMode = 'create' | 'update';

interface TextOptions {
  /** Campo de varias líneas: admite \t, \n y \r */
  multiline?: boolean;
}

/**
 * Regla común de todo texto que llega a la base: string sin caracteres de control y de
 * largo min..max, contado igual que Postgres. Usar esto en vez de MaxLength/MinLength:
 * class-validator descuenta los selectores de variación (U+FE0F) y char_length() no, así
 * que un texto podía pasar el DTO y fallar en el CHECK.
 */
export function Text(max: number, { min = 0, multiline = false }: TextOptions & { min?: number } = {}) {
  return applyDecorators(
    IsString(),
    ValidateBy({
      name: 'textLength',
      validator: {
        validate: (value: unknown) => {
          if (typeof value !== 'string') return false;
          const length = textLength(value);
          return length >= min && length <= max;
        },
        defaultMessage: () =>
          min > 0
            ? `$property debe tener entre ${min} y ${max} caracteres`
            : `$property debe tener como máximo ${max} caracteres`,
      },
    }),
    ValidateBy({
      name: 'noControlChars',
      validator: {
        validate: (value: unknown) => typeof value === 'string' && !hasControlChars(value, { multiline }),
        defaultMessage: () => '$property contiene caracteres no permitidos',
      },
    }),
  );
}

export const trim = ({ value }: TransformFnParams): unknown =>
  typeof value === 'string' ? value.trim() : value;

/** "" o solo espacios → null (vaciar el campo); otros strings, con trim */
export const trimToNull = ({ value }: TransformFnParams): unknown => {
  if (typeof value !== 'string') return value;
  const t = value.trim();
  return t === '' ? null : t;
};

/** Solo "true" o "false" (texto de la query); cualquier otra cosa queda tal cual y falla IsBoolean */
export const parseBool = ({ value }: { value: unknown }): unknown =>
  value === 'true' ? true : value === 'false' ? false : value;

/** En update el campo es opcional, pero si viene (incluido null) se valida */
const presentIfUpdate = (mode: FieldMode) =>
  mode === 'update' ? [ValidateIf((_o: object, v: unknown) => v !== undefined)] : [];

/** Campo de texto obligatorio (con trim, 1..max) */
export function RequiredText(max: number, mode: FieldMode) {
  return applyDecorators(...presentIfUpdate(mode), Transform(trim), Text(max, { min: 1 }));
}

/** Campo de texto opcional (con trim; "" → null; null permitido) */
export function OptionalText(max: number, options: TextOptions = {}) {
  return applyDecorators(IsOptional(), Transform(trimToNull), Text(max, options));
}

/** Teléfono libre (fijo, apoderado, sucursal): dígitos y separadores comunes */
export function LoosePhoneField(max: number) {
  return applyDecorators(
    OptionalText(max),
    Matches(new RegExp(LOOSE_PHONE_PATTERN), { message: '$property no es un teléfono válido' }),
  );
}
