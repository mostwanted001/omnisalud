import { Component, ElementRef, computed, forwardRef, inject, input, signal } from '@angular/core';
import { ControlValueAccessor, NG_VALUE_ACCESSOR } from '@angular/forms';

/** Fechas como 'YYYY-MM-DD' (sin zona horaria) */
const pad = (n: number) => String(n).padStart(2, '0');
const toISO = (y: number, m: number, d: number) => `${y}-${pad(m + 1)}-${pad(d)}`;
const parse = (iso: string) => { const [y, m, d] = iso.split('-').map(Number); return { y, m: m - 1, d }; };
const addDays = (iso: string, n: number) => {
  const { y, m, d } = parse(iso);
  const t = new Date(Date.UTC(y, m, d + n));
  return toISO(t.getUTCFullYear(), t.getUTCMonth(), t.getUTCDate());
};
const todayISO = () => { const t = new Date(); return toISO(t.getFullYear(), t.getMonth(), t.getDate()); };

const fmtShort = new Intl.DateTimeFormat('es-CL', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
const fmtLong = new Intl.DateTimeFormat('es-CL', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
const fmtMonth = new Intl.DateTimeFormat('es-CL', { month: 'long', year: 'numeric', timeZone: 'UTC' });
const asDate = (iso: string) => { const { y, m, d } = parse(iso); return new Date(Date.UTC(y, m, d)); };
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

interface Cell { iso: string; day: number; inMonth: boolean; disabled: boolean; label: string; }

@Component({
  selector: 'app-date-picker',
  providers: [{ provide: NG_VALUE_ACCESSOR, useExisting: forwardRef(() => DatePicker), multi: true }],
  host: { class: 'relative block', '(document:click)': 'onDocClick($event)' },
  template: `
    <button type="button" [id]="inputId()" (click)="toggle()" [disabled]="disabled()"
            [attr.aria-expanded]="open()" aria-haspopup="dialog"
            [class.border-danger]="invalid()" [attr.aria-invalid]="invalid() || null"
            class="flex h-11 w-full items-center justify-between gap-2 rounded-lg border border-line bg-white px-3 text-left text-sm focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/20 disabled:cursor-not-allowed disabled:opacity-50">
      <span [class]="value() ? 'text-ink' : 'text-muted'">{{ value() ? display() : placeholder() }}</span>
      <svg class="size-4 shrink-0 text-muted" fill="none" viewBox="0 0 24 24" stroke-width="1.75" stroke="currentColor" aria-hidden="true">
        <path stroke-linecap="round" stroke-linejoin="round" d="M6.75 3v2.25M17.25 3v2.25M3 18.75V7.5a2.25 2.25 0 0 1 2.25-2.25h13.5A2.25 2.25 0 0 1 21 7.5v11.25m-18 0A2.25 2.25 0 0 0 5.25 21h13.5A2.25 2.25 0 0 0 21 18.75m-18 0v-7.5A2.25 2.25 0 0 1 5.25 9h13.5A2.25 2.25 0 0 1 21 11.25v7.5" />
      </svg>
    </button>

    @if (open()) {
      <div role="dialog" aria-label="Elegir fecha" (keydown.escape)="close(true)"
           class="absolute left-0 z-50 mt-2 w-72 rounded-xl border border-line bg-white p-3 shadow-lg">
        <div class="flex items-center justify-between">
          <button type="button" (click)="moveMonth(-1)" class="rounded-lg p-2 text-muted hover:bg-canvas hover:text-ink" aria-label="Mes anterior">
            <svg class="size-4" fill="none" viewBox="0 0 24 24" stroke-width="2" stroke="currentColor" aria-hidden="true"><path stroke-linecap="round" stroke-linejoin="round" d="M15.75 19.5 8.25 12l7.5-7.5" /></svg>
          </button>
          <div class="flex items-center gap-1">
            <label class="sr-only" [for]="uid + '-m'">Mes</label>
            <select [id]="uid + '-m'" [value]="view().m" (change)="setMonth(+$any($event.target).value)"
                    class="h-8 rounded-md border border-line bg-white pl-2 text-sm font-semibold text-ink focus:border-primary focus:outline-none">
              @for (mo of months; track $index) { <option [value]="$index">{{ mo }}</option> }
            </select>
            <label class="sr-only" [for]="uid + '-y'">Año</label>
            <select [id]="uid + '-y'" [value]="view().y" (change)="setYear(+$any($event.target).value)"
                    class="h-8 rounded-md border border-line bg-white pl-2 text-sm font-semibold text-ink focus:border-primary focus:outline-none">
              @for (yr of years(); track yr) { <option [value]="yr">{{ yr }}</option> }
            </select>
          </div>
          <span class="sr-only" aria-live="polite">{{ monthTitle() }}</span>
          <button type="button" (click)="moveMonth(1)" class="rounded-lg p-2 text-muted hover:bg-canvas hover:text-ink" aria-label="Mes siguiente">
            <svg class="size-4" fill="none" viewBox="0 0 24 24" stroke-width="2" stroke="currentColor" aria-hidden="true"><path stroke-linecap="round" stroke-linejoin="round" d="m8.25 4.5 7.5 7.5-7.5 7.5" /></svg>
          </button>
        </div>

        <table class="mt-2 w-full table-fixed text-center text-sm" role="grid">
          <thead>
            <tr>
              @for (w of weekdays; track w.short) {
                <th scope="col" class="pb-1 text-xs font-medium text-muted"><abbr [title]="w.long" class="no-underline">{{ w.short }}</abbr></th>
              }
            </tr>
          </thead>
          <tbody>
            @for (week of weeks(); track $index) {
              <tr>
                @for (c of week; track c.iso) {
                  <td class="p-0.5">
                    <button type="button" [attr.data-date]="c.iso" [disabled]="c.disabled"
                            [attr.tabindex]="c.iso === focusDate() ? 0 : -1"
                            [attr.aria-label]="c.label"
                            [attr.aria-pressed]="c.iso === value()"
                            [attr.aria-current]="c.iso === today ? 'date' : null"
                            (click)="pick(c.iso)" (keydown)="onKey($event, c.iso)"
                            class="grid size-9 w-full place-items-center rounded-lg transition focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 disabled:cursor-not-allowed disabled:opacity-30"
                            [class]="c.iso === value() ? 'bg-primary font-semibold text-white'
                                   : c.iso === today ? 'font-semibold text-primary ring-1 ring-primary/30 hover:bg-primary/5'
                                   : c.inMonth ? 'text-ink hover:bg-canvas' : 'text-muted/60 hover:bg-canvas'">
                      {{ c.day }}
                    </button>
                  </td>
                }
              </tr>
            }
          </tbody>
        </table>

        <div class="mt-2 flex justify-between border-t border-line pt-2 text-sm">
          <button type="button" (click)="clear()" class="rounded-lg px-2 py-1 font-medium text-muted hover:text-ink">Borrar</button>
          <button type="button" (click)="pickToday()" [disabled]="isOutOfRange(today)" class="rounded-lg px-2 py-1 font-medium text-primary hover:bg-primary/5 disabled:opacity-40">Hoy</button>
        </div>
      </div>
    }
  `,
})
export class DatePicker implements ControlValueAccessor {
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);

  readonly min = input<string | null>(null);
  readonly max = input<string | null>(null);
  readonly placeholder = input('Elegir fecha');
  readonly inputId = input<string | undefined>(undefined);
  /** Muestra el borde de error (por ejemplo, invalid('birthDate')) */
  readonly invalid = input(false);

  private static seq = 0;
  readonly uid = `dp-${++DatePicker.seq}`;

  readonly months = Array.from({ length: 12 }, (_, i) =>
    cap(new Intl.DateTimeFormat('es-CL', { month: 'long', timeZone: 'UTC' }).format(new Date(Date.UTC(2000, i, 1)))));

  /** Años del selector: desde min/max si vienen, si no 120 años atrás y 10 adelante */
  readonly years = computed(() => {
    const now = new Date().getFullYear();
    const from = this.min() ? parse(this.min()!).y : now - 120;
    const to = this.max() ? parse(this.max()!).y : now + 10;
    const list: number[] = [];
    for (let y = to; y >= from; y--) list.push(y);
    return list;
  });

  readonly today = todayISO();
  readonly weekdays = ['lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado', 'domingo']
    .map((l) => ({ long: l, short: cap(l.slice(0, 2)) }));

  readonly value = signal('');
  readonly disabled = signal(false);
  readonly open = signal(false);
  readonly focusDate = signal(this.today);
  readonly view = signal(parse(this.today)); // mes visible

  readonly display = computed(() => fmtShort.format(asDate(this.value())));
  readonly monthTitle = computed(() => cap(fmtMonth.format(new Date(Date.UTC(this.view().y, this.view().m, 1)))));

  /** 6 semanas de lunes a domingo */
  readonly weeks = computed<Cell[][]>(() => {
    const { y, m } = this.view();
    const offset = (new Date(Date.UTC(y, m, 1)).getUTCDay() + 6) % 7; // lunes = 0
    const start = addDays(toISO(y, m, 1), -offset);
    const cells: Cell[] = Array.from({ length: 42 }, (_, i) => {
      const iso = addDays(start, i);
      const p = parse(iso);
      return { iso, day: p.d, inMonth: p.m === m, disabled: this.isOutOfRange(iso), label: fmtLong.format(asDate(iso)) };
    });
    return Array.from({ length: 6 }, (_, w) => cells.slice(w * 7, w * 7 + 7));
  });

  private onChange: (v: string) => void = () => {};
  private onTouched: () => void = () => {};

  // ControlValueAccessor
  writeValue(v: string | null): void { this.value.set(v ?? ''); }
  registerOnChange(fn: (v: string) => void): void { this.onChange = fn; }
  registerOnTouched(fn: () => void): void { this.onTouched = fn; }
  setDisabledState(d: boolean): void { this.disabled.set(d); if (d) this.open.set(false); }

  isOutOfRange(iso: string): boolean {
    const min = this.min(), max = this.max();
    return (!!min && iso < min) || (!!max && iso > max);
  }

  toggle(): void {
    if (this.open()) { this.close(false); return; }
    const start = this.value() || (this.isOutOfRange(this.today) ? (this.min() ?? this.today) : this.today);
    this.focusDate.set(start);
    this.view.set(parse(start));
    this.open.set(true);
    this.focusLater();
  }

  close(returnFocus: boolean): void {
    this.open.set(false);
    this.onTouched();
    if (returnFocus) this.host.nativeElement.querySelector<HTMLButtonElement>('button')?.focus();
  }

  pick(iso: string): void {
    if (this.isOutOfRange(iso)) return;
    this.value.set(iso);
    this.onChange(iso);
    this.close(true);
  }

  pickToday(): void { this.pick(this.today); }

  clear(): void {
    this.value.set('');
    this.onChange('');
    this.close(true);
  }

  moveMonth(delta: number): void {
    const { y, m } = this.view();
    const t = new Date(Date.UTC(y, m + delta, 1));
    this.view.set({ y: t.getUTCFullYear(), m: t.getUTCMonth(), d: 1 });
  }

  setMonth(m: number): void { this.view.update((v) => ({ ...v, m })); }
  setYear(y: number): void { this.view.update((v) => ({ ...v, y })); }

  onKey(e: KeyboardEvent, iso: string): void {
    const step: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 };
    let next: string | null = null;
    if (e.key in step) next = addDays(iso, step[e.key]);
    else if (e.key === 'PageUp' || e.key === 'PageDown') {
      const { y, m, d } = parse(iso);
      const t = new Date(Date.UTC(y, m + (e.key === 'PageDown' ? 1 : -1), 1));
      const last = new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth() + 1, 0)).getUTCDate();
      next = toISO(t.getUTCFullYear(), t.getUTCMonth(), Math.min(d, last));
    } else if (e.key === 'Home') next = addDays(iso, -((asDate(iso).getUTCDay() + 6) % 7));
    else if (e.key === 'End') next = addDays(iso, 6 - ((asDate(iso).getUTCDay() + 6) % 7));
    if (!next) return;
    e.preventDefault();
    this.focusDate.set(next);
    this.view.set(parse(next));
    this.focusLater();
  }

  private focusLater(): void {
    setTimeout(() => this.host.nativeElement
      .querySelector<HTMLButtonElement>(`[data-date="${this.focusDate()}"]`)?.focus());
  }

  onDocClick(e: MouseEvent): void {
    if (this.open() && !this.host.nativeElement.contains(e.target as Node)) this.close(false);
  }
}