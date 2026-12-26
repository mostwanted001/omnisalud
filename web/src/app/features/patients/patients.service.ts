import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import type { CreatePatientDto, Page, Patient, PatientListItem, UpdatePatientDto } from './patient.models';

export interface PatientQuery {
  q?: string;
  page?: number;
  limit?: number;
  archived?: boolean;
}

@Injectable({ providedIn: 'root' })
export class PatientsService {
  private readonly http = inject(HttpClient);

  list({ q, page = 1, limit = 20, archived = false }: PatientQuery) {
    return this.http.post<Page<PatientListItem>>('/api/patients/search', { q, page, limit, archived });
  }

  get(id: string) {
    return this.http.get<Patient>(`/api/patients/${encodeURIComponent(id)}`);
  }

  create(dto: CreatePatientDto) {
    return this.http.post<Patient>('/api/patients', dto);
  }

  archive(id: string) {
    return this.http.patch<void>(`/api/patients/${encodeURIComponent(id)}/archive`, {});
  }

  unarchive(id: string) {
    return this.http.patch<void>(`/api/patients/${encodeURIComponent(id)}/unarchive`, {});
  }

  update(id: string, dto: UpdatePatientDto) {
    return this.http.patch<Patient>(`/api/patients/${encodeURIComponent(id)}`, dto);
  }

}
