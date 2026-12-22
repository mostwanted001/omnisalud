import { HttpClient } from '@angular/common/http';
import { Injectable, computed, inject, signal } from '@angular/core';
import { Router } from '@angular/router';
import { Observable, tap, catchError, EMPTY } from 'rxjs';
import type { BranchOption, LoginResponse, LoginSuccess, Session } from './auth.models';

const KEY = 'os.session';

@Injectable({ providedIn: 'root' })
export class AuthService {
  private readonly http = inject(HttpClient);
  private readonly router = inject(Router);

  private readonly _session = signal<Session | null>(restore());
  readonly session = this._session.asReadonly();
  readonly isAuthenticated = computed(() => this._session() !== null);

  login(email: string, password: string, clinicId?: string): Observable<LoginResponse> {
    const body = clinicId ? { email, password, clinicId } : { email, password };
    return this.http.post<LoginResponse>('/api/auth/login', body).pipe(
      tap((res) => {
        if (!('requiresClinic' in res)) this.start(res);
      }),
    );
  }

  logout(): void {
    this._session.set(null);
    sessionStorage.removeItem(KEY);
    void this.router.navigateByUrl('/login');
  }



  token(): string | null {
    return this._session()?.token ?? null;
  }


  refresh(): Observable<unknown> {
    const current = this._session();
    if (!current) return EMPTY;

    return this.http
      .get<Partial<Pick<Session, 'user' | 'clinic' | 'role'>> & { branches?: BranchOption[] }>('/api/auth/me')
      .pipe(
        tap((me) => {
          const s: Session = {
            ...current,
            user: me.user ?? current.user,
            clinic: me.clinic ?? current.clinic,
            role: me.role ?? current.role,
            branches: me.branches ?? current.branches,
          };
          this._session.set(s);
          sessionStorage.setItem(KEY, JSON.stringify(s));
        }),
        catchError(() => EMPTY),
      );
  }


  private start(res: LoginSuccess): void {
    const s: Session = { token: res.accessToken, user: res.user, clinic: res.clinic, role: res.role, branches: res.branches ?? [] };
    this._session.set(s);
    sessionStorage.setItem(KEY, JSON.stringify(s));
  }
}

/** Recupera la sesión al recargar; descarta tokens vencidos o corruptos. */
function restore(): Session | null {
  try {
    const raw = sessionStorage.getItem(KEY);
    if (!raw) return null;
    const s = JSON.parse(raw) as Session;
    if (isExpired(s.token)) {
      sessionStorage.removeItem(KEY);
      return null;
    }
    return { ...s, branches: s.branches ?? [] };
  } catch {
    return null;
  }
}

/** Solo para la UX (evitar mostrar una sesión vencida). La API es la que valida de verdad. */
function isExpired(token: string): boolean {
  try {
    const payload = JSON.parse(atob(token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')));
    return typeof payload.exp !== 'number' || payload.exp * 1000 <= Date.now();
  } catch {
    return true;
  }
}