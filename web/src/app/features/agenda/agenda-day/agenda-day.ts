import { Component, computed, inject, signal } from '@angular/core';
import { takeUntilDestroyed, toObservable } from '@angular/core/rxjs-interop';
import { forkJoin, of } from 'rxjs';
import { catchError, map, switchMap, tap } from 'rxjs/operators';
import { addDays } from '@shared/scheduling';
import type { ClinicMember } from '@shared/scheduling';
import { AgendaService } from '../agenda.service';
import { BranchService } from '../../../core/branch/branch.service';
import { ROLE_LABEL } from '../../../core/auth/auth.models';
import { ListSkeleton } from '../../../shared/ui/list-skeleton/list-skeleton';

interface DayWindow {
  startsAt: string;
  endsAt: string;
  slotMinutes: number;
}
interface DayRow {
  member: ClinicMember;
  windows: DayWindow[];
}

@Component({
  selector: 'app-agenda-day',
  standalone: true,
  imports: [ListSkeleton],
  templateUrl: './agenda-day.html',
})
export class AgendaDay {
  private readonly api = inject(AgendaService);
  readonly branch = inject(BranchService);

  readonly date = signal(todayISO());
  readonly loading = signal(false);
  readonly error = signal(false);
  readonly rows = signal<DayRow[]>([]);
  private readonly timezone = signal<string | undefined>(undefined);

  readonly roleLabel = ROLE_LABEL;
  readonly dayLabel = computed(() => cap(formatDay(this.date())));
  readonly isToday = computed(() => this.date() === todayISO());

  constructor() {
    const trigger = computed(() => ({ branchId: this.branch.current()?.id ?? null, date: this.date() }));
    toObservable(trigger)
      .pipe(
        tap(() => {
          this.loading.set(true);
          this.error.set(false);
        }),
        switchMap(({ branchId, date }) => {
          if (!branchId) return of({ rows: [] as DayRow[], tz: undefined as string | undefined });
          return this.api.members().pipe(
            switchMap((members) => {
              const pros = members.filter((m) => m.role === 'dentist' || m.role === 'admin');
              if (pros.length === 0) return of({ rows: [] as DayRow[], tz: undefined as string | undefined });
              return forkJoin(
                pros.map((member) =>
                  this.api
                    .availability({ branchId, professionalId: member.userId, from: date, to: date })
                    .pipe(map((av) => ({ member, windows: av.windows as DayWindow[], tz: av.timezone }))),
                ),
              ).pipe(
                map((list) => ({
                  rows: list.map(({ member, windows }) => ({ member, windows })),
                  tz: list[0]?.tz,
                })),
              );
            }),
            catchError(() => {
              this.error.set(true);
              return of({ rows: [] as DayRow[], tz: undefined as string | undefined });
            }),
          );
        }),
        takeUntilDestroyed(),
      )
      .subscribe(({ rows, tz }) => {
        this.rows.set(rows);
        this.timezone.set(tz);
        this.loading.set(false);
      });
  }

  prev(): void {
    this.date.set(addDays(this.date(), -1));
  }
  next(): void {
    this.date.set(addDays(this.date(), 1));
  }
  goToday(): void {
    this.date.set(todayISO());
  }

  windowLabel(w: DayWindow): string {
    return `${this.fmtTime(w.startsAt)}\u2013${this.fmtTime(w.endsAt)}`;
  }

  private fmtTime(iso: string): string {
    return new Intl.DateTimeFormat('es-CL', {
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
      timeZone: this.timezone(),
    }).format(new Date(iso));
  }
}

function todayISO(): string {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}
function formatDay(iso: string): string {
  const [y, m, d] = iso.split('-').map(Number);
  return new Intl.DateTimeFormat('es-CL', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' }).format(
    new Date(Date.UTC(y, m - 1, d)),
  );
}
function cap(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}
