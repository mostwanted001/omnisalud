import { HttpClient, HttpParams } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import type {
  AvailabilityResponse,
  ClinicMember,
  ProfessionalSchedule,
  ScheduleBlock,
} from '@shared/scheduling';

@Injectable({ providedIn: 'root' })
export class AgendaService {
  private readonly http = inject(HttpClient);

  members() {
    return this.http.get<ClinicMember[]>('/api/members');
  }

  availability(q: { branchId: string; professionalId: string; from: string; to: string }) {
    const params = new HttpParams()
      .set('branchId', q.branchId)
      .set('professionalId', q.professionalId)
      .set('from', q.from)
      .set('to', q.to);
    return this.http.get<AvailabilityResponse>('/api/availability', { params });
  }

  scheduleBlocks(q: { branchId: string; from: string; to: string; professionalId?: string }) {
    let params = new HttpParams().set('branchId', q.branchId).set('from', q.from).set('to', q.to);
    if (q.professionalId) params = params.set('professionalId', q.professionalId);
    return this.http.get<ScheduleBlock[]>('/api/schedule-blocks', { params });
  }

  schedules(q: { branchId: string; professionalId?: string; archived?: boolean }) {
    let params = new HttpParams().set('branchId', q.branchId);
    if (q.professionalId) params = params.set('professionalId', q.professionalId);
    if (q.archived) params = params.set('archived', 'true');
    return this.http.get<ProfessionalSchedule[]>('/api/schedules', { params });
  }
}