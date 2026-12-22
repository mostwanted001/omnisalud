import { HttpClient, HttpParams } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { Observable } from 'rxjs';
import { Branch, CreateBranchDto, UpdateBranchDto } from './branch.models';

@Injectable({ providedIn: 'root' })
export class BranchesService {
  private readonly http = inject(HttpClient);
  private readonly base = '/api/branches'; // usa la misma base que patients.service.ts

  /** Admin: todas las sucursales de la clínica, activas y archivadas. */
  listAll(): Observable<Branch[]> {
    return this.http.get<Branch[]>(this.base, { params: new HttpParams().set('all', 'true') });
  }

  create(dto: CreateBranchDto): Observable<Branch> {
    return this.http.post<Branch>(this.base, dto);
  }

  update(id: string, dto: UpdateBranchDto): Observable<Branch> {
    return this.http.patch<Branch>(`${this.base}/${id}`, dto);
  }

  archive(id: string): Observable<Branch> {
    return this.http.patch<Branch>(`${this.base}/${id}/archive`, {});
  }

  unarchive(id: string): Observable<Branch> {
    return this.http.patch<Branch>(`${this.base}/${id}/unarchive`, {});
  }
}