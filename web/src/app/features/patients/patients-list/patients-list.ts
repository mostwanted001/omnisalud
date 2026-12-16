import { Component, ElementRef, computed, inject, signal, viewChild } from '@angular/core';
import { takeUntilDestroyed, toObservable, toSignal } from '@angular/core/rxjs-interop';
import { Router, RouterLink } from '@angular/router';
import { EMPTY, catchError, debounceTime, distinctUntilChanged, map, switchMap, tap } from 'rxjs';
import { ageFrom, formatDocument, initials, whatsappUrl } from '../../../shared/format';
import type { PatientListItem } from '../patient.models';
import { PatientsService } from '../patients.service';

const PAGE_SIZE = 20;

@Component({
  selector: 'app-patients-list',
  imports: [RouterLink],
  templateUrl: './patients-list.html',
  host: { '(document:keydown)': 'onKey($event)' },
})
export class PatientsList {
  private readonly api = inject(PatientsService);
  private readonly router = inject(Router);
  private readonly searchBox = viewChild<ElementRef<HTMLInputElement>>('searchBox');

  // Lo que controla el usuario
  readonly search = signal('');
  readonly page = signal(1);
  readonly archived = signal(false);
  private readonly reload = signal(0);

  // Lo que responde la API
  readonly items = signal<PatientListItem[]>([]);
  readonly total = signal(0);
  readonly loading = signal(true);
  readonly error = signal(false);

  /** La búsqueda espera 300 ms después de la última tecla */
  private readonly query = toSignal(
    toObservable(this.search).pipe(debounceTime(300), map((v) => v.trim()), distinctUntilChanged()),
    { initialValue: '' },
  );

  readonly totalPages = computed(() => Math.max(1, Math.ceil(this.total() / PAGE_SIZE)));
  readonly totalLabel = computed(() => this.total().toLocaleString('es-CL'));
  readonly rangeLabel = computed(() => {
    const from = (this.page() - 1) * PAGE_SIZE + 1;
    const to = Math.min(this.page() * PAGE_SIZE, this.total());
    return `${from}–${to} de ${this.totalLabel()}`;
  });

  // Funciones de formato para el template
  readonly initials = initials;
  readonly formatDocument = formatDocument;
  readonly ageFrom = ageFrom;
  readonly whatsappUrl = whatsappUrl;

  constructor() {
    const params = computed(() => ({
      q: this.query(), page: this.page(), archived: this.archived(), _: this.reload(),
    }));

    toObservable(params).pipe(
      tap(() => { this.loading.set(true); this.error.set(false); }),
      // switchMap cancela la petición anterior si el usuario sigue escribiendo
      switchMap(({ q, page, archived }) =>
        this.api.list({ q, page, archived, limit: PAGE_SIZE }).pipe(
          catchError(() => { this.error.set(true); this.loading.set(false); return EMPTY; }),
        ),
      ),
      takeUntilDestroyed(),
    ).subscribe((res) => {
      this.items.set(res.items);
      this.total.set(res.total);
      this.loading.set(false);
    });
  }

  displayName(p: PatientListItem): string {
    return p.socialName || `${p.firstName} ${p.lastName}`;
  }

  onSearch(value: string): void {
    this.search.set(value);
    this.page.set(1);
  }

  setArchived(value: boolean): void {
    this.archived.set(value);
    this.page.set(1);
  }

  prev(): void { this.page.update((p) => Math.max(1, p - 1)); }
  next(): void { this.page.update((p) => Math.min(this.totalPages(), p + 1)); }
  retry(): void { this.reload.update((n) => n + 1); }

  open(p: PatientListItem): void {
    this.router.navigate(['/pacientes', p.id]);
  }

  /** Tecla "/" para ir al buscador (como en GitHub o Gmail) */
  onKey(e: KeyboardEvent): void {
    const t = e.target as HTMLElement;
    if (e.key === '/' && !['INPUT', 'TEXTAREA', 'SELECT'].includes(t.tagName)) {
      e.preventDefault();
      this.searchBox()?.nativeElement.focus();
    }
  }
}