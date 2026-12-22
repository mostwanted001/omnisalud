export type Role = 'admin' | 'dentist' | 'assistant' | 'reception';

export interface ClinicOption { id: string; name: string; role: Role }

export interface LoginSuccess {
  accessToken: string;
  user: { id: string; fullName: string };
  clinic: { id: string; name: string };
  role: Role;
  branches: BranchOption[];
}

export interface ClinicSelection { requiresClinic: true; clinics: ClinicOption[] }

export type LoginResponse = LoginSuccess | ClinicSelection;

export interface Session {
  token: string;
  user: LoginSuccess['user'];
  clinic: LoginSuccess['clinic'];
  branches: BranchOption[];
  role: Role;
}

export const ROLE_LABEL: Record<Role, string> = {
  admin: 'Administrador',
  dentist: 'Dentista',
  assistant: 'Asistente',
  reception: 'Recepción',
};

export interface BranchOption {
  id: string;
  name: string;
  isMain: boolean;
}

