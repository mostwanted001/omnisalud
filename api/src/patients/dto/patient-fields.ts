/**
 * Decoradores de validación propios de pacientes, compartidos por CreatePatientDto
 * y UpdatePatientDto (los genéricos están en common/dto-fields.ts, donde también se
 * explican los modos). Las reglas (límites, enums, normalizadores) vienen de
 * shared/ para que la web, la app y la base usen exactamente las mismas.
 */
import { applyDecorators } from '@nestjs/common';
import { Transform, type TransformFnParams } from 'class-transformer';
import {
  IsDefined, IsEmail, IsIn, IsOptional, Matches,
  ValidateBy, ValidateIf, type ValidationArguments,
} from 'class-validator';
import {
  E164_PATTERN, PATIENT_DOCUMENT_TYPES, PATIENT_INSURANCES,
  PATIENT_LIMITS, PATIENT_SEXES, isPlausibleBirthDate, normalizeDocumentNumber,
  normalizeMobilePhone, todayInTimeZone,
} from '../../../../shared/src/patients';
import { hasControlChars } from '../../../../shared/src/text';
import { Text, trimToNull, type FieldMode } from '../../common/dto-fields';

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
 * validación lo rechaza. Con caracteres de control no se normaliza: colapsar los
 * espacios ocultaría un "\n" intermedio en vez de rechazarlo.
 */
export function DocumentNumberField(mode: FieldMode) {
  return applyDecorators(
    ...documentPair(mode),
    Transform(({ value, obj }: TransformFnParams) => {
      if (typeof value !== 'string') return value;
      const trimmed = value.trim();
      if (hasControlChars(trimmed)) return trimmed;
      const docType = (obj as { documentType?: unknown }).documentType;
      return normalizeDocumentNumber(docType, trimmed) ?? trimmed;
    }),
    Text(PATIENT_LIMITS.documentNumber),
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
      // Con caracteres de control no se normaliza: quitar separadores los ocultaría
      return typeof v === 'string' && !hasControlChars(v) ? (normalizeMobilePhone(v) ?? v) : v;
    }),
    Text(PATIENT_LIMITS.mobilePhone),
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

export function EmailField() {
  return applyDecorators(
    IsOptional(),
    Transform((p: TransformFnParams) => {
      const v = trimToNull(p);
      return typeof v === 'string' ? v.toLowerCase() : v;
    }),
    Text(PATIENT_LIMITS.email),
    IsEmail(),
  );
}

export function SexField() {
  return applyDecorators(IsOptional(), IsIn(PATIENT_SEXES));
}

export function InsuranceField() {
  return applyDecorators(IsOptional(), IsIn(PATIENT_INSURANCES));
}
