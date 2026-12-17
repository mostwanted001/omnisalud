import { HttpClient, HttpParams } from '@angular/common/http';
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
    let params = new HttpParams().set('page', page).set('limit', limit);
    if (q) params = params.set('q', q);
    if (archived) params = params.set('archived', 'true');
    return this.http.get<Page<PatientListItem>>('/api/patients', { params });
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
