/** Decoradores de validación propios de prestaciones y aranceles (genéricos en common/dto-fields) */
import { applyDecorators } from '@nestjs/common';
import { Transform, type TransformFnParams } from 'class-transformer';
import { IsBoolean, IsInt, IsOptional, IsUUID, Max, Min, ValidateBy, ValidateIf } from 'class-validator';
import { isIsoDate } from '../../../../shared/src/patients';
import { hasMaxTwoDecimals } from '../../../../shared/src/services';
import { trimToNull } from '../../common/dto-fields';

/** En minúsculas, como los devuelve Postgres: se comparan con el userId del ctx */
export const lowercase = ({ value }: TransformFnParams): unknown =>
  typeof value === 'string' ? value.toLowerCase() : value;

/** Puede omitirse, pero si viene se valida (null incluido, que se rechaza) */
export const OptionalNotNull = () => ValidateIf((_o: object, v: unknown) => v !== undefined);

/** UUID opcional, normalizado a minúsculas. null equivale a omitirlo. */
export function OptionalUuid() {
  return applyDecorators(IsOptional(), Transform(lowercase), IsUUID());
}

/** Booleano opcional del body: sin coerción y sin null */
export function OptionalBoolean() {
  return applyDecorators(OptionalNotNull(), IsBoolean());
}

/** Entero opcional del body, sin coerción desde texto; null para vaciarlo */
export function OptionalInt(min: number, max: number) {
  return applyDecorators(IsOptional(), IsInt(), Min(min), Max(max));
}

/** Fecha YYYY-MM-DD opcional; null (o "") para vaciarla */
export function OptionalIsoDate() {
  return applyDecorators(
    IsOptional(),
    Transform(trimToNull),
    ValidateBy({
      name: 'isIsoDate',
      validator: {
        validate: (value: unknown) => isIsoDate(value),
        defaultMessage: () => '$property debe ser una fecha válida YYYY-MM-DD',
      },
    }),
  );
}

/**
 * Número con 2 decimales como máximo. No se usa IsNumber({ maxDecimalPlaces }): cuenta los
 * decimales del texto y deja pasar notación exponencial (1e-7).
 */
export function OptionalTwoDecimals(min: number, max: number) {
  return applyDecorators(
    IsOptional(),
    ValidateBy({
      name: 'maxTwoDecimals',
      validator: {
        validate: (value: unknown) => hasMaxTwoDecimals(value),
        defaultMessage: () => '$property debe ser un número con 2 decimales como máximo',
      },
    }),
    Min(min),
    Max(max),
  );
}
