/**
 * Decoradores de validación por campo, compartidos por CreatePatientDto y
 * UpdatePatientDto. Las reglas (límites, enums, normalizadores) vienen de
 * shared/ para que la web, la app y la base usen exactamente las mismas.
 *
 * Modo 'create': el campo obligatorio debe venir.
 * Modo 'update': el campo puede omitirse; si viene, se valida igual (y no acepta null).
 * Los campos opcionales aceptan null (o "" tras el trim) para vaciarlos.
 */
import { applyDecorators } from '@nestjs/common';
import { Transform, type TransformFnParams } from 'class-transformer';
import {
  IsDefined, IsEmail, IsIn, IsOptional, IsString, Matches, MaxLength, MinLength,
  ValidateBy, ValidateIf, type ValidationArguments,
} from 'class-validator';
import {
  E164_PATTERN, LOOSE_PHONE_PATTERN, PATIENT_DOCUMENT_TYPES, PATIENT_INSURANCES,
  PATIENT_LIMITS, PATIENT_SEXES, isPlausibleBirthDate, normalizeDocumentNumber,
  normalizeMobilePhone, todayInTimeZone,
} from '../../../../shared/src/patients';

export type FieldMode = 'create' | 'update';

const trim = ({ value }: TransformFnParams): unknown =>
  typeof value === 'string' ? value.trim() : value;

/** "" o solo espacios → null (vaciar el campo); otros strings, con trim */
const trimToNull = ({ value }: TransformFnParams): unknown => {
  if (typeof value !== 'string') return value;
  const t = value.trim();
  return t === '' ? null : t;
};

/** En update el campo es opcional, pero si viene (incluido null) se valida */
const presentIfUpdate = (mode: FieldMode) =>
  mode === 'update' ? [ValidateIf((_o: object, v: unknown) => v !== undefined)] : [];

/** Campo de texto obligatorio (con trim, 1..max) */
export function RequiredText(max: number, mode: FieldMode) {
  return applyDecorators(
    ...presentIfUpdate(mode),
    Transform(trim),
    IsString(),
    MinLength(1),
    MaxLength(max),
  );
}

/** Campo de texto opcional (con trim; "" → null; null permitido) */
export function OptionalText(max: number) {
  return applyDecorators(IsOptional(), Transform(trimToNull), IsString(), MaxLength(max));
}

/**
 * Documento: en update, document_type y document_number viajan juntos (la
 * validación del número depende del tipo). null nunca se acepta.
 */
const documentPair = (mode: FieldMode) =>
  mode === 'update'
    ? [
        ValidateIf(
          (o: { documentType?: unknown; documentNumber?: unknown }) =>
            o.documentType !== undefined || o.documentNumber !== undefined,
        ),
        IsDefined({ message: 'documentType y documentNumber se envían juntos' }),
      ]
    : [];

export function DocumentTypeField(mode: FieldMode) {
  return applyDecorators(...documentPair(mode), IsIn(PATIENT_DOCUMENT_TYPES));
}

/**
 * Número de documento. Si es válido para su tipo se normaliza (RUT: módulo 11,
 * "12345678-5"; pasaporte/otro: mayúsculas). Si no, queda con trim y la
 * validación lo rechaza.
 */
export function DocumentNumberField(mode: FieldMode) {
  return applyDecorators(
    ...documentPair(mode),
    Transform(({ value, obj }: TransformFnParams) => {
      if (typeof value !== 'string') return value;
      const docType = (obj as { documentType?: unknown }).documentType;
      return normalizeDocumentNumber(docType, value) ?? value.trim();
    }),
    IsString(),
    MaxLength(PATIENT_LIMITS.documentNumber),
    ValidateBy({
      name: 'isPatientDocumentNumber',
      validator: {
        validate: (value: unknown, args?: ValidationArguments) => {
          const docType = (args?.object as { documentType?: unknown } | undefined)?.documentType;
          return typeof value === 'string' && normalizeDocumentNumber(docType, value) === value;
        },
        defaultMessage: () => 'documentNumber no es válido para el tipo de documento',
      },
    }),
  );
}

export function BirthDateField() {
  return applyDecorators(
    IsOptional(),
    Transform(trimToNull),
    ValidateBy({
      name: 'isPlausibleBirthDate',
      validator: {
        validate: (value: unknown) => isPlausibleBirthDate(value, todayInTimeZone()),
        defaultMessage: () =>
          'birthDate debe ser una fecha YYYY-MM-DD desde 1900-01-01 y no futura',
      },
    }),
  );
}

/** Celular en E.164 (Chile: +569XXXXXXXX). Ver normalizeMobilePhone en shared. */
export function MobilePhoneField() {
  return applyDecorators(
    IsOptional(),
    Transform((p: TransformFnParams) => {
      const v = trimToNull(p);
      return typeof v === 'string' ? (normalizeMobilePhone(v) ?? v) : v;
    }),
    IsString(),
    MaxLength(PATIENT_LIMITS.mobilePhone),
    Matches(new RegExp(E164_PATTERN), {
      message: 'mobilePhone debe ser un celular válido en formato E.164 (ej.: +56912345678)',
    }),
    ValidateBy({
      name: 'isMobilePhone',
      validator: {
        validate: (value: unknown) => normalizeMobilePhone(value) === value,
        defaultMessage: () =>
          'mobilePhone debe ser un celular válido en formato E.164 (ej.: +56912345678)',
      },
    }),
  );
}

/** Teléfono libre (fijo, apoderado): dígitos y separadores comunes */
export function LoosePhoneField(max: number) {
  return applyDecorators(
    OptionalText(max),
    Matches(new RegExp(LOOSE_PHONE_PATTERN), { message: '$property no es un teléfono válido' }),
  );
}

export function EmailField() {
  return applyDecorators(
    IsOptional(),
    Transform((p: TransformFnParams) => {
      const v = trimToNull(p);
      return typeof v === 'string' ? v.toLowerCase() : v;
    }),
    IsString(),
    MaxLength(PATIENT_LIMITS.email),
    IsEmail(),
  );
}

export function SexField() {
  return applyDecorators(IsOptional(), IsIn(PATIENT_SEXES));
}

export function InsuranceField() {
  return applyDecorators(IsOptional(), IsIn(PATIENT_INSURANCES));
}
