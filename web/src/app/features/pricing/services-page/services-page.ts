import { HttpErrorResponse } from '@angular/common/http';
import { Component, computed, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { NonNullableFormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { Subject, catchError, debounceTime, distinctUntilChanged, of, switchMap } from 'rxjs';
import {
  KIND_LABEL, SERVICE_KINDS, SERVICE_LIMITS as L, SERVICE_MAX_DURATION_MIN,
  type Service, type ServiceCategory, type ServiceKind, type UpdateServiceDto,
} from '../pricing.models';
import { PricingService } from '../pricing.service';
import { ListSkeleton } from '../../../shared/ui/list-skeleton/list-skeleton';
import { ConfirmService } from '../../../shared/ui/confirm.service';
import { ToastService } from '../../../shared/ui/toast.service';


type Tab = 'active' | 'archived';
const PAGE_SIZE = 20;

@Component({
  selector: 'app-services-page',
  imports: [ReactiveFormsModule, RouterLink, ListSkeleton],
  templateUrl: './services-page.html',
})
export class ServicesPage {
  private readonly api = inject(PricingService);
  private readonly fb = inject(NonNullableFormBuilder);
  private readonly confirm = inject(ConfirmService);
  private readonly toast = inject(ToastService);

  readonly L = L;
  readonly maxDuration = SERVICE_MAX_DURATION_MIN;
  readonly kindLabel = KIND_LABEL;
  readonly kinds = SERVICE_KINDS;

  // Lista
  readonly categories = signal<ServiceCategory[]>([]);
  readonly items = signal<Service[]>([]);
  readonly total = signal(0);
  readonly page = signal(1);
  readonly q = signal('');
  readonly categoryId = signal('');
  readonly tab = signal<Tab>('active');
  readonly loading = signal(true);
  readonly error = signal<string | null>(null);
  readonly busyId = signal<string | null>(null);

  readonly pages = computed(() => Math.max(1, Math.ceil(this.total() / PAGE_SIZE)));
  readonly categoryName = computed(() => {
    const map = new Map(this.categories().map((c) => [c.id, c.name]));
    return (id: string) => map.get(id) ?? '—';
  });
  readonly activeCategories = computed(() => this.categories().filter((c) => c.isActive));

  private readonly search$ = new Subject<string>();

  // Panel de crear/editar
  readonly panelOpen = signal(false);
  readonly editing = signal<Service | null>(null);
  readonly saving = signal(false);
  readonly formError = signal<string | null>(null);
  readonly similar = signal<Service[]>([]);
  private readonly name$ = new Subject<string>();

  readonly form = this.fb.group({
    categoryId: ['', Validators.required],
    name: ['', [Validators.required, Validators.maxLength(L.name)]],
    code: ['', Validators.maxLength(L.code)],
    kind: this.fb.control<ServiceKind>('clinical'),
    durationMin: ['', [Validators.min(1), Validators.max(SERVICE_MAX_DURATION_MIN), Validators.pattern(/^\d*$/)]],
  });

  constructor() {
    this.api.categories().subscribe({
      next: (c) => this.categories.set(c),
      error: () => this.error.set('No pudimos cargar las categorías.'),
    });

    // Búsqueda con espera, para no llamar a la API en cada tecla
    this.search$.pipe(debounceTime(300), distinctUntilChanged(), takeUntilDestroyed()).subscribe((v) => {
      this.q.set(v);
      this.page.set(1);
      this.load();
    });

    // Aviso de nombres parecidos (solo al crear)
    this.name$.pipe(
      debounceTime(400),
      distinctUntilChanged(),
      switchMap((v) => (v.length < 3 || this.editing())
        ? of(null)
        : this.api.services({ q: v, limit: 5 }).pipe(catchError(() => of(null)))),
      takeUntilDestroyed(),
    ).subscribe((r) => this.similar.set(r?.items ?? []));

    this.load();
  }

  load(): void {
    this.loading.set(true);
    this.error.set(null);
    this.api.services({
      q: this.q().trim() || undefined,
      categoryId: this.categoryId() || undefined,
      archived: this.tab() === 'archived',
      page: this.page(),
      limit: PAGE_SIZE,
    }).subscribe({
      next: (r) => {
        this.items.set(r.items);
        this.total.set(r.total);
        this.loading.set(false);
      },
      error: () => {
        this.error.set('No pudimos cargar las prestaciones. Intenta de nuevo.');
        this.loading.set(false);
      },
    });
  }

  onSearch(value: string): void { this.search$.next(value); }
  onCategory(value: string): void { this.categoryId.set(value); this.page.set(1); this.load(); }
  setTab(t: Tab): void { this.tab.set(t); this.page.set(1); this.load(); }
  goTo(p: number): void { if (p >= 1 && p <= this.pages()) { this.page.set(p); this.load(); } }

  // ---- Panel ----
  openNew(): void {
    this.editing.set(null);
    this.form.reset({
      categoryId: this.categoryId() || '',
      name: '', code: '', kind: 'clinical', durationMin: '',
    });
    this.form.controls.kind.enable();
    this.openPanel();
  }

  openEdit(s: Service): void {
    this.editing.set(s);
    this.form.reset({
      categoryId: s.categoryId,
      name: s.name,
      code: s.code ?? '',
      kind: s.kind,
      durationMin: s.durationMin?.toString() ?? '',
    });
    this.form.controls.kind.disable(); // el tipo no se edita
    this.openPanel();
  }

  private openPanel(): void {
    this.formError.set(null);
    this.similar.set([]);
    this.panelOpen.set(true);
  }

  closePanel(): void {
    if (this.form.dirty && !confirm('Tienes cambios sin guardar. ¿Cerrar de todos modos?')) return;
    this.panelOpen.set(false);
  }

  onNameInput(): void { this.name$.next(this.form.controls.name.value.trim()); }

  invalid(name: 'categoryId' | 'name' | 'code' | 'durationMin'): boolean {
    const c = this.form.controls[name];
    return c.invalid && (c.touched || c.dirty);
  }

  save(): void {
    this.form.markAllAsTouched();
    if (this.form.invalid || this.saving()) return;

    const v = this.form.getRawValue();
    const name = v.name.trim();
    const code = v.code.trim() || null;
    const durationMin = v.durationMin ? Number(v.durationMin) : null;
    const current = this.editing();

    let request;
    if (current) {
      const dto: UpdateServiceDto = {};
      if (v.categoryId !== current.categoryId) dto.categoryId = v.categoryId;
      if (name !== current.name) dto.name = name;
      if (code !== current.code) dto.code = code;
      if (durationMin !== current.durationMin) dto.durationMin = durationMin;
      if (Object.keys(dto).length === 0) { this.panelOpen.set(false); return; }
      request = this.api.updateService(current.id, dto);
    } else {
      request = this.api.createService({
        categoryId: v.categoryId, name, kind: v.kind,
        ...(code ? { code } : {}),
        ...(durationMin ? { durationMin } : {}),
      });
    }

    this.saving.set(true);
    this.formError.set(null);
    request.subscribe({
      next: () => {
        this.saving.set(false);
        this.form.markAsPristine();
        this.panelOpen.set(false);
        this.toast.success(current ? 'Prestación actualizada' : `Prestación "${name}" creada`);
        this.load();
      },
      error: (e: HttpErrorResponse) => {
        this.saving.set(false);
        this.formError.set(
          e.status === 409 ? 'Ya existe una prestación activa con ese nombre, o la categoría está archivada.'
          : e.status === 400 ? 'Revisa los datos: hay un campo con un formato no válido.'
          : e.status === 404 ? 'La prestación ya no existe.'
          : 'No pudimos guardar. Intenta de nuevo.',
        );
      },
    });
  }

  async toggleArchive(s: Service): Promise<void> {
    const archiving = s.isActive;
    if (archiving && !(await this.confirm.ask({
      title: 'Archivar prestación',
      message: `"${s.name}" no se podrá agregar a aranceles ni agendar, pero se conserva en el historial. Puedes restaurarla cuando quieras.`,
      confirmText: 'Archivar',
      danger: true,
    }))) return;

    this.busyId.set(s.id);
    this.api.setServiceArchived(s.id, archiving).subscribe({
      next: () => {
        this.busyId.set(null);
        this.toast.success(archiving ? `"${s.name}" archivada` : `"${s.name}" restaurada`);
        this.load();
      },
      error: (e: HttpErrorResponse) => {
        this.busyId.set(null);
        this.toast.error(e.status === 409
          ? 'No se puede restaurar: ya hay una prestación activa con ese nombre.'
          : 'No pudimos actualizar la prestación.');
      },
    });
  }
}