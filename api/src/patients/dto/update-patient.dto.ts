import {
  PATIENT_LIMITS as L,
  type PatientDocumentType, type PatientInsurance, type PatientSex,
} from '../../../../shared/src/patients';
import { LoosePhoneField, OptionalText, RequiredText } from '../../common/dto-fields';
import {
  BirthDateField, DocumentNumberField, DocumentTypeField, EmailField, InsuranceField,
  MobilePhoneField, SexField,
} from './patient-fields';

/**
 * Edición parcial. Solo campos editables: isActive se cambia con archive/unarchive,
 * e internalNumber, clinicId, createdBy y fechas no se editan (400 si vienen).
 * documentType y documentNumber se envían juntos. Los opcionales aceptan null para vaciarlos;
 * los obligatorios (documento, nombres) no aceptan null.
 */
export class UpdatePatientDto {
  @DocumentTypeField('update')
  documentType?: PatientDocumentType;

  @DocumentNumberField('update')
  documentNumber?: string;

  @RequiredText(L.firstName, 'update')
  firstName?: string;

  @RequiredText(L.lastName, 'update')
  lastName?: string;

  @OptionalText(L.socialName)
  socialName?: string | null;

  @BirthDateField()
  birthDate?: string | null;

  @SexField()
  sex?: PatientSex | null;

  @MobilePhoneField()
  mobilePhone?: string | null;

  @LoosePhoneField(L.phone)
  phone?: string | null;

  @EmailField()
  email?: string | null;

  @OptionalText(L.address)
  address?: string | null;

  @OptionalText(L.commune)
  commune?: string | null;

  @OptionalText(L.city)
  city?: string | null;

  @OptionalText(L.occupation)
  occupation?: string | null;

  @InsuranceField()
  insurance?: PatientInsurance | null;

  @OptionalText(L.referralSource)
  referralSource?: string | null;

  @OptionalText(L.notes, { multiline: true })
  notes?: string | null;

  @OptionalText(L.guardianName)
  guardianName?: string | null;

  @OptionalText(L.guardianDocument)
  guardianDocument?: string | null;

  @LoosePhoneField(L.guardianPhone)
  guardianPhone?: string | null;

  @OptionalText(L.guardianRelationship)
  guardianRelationship?: string | null;
}
