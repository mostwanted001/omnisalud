import { Component, computed, inject, linkedSignal, signal } from '@angular/core';
import { takeUntilDestroyed, toObservable, toSignal } from '@angular/core/rxjs-interop';
import { RouterLink } from '@angular/router';
import { of } from 'rxjs';
import { catchError, switchMap, tap } from 'rxjs/operators';
import { addDays, weekdayOf } from '@shared/scheduling';
import type { AvailabilityResponse, ClinicMember } from '@shared/scheduling';
import { AgendaService } from '../agenda.service';
import { BranchService } from '../../../core/branch/branch.service';

const GRID_ROWS = buildRows(8 * 60, 21 * 60, 15); // 08:00–21:00, tramos de 15 min

@Component({
  selector: 'app-agenda-week',
  standalone: true,
  imports: [RouterLink],
  templateUrl: './agenda-week.html',
})
export class AgendaWeek {
  private readonly api = inject(AgendaService);
  readonly branch = inject(BranchService);

  readonly weekStart = signal(mondayOf(todayISO()));

  private readonly allMembers = toSignal(this.api.members(), { initialValue: [] as ClinicMember[] });
  readonly professionals = computed(() =>
    this.allMembers().filter((m) => m.role === 'dentist' || m.role === 'admin'),
  );
  readonly professionalId = linkedSignal<ClinicMember[], string | null>({
    source: this.professionals,
    computation: (pros, prev) =>
      prev && pros.some((p) => p.userId === prev.value) ? prev.value : (pros[0]?.userId ?? null),
  });

  readonly weekDays = computed(() => Array.from({ length: 7 }, (_, i) => addDays(this.weekStart(), i)));
  readonly rows = GRID_ROWS;
  readonly error = signal(false);

  private readonly avail = signal<AvailabilityResponse | null>(null);

  /** Mapa día (YYYY-MM-DD) -> intervalos [desdeMin, hastaMin) disponibles ese día. */
  private readonly grid = computed(() => {
    const av = this.avail();
    const tz = av?.timezone;
    const byDay = new Map<string, Array<[number, number]>>();
    for (const w of av?.windows ?? []) {
      const s = partsInTz(w.startsAt, tz);
      const e = partsInTz(w.endsAt, tz);
      const endMin = e.day === s.day ? e.minute : 24 * 60; // termina al día siguiente -> fin del día
      const list = byDay.get(s.day) ?? [];
      list.push([s.minute, endMin]);
      byDay.set(s.day, list);
    }
    return byDay;
  });

  constructor() {
    const trigger = computed(() => ({
      branchId: this.branch.current()?.id ?? null,
      professionalId: this.professionalId(),
      from: this.weekStart(),
      to: this.weekDays()[6],
    }));
    toObservable(trigger)
      .pipe(
        tap(() => this.error.set(false)),
        switchMap((t) => {
          if (!t.branchId || !t.professionalId) return of(null);
          return this.api
            .availability({ branchId: t.branchId, professionalId: t.professionalId, from: t.from, to: t.to })
            .pipe(
              catchError(() => {
                this.error.set(true);
                return of(null);
              }),
            );
        }),
        takeUntilDestroyed(),
      )
      .subscribe((av) => this.avail.set(av));
  }

  selectProfessional(id: string): void {
    this.professionalId.set(id);
  }
  prevWeek(): void {
    this.weekStart.set(addDays(this.weekStart(), -7));
  }
  nextWeek(): void {
    this.weekStart.set(addDays(this.weekStart(), 7));
  }
  thisWeek(): void {
    this.weekStart.set(mondayOf(todayISO()));
  }

  isAvailable(dayISO: string, slotMin: number): boolean {
    const intervals = this.grid().get(dayISO);
    return intervals ? intervals.some(([a, b]) => slotMin >= a && slotMin < b) : false;
  }
  isToday(dayISO: string): boolean {
    return dayISO === todayISO();
  }
  dayLabel(iso: string): string {
    const [y, m, d] = iso.split('-').map(Number);
    const dt = new Date(Date.UTC(y, m - 1, d));
    return `${cap(new Intl.DateTimeFormat('es-CL', { weekday: 'short', timeZone: 'UTC' }).format(dt))} ${d}`;
  }
}

function buildRows(startMin: number, endMin: number, step: number): { label: string; min: number }[] {
  const out: { label: string; min: number }[] = [];
  const p = (n: number) => String(n).padStart(2, '0');
  for (let m = startMin; m < endMin; m += step) out.push({ label: `${p(Math.floor(m / 60))}:${p(m % 60)}`, min: m });
  return out;
}

/** Día (YYYY-MM-DD) y minuto del día de un instante ISO, en la zona `tz`. */
function partsInTz(iso: string, tz: string | undefined): { day: string; minute: number } {
  const f = new Intl.DateTimeFormat('en-CA', {
    timeZone: tz,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  });
  const p: Record<string, string> = {};
  for (const part of f.formatToParts(new Date(iso))) p[part.type] = part.value;
  return { day: `${p['year']}-${p['month']}-${p['day']}`, minute: Number(p['hour']) * 60 + Number(p['minute']) };
}

function todayISO(): string {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}
function mondayOf(iso: string): string {
  return addDays(iso, -(weekdayOf(iso) - 1));
}
function cap(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}