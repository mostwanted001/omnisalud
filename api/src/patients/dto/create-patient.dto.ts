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
 * Alta de paciente. id, clinicId, internalNumber, isActive, createdBy y fechas
 * los pone la API: si vienen en el body, ValidationPipe responde 400
 * (forbidNonWhitelisted).
 */
export class CreatePatientDto {
  @DocumentTypeField('create')
  documentType!: PatientDocumentType;

  @DocumentNumberField('create')
  documentNumber!: string;

  @RequiredText(L.firstName, 'create')
  firstName!: string;

  @RequiredText(L.lastName, 'create')
  lastName!: string;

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
