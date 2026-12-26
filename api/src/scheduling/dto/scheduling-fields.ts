/** Decoradores de validación propios de la agenda (genéricos en common/dto-fields) */
import { applyDecorators } from '@nestjs/common';
import { Transform } from 'class-transformer';
import { IsInt, IsUUID, Max, Min, ValidateBy } from 'class-validator';
import { isInstant, isLocalTime, isSchedulingDate } from '../../../../shared/src/scheduling';
import type { FieldMode } from '../../common/dto-fields';
import { lowercase, OptionalNotNull } from '../../pricing/dto/pricing-fields';

/** En update el campo puede omitirse; si viene (null incluido) se valida */
const presentIfUpdate = (mode: FieldMode) => (mode === 'update' ? [OptionalNotNull()] : []);

const matches = (name: string, validate: (value: unknown) => boolean, message: string) =>
  ValidateBy({ name, validator: { validate, defaultMessage: () => message } });

/** UUID obligatorio, normalizado a minúsculas (se compara con ids de la base) */
export function RequiredUuid() {
  return applyDecorators(Transform(lowercase), IsUUID());
}

/** Entero del body, sin coerción desde texto y sin null */
export function IntField(min: number, max: number, mode: FieldMode) {
  return applyDecorators(...presentIfUpdate(mode), IsInt(), Min(min), Max(max));
}

/** Hora local HH:mm */
export function LocalTimeField(mode: FieldMode) {
  return applyDecorators(
    ...presentIfUpdate(mode),
    matches('isLocalTime', isLocalTime, '$property debe ser una hora HH:mm entre 00:00 y 23:59'),
  );
}

/** Día local YYYY-MM-DD */
export const LocalDateField = () =>
  matches('isSchedulingDate', isSchedulingDate, '$property debe ser una fecha válida YYYY-MM-DD');

/** Instante ISO 8601 con zona explícita */
export const InstantField = () =>
  matches('isInstant', isInstant, '$property debe ser una fecha y hora ISO 8601 con zona (Z o ±hh:mm)');
