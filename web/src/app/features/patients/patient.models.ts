export type DocumentType = 'rut' | 'pasaporte' | 'otro';
export type Sex = 'F' | 'M' | 'X';
export type Insurance = 'fonasa' | 'isapre' | 'particular' | 'otra';

export type CreatePatientDto =
  Pick<Patient, 'documentType' | 'documentNumber' | 'firstName' | 'lastName'> &
  Partial<Omit<Patient, 'id' | 'internalNumber' | 'isActive' | 'createdAt' | 'updatedAt'>>;





export interface Patient {
  id: string;
  internalNumber: number;
  documentType: DocumentType;
  documentNumber: string;
  firstName: string;
  lastName: string;
  socialName: string | null;
  birthDate: string | null; // 'YYYY-MM-DD'
  sex: Sex | null;
  mobilePhone: string | null;
  phone: string | null;
  email: string | null;
  address: string | null;
  commune: string | null;
  city: string | null;
  occupation: string | null;
  insurance: Insurance | null;
  referralSource: string | null;
  notes: string | null;
  guardianName: string | null;
  guardianDocument: string | null;
  guardianPhone: string | null;
  guardianRelationship: string | null;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
}

export type PatientListItem = Pick<
  Patient,
  'id' | 'internalNumber' | 'documentType' | 'documentNumber' | 'firstName' | 'lastName'
  | 'socialName' | 'birthDate' | 'mobilePhone' | 'isActive'
>;

export interface Page<T> {
  items: T[];
  total: number;
  page: number;
  limit: number;
}

export const DOCUMENT_LABEL: Record<DocumentType, string> = { rut: 'RUT', pasaporte: 'Pasaporte', otro: 'Documento' };
export const SEX_LABEL: Record<Sex, string> = { F: 'Femenino', M: 'Masculino', X: 'Otro / No binario' };
export const INSURANCE_LABEL: Record<Insurance, string> = {
  fonasa: 'Fonasa', isapre: 'Isapre', particular: 'Particular', otra: 'Otra',
};

/** En PATCH, null vacía un campo opcional */
export type UpdatePatientDto = { [K in keyof CreatePatientDto]?: CreatePatientDto[K] | null };