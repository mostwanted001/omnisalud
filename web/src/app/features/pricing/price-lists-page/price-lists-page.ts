import { NgTemplateOutlet } from '@angular/common';
import { HttpErrorResponse } from '@angular/common/http';
import { Component, computed, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { AbstractControl, NonNullableFormBuilder, ReactiveFormsModule, ValidationErrors, Validators } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { Subject, catchError, debounceTime, distinctUntilChanged, of, switchMap } from 'rxjs';
import { ListSkeleton } from '../../../shared/ui/list-skeleton/list-skeleton';
import { DatePicker } from '../../../shared/ui/date-picker/date-picker';
import {
  MODE_LABEL, PRICE_CLP_MAX, SERVICE_LIMITS, VR_UNITS_MAX, VR_VALUE_CLP_MAX, effectivePriceClp, isWithinValidity,
  type PriceList, type PriceListItem, type PricingMode, type PutItemDto, type Service, type UpdatePriceListDto,
} from '../pricing.models';
import { PricingService } from '../pricing.service';
import { ConfirmService } from '../../../shared/ui/confirm.service';
import { ToastService } from '../../../shared/ui/toast.service';

const clp = new Intl.NumberFormat('es-CL', { style: 'currency', currency: 'CLP', maximumFractionDigits: 0 });
/** 'YYYY-MM-DD' → '25 dic 2026' (sin zona horaria, igual que el selector de fecha) */
const dateFmt = new Intl.DateTimeFormat('es-CL', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
function shortDate(iso: string | null): string {
  if (!iso) return '…';
  const [y, m, d] = iso.split('-').map(Number);
  return dateFmt.format(new Date(Date.UTC(y, m - 1, d)));
}

/** Fecha local de hoy en YYYY-MM-DD */
function todayISO(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** validTo >= validFrom, y un arancel predeterminado no lleva vigencia */
function validityRules(g: AbstractControl): ValidationErrors | null {
  const { isDefault, validFrom, validTo } = g.getRawValue() as { isDefault: boolean; validFrom: string; validTo: string };
  if (isDefault && (validFrom || validTo)) return { defaultWithValidity: true };
  if (validFrom && validTo && validTo < validFrom) return { rangeInverted: true };
  return null;
}

type ValidityState = 'none' | 'active' | 'scheduled' | 'expired';

interface Draft {
  mode: PricingMode;
  value: string;          // pesos (fijo) o unidades (V.R.), tal como se escribe
  allowsDiscount: boolean;
}

@Component({
  selector: 'app-price-lists-page',
  imports: [RouterLink, ListSkeleton, NgTemplateOutlet, ReactiveFormsModule, DatePicker],
  templateUrl: './price-lists-page.html',
})
export class PriceListsPage {
  private readonly api = inject(PricingService);
  private readonly confirm = inject(ConfirmService);
  private readonly toast = inject(ToastService);
  private readonly fb = inject(NonNullableFormBuilder);
  readonly modeLabel = MODE_LABEL;
  readonly L = SERVICE_LIMITS;
  readonly today = todayISO();

  // Aranceles
  readonly lists = signal<PriceList[]>([]);
  readonly selectedId = signal<string>('');
  readonly selected = computed(() => this.lists().find((l) => l.id === this.selectedId()) ?? null);
  readonly clinicLists = computed(() => this.lists().filter((l) => l.professionalId === null));
  readonly professionalLists = computed(() => this.lists().filter((l) => l.professionalId !== null));

  readonly validity = computed<ValidityState>(() => {
    const l = this.selected();
    if (!l || (!l.validFrom && !l.validTo)) return 'none';
    if (isWithinValidity(l.validFrom, l.validTo, this.today)) return 'active';
    return l.validFrom && this.today < l.validFrom ? 'scheduled' : 'expired';
  });

  // Archivados
  readonly showArchived = signal(false);
  readonly archivedLists = signal<PriceList[]>([]);

  // Panel crear/editar arancel
  readonly listPanelOpen = signal(false);
  readonly editingList = signal<PriceList | null>(null);
  readonly savingList = signal(false);
  readonly listError = signal<string | null>(null);

  readonly listForm = this.fb.group({
    name: ['', [Validators.required, Validators.maxLength(SERVICE_LIMITS.priceListName)]],
    isDefault: false,
    validFrom: '',
    validTo: '',
    vrValueClp: ['', [Validators.min(1), Validators.max(VR_VALUE_CLP_MAX), Validators.pattern(/^\d*$/)]],
  }, { validators: validityRules });

  // Ítems del arancel elegido
  readonly items = signal<PriceListItem[]>([]);
  readonly loading = signal(true);
  readonly error = signal<string | null>(null);
  readonly filter = signal('');

  readonly groups = computed(() => {
    const f = this.filter().trim().toLocaleLowerCase('es-CL');
    const visible = f
      ? this.items().filter((i) => i.service.name.toLocaleLowerCase('es-CL').includes(f) || (i.service.code ?? '').toLocaleLowerCase('es-CL').includes(f))
      : this.items();
    const map = new Map<string, { name: string; items: PriceListItem[] }>();
    for (const it of visible) {
      const g = map.get(it.service.category.id) ?? { name: it.service.category.name, items: [] };
      g.items.push(it);
      map.set(it.service.category.id, g);
    }
    return [...map.values()]
      .map((g) => ({ ...g, items: g.items.sort((a, b) => a.service.name.localeCompare(b.service.name, 'es')) }))
      .sort((a, b) => a.name.localeCompare(b.name, 'es'));
  });
  readonly missingVr = computed(() => this.items().filter((i) => i.nullPriceReason === 'missing_vr_value').length);

  // Edición en la fila
  readonly editingId = signal<string | null>(null); // serviceId
  readonly draft = signal<Draft>({ mode: 'fixed', value: '', allowsDiscount: true });
  readonly savingRow = signal(false);
  readonly rowError = signal<string | null>(null);

  // Agregar prestación
  readonly adding = signal(false);
  readonly addQuery = signal('');
  readonly addResults = signal<Service[]>([]);
  readonly addService = signal<Service | null>(null);
  private readonly addSearch$ = new Subject<string>();

  // Valor referencial
  readonly editingVr = signal(false);
  readonly vrDraft = signal('');
  readonly savingVr = signal(false);

  constructor() {
    this.reloadLists();

    this.addSearch$.pipe(
      debounceTime(300),
      distinctUntilChanged(),
      switchMap((q) => q.trim().length < 2 ? of(null) : this.api.services({ q: q.trim(), limit: 10 }).pipe(catchError(() => of(null)))),
      takeUntilDestroyed(),
    ).subscribe((r) => {
      const present = new Set(this.items().map((i) => i.service.id));
      this.addResults.set((r?.items ?? []).filter((s) => !present.has(s.id)));
    });
  }

    /** Recarga los aranceles; mantiene el elegido si sigue activo, si no usa el predeterminado */
    reloadLists(keepId?: string): void {
      this.api.priceLists().subscribe({
        next: (lists) => {
          this.lists.set(lists);
          const keep = keepId ?? this.selectedId();
          const target = lists.find((l) => l.id === keep)
            ?? lists.find((l) => l.isDefault && l.professionalId === null)
            ?? lists[0];
          if (target && target.id !== this.selectedId()) this.select(target.id);
          else if (!target) this.loading.set(false);
          else if (!this.items().length) this.loadItems();
        },
        error: () => {
          this.error.set('No pudimos cargar los aranceles.');
          this.loading.set(false);
        },
      });
      if (this.showArchived()) this.loadArchived();
    }

    toggleArchived(): void {
      this.showArchived.update((v) => !v);
      if (this.showArchived()) this.loadArchived();
    }

    private loadArchived(): void {
      this.api.priceLists({ archived: true }).subscribe({
        next: (l) => this.archivedLists.set(l),
        error: () => this.toast.error('No pudimos cargar los aranceles archivados.'),
      });
    }

    // ---------- Panel de arancel ----------
    openNewList(): void {
      this.editingList.set(null);
      this.listForm.reset({ name: '', isDefault: false, validFrom: '', validTo: '', vrValueClp: '' });
      this.listForm.controls.isDefault.enable();
      this.listError.set(null);
      this.listPanelOpen.set(true);
    }

    openEditList(): void {
      const l = this.selected();
      if (!l) return;
      this.editingList.set(l);
      this.listForm.reset({
        name: l.name,
        isDefault: l.isDefault,
        validFrom: l.validFrom ?? '',
        validTo: l.validTo ?? '',
        vrValueClp: l.vrValueClp?.toString() ?? '',
      });
      // Para dejar de ser predeterminado hay que marcar otro como predeterminado
      if (l.isDefault) this.listForm.controls.isDefault.disable();
      else this.listForm.controls.isDefault.enable();
      this.listError.set(null);
      this.listPanelOpen.set(true);
    }

    closeListPanel(): void {
      if (this.listForm.dirty && !confirm('Tienes cambios sin guardar. ¿Cerrar de todos modos?')) return;
      this.listPanelOpen.set(false);
    }

    /** Al marcar "predeterminado", se limpian las fechas (no puede tener vigencia) */
    onDefaultChange(checked: boolean): void {
      if (checked) this.listForm.patchValue({ validFrom: '', validTo: '' });
    }

    listInvalid(name: 'name' | 'vrValueClp'): boolean {
      const c = this.listForm.controls[name];
      return c.invalid && (c.touched || c.dirty);
    }

    saveList(): void {
      this.listForm.markAllAsTouched();
      if (this.listForm.invalid || this.savingList()) return;

      const v = this.listForm.getRawValue();
      const name = v.name.trim();
      const validFrom = v.validFrom || null;
      const validTo = v.validTo || null;
      const vrValueClp = v.vrValueClp ? Number(v.vrValueClp) : null;
      const current = this.editingList();

      let request;
      if (current) {
        const dto: UpdatePriceListDto = {};
        if (name !== current.name) dto.name = name;
        if (!current.isDefault && v.isDefault) dto.isDefault = true;
        if (validFrom !== current.validFrom) dto.validFrom = validFrom;
        if (validTo !== current.validTo) dto.validTo = validTo;
        if (vrValueClp !== current.vrValueClp) dto.vrValueClp = vrValueClp;
        if (Object.keys(dto).length === 0) { this.listPanelOpen.set(false); return; }
        request = this.api.updatePriceList(current.id, dto);
      } else {
        request = this.api.createPriceList({
          name,
          isDefault: v.isDefault,
          ...(validFrom ? { validFrom } : {}),
          ...(validTo ? { validTo } : {}),
          ...(vrValueClp ? { vrValueClp } : {}),
        });
      }

      this.savingList.set(true);
      this.listError.set(null);
      request.subscribe({
        next: (saved) => {
          this.savingList.set(false);
          this.listForm.markAsPristine();
          this.listPanelOpen.set(false);
          this.toast.success(current ? 'Arancel actualizado' : `Arancel "${saved.name}" creado`);
          this.reloadLists(saved.id); // si cambió el predeterminado, el anterior dejó de serlo
          if (current) this.loadItems(); // por si cambió el V.R.
        },
        error: (e: HttpErrorResponse) => {
          this.savingList.set(false);
          this.listError.set(
            e.status === 409 ? 'No se pudo guardar: no puedes quitar el V.R. si hay precios por V.R., o hay un conflicto con el arancel predeterminado.'
            : e.status === 400 ? 'Revisa los datos: nombre, fechas o V.R. no válidos.'
            : 'No pudimos guardar el arancel.',
          );
        },
      });
    }

    async archiveList(): Promise<void> {
      const l = this.selected();
      if (!l) return;
      if (l.isDefault && l.professionalId === null) {
        this.toast.error('Este es el arancel predeterminado de la clínica. Marca otro como predeterminado antes de archivarlo.');
        return;
      }
      const ok = await this.confirm.ask({
        title: 'Archivar arancel',
        message: `"${l.name}" dejará de usarse en agendas y presupuestos nuevos. Los presupuestos ya emitidos no cambian. Puedes restaurarlo cuando quieras.`,
        confirmText: 'Archivar',
        danger: true,
      });
      if (!ok) return;
      this.api.setPriceListArchived(l.id, true).subscribe({
        next: () => {
          this.toast.success(`"${l.name}" archivado`);
          this.reloadLists(); // vuelve al predeterminado
        },
        error: (e: HttpErrorResponse) => this.toast.error(e.status === 409
          ? 'No se puede archivar el arancel predeterminado. Elige otro primero.'
          : 'No pudimos archivar el arancel.'),
      });
    }

    restoreList(l: PriceList): void {
      this.api.setPriceListArchived(l.id, false).subscribe({
        next: () => {
          this.toast.success(`"${l.name}" restaurado`);
          this.reloadLists(l.id);
        },
        error: () => this.toast.error('No pudimos restaurar el arancel.'),
      });
    }

  // ---------- Arancel ----------
  select(id: string): void {
    this.selectedId.set(id);
    this.cancelEdit();
    this.closeAdd();
    this.editingVr.set(false);
    this.loadItems();
  }

  loadItems(): void {
    const id = this.selectedId();
    if (!id) return;
    this.loading.set(true);
    this.error.set(null);
    this.api.items(id).subscribe({
      next: (items) => { this.items.set(items); this.loading.set(false); },
      error: () => { this.error.set('No pudimos cargar los precios de este arancel.'); this.loading.set(false); },
    });
  }

  listLabel(l: PriceList): string {
    const parts = [l.name];
    if (l.isDefault) parts.push('· por defecto');
    if (l.validFrom || l.validTo) parts.push(`· ${shortDate(l.validFrom)} al ${shortDate(l.validTo)}`);
    return parts.join(' ');
  }

  // ---------- V.R. ----------
  startVr(): void {
    this.vrDraft.set(this.selected()?.vrValueClp?.toString() ?? '');
    this.editingVr.set(true);
  }

  saveVr(): void {
    const l = this.selected();
    if (!l || this.savingVr()) return;
    const raw = this.vrDraft().trim();
    const value = raw === '' ? null : Number(raw);
    if (value !== null && (!Number.isInteger(value) || value < 1 || value > VR_VALUE_CLP_MAX)) {
      this.error.set(`El V.R. debe ser un número entero entre 1 y ${VR_VALUE_CLP_MAX.toLocaleString('es-CL')}.`);
      return;
    }
    this.savingVr.set(true);
    this.api.updatePriceList(l.id, { vrValueClp: value }).subscribe({
      next: (updated) => {
        this.lists.update((ls) => ls.map((x) => (x.id === updated.id ? updated : x)));
        this.savingVr.set(false);
        this.editingVr.set(false);
        this.toast.success(value === null ? 'V.R. eliminado' : `V.R. actualizado a ${this.money(value)}`);
        this.loadItems(); // los precios por V.R. se recalculan en la API
      },
      error: (e: HttpErrorResponse) => {
        this.savingVr.set(false);
        this.error.set(e.status === 409
          ? 'No puedes quitar el V.R. mientras haya prestaciones con precio por V.R. en este arancel.'
          : 'No pudimos guardar el V.R.');
      },
    });
  }

  // ---------- Fila ----------
  startEdit(it: PriceListItem): void {
    this.editingId.set(it.service.id);
    this.rowError.set(null);
    this.draft.set({
      mode: it.pricingMode,
      value: (it.pricingMode === 'fixed' ? it.priceClp : it.vrUnits)?.toString() ?? '',
      allowsDiscount: it.allowsDiscount,
    });
  }

  cancelEdit(): void {
    this.editingId.set(null);
    this.rowError.set(null);
  }

  patchDraft(p: Partial<Draft>): void {
    this.draft.update((d) => ({ ...d, ...p }));
  }

  /** Precio que quedaría con el borrador actual (mismo cálculo que la API) */
  readonly preview = computed(() => {
    const d = this.draft();
    const n = Number(d.value);
    if (d.value.trim() === '' || !Number.isFinite(n)) return null;
    return effectivePriceClp(
      { pricingMode: d.mode, priceClp: d.mode === 'fixed' ? n : null, vrUnits: d.mode === 'vr' ? n : null },
      this.selected()?.vrValueClp ?? null,
    );
  });

  private buildDto(d: Draft): PutItemDto | string {
    const n = Number(d.value);
    if (d.value.trim() === '' || !Number.isFinite(n) || n < 0) return 'Ingresa un valor válido.';
    if (d.mode === 'fixed') {
      if (!Number.isInteger(n) || n > PRICE_CLP_MAX) return 'El precio debe ser un número entero de pesos.';
      return { pricingMode: 'fixed', priceClp: n, allowsDiscount: d.allowsDiscount };
    }
    if (Math.round(n * 100) / 100 !== n || n > VR_UNITS_MAX) return 'Las unidades V.R. admiten hasta 2 decimales.';
    if (!this.selected()?.vrValueClp) return 'Este arancel no tiene V.R. Defínelo arriba antes de usar precios por V.R.';
    return { pricingMode: 'vr', vrUnits: n, allowsDiscount: d.allowsDiscount };
  }

  saveRow(serviceId: string): void {
    const dto = this.buildDto(this.draft());
    if (typeof dto === 'string') { this.rowError.set(dto); return; }
    this.savingRow.set(true);
    this.api.putItem(this.selectedId(), serviceId, dto).subscribe({
      next: (item) => {
        this.items.update((list) => {
          const i = list.findIndex((x) => x.service.id === serviceId);
          return i === -1 ? [...list, item] : list.map((x, j) => (j === i ? item : x));
        });
        this.savingRow.set(false);
        this.cancelEdit();
        this.closeAdd();
        this.toast.success(`Precio de "${item.service.name}" guardado`);
      },
      error: (e: HttpErrorResponse) => {
        this.savingRow.set(false);
        this.rowError.set(
          e.status === 409 ? 'No se pudo guardar: un laboratorio no puede ir por V.R., la prestación está archivada o falta el V.R.'
          : e.status === 400 ? 'Revisa el valor ingresado.'
          : 'No pudimos guardar el precio.',
        );
      },
    });
  }

  async remove(it: PriceListItem): Promise<void> {
    const isProfessional = this.selected()?.professionalId !== null;
    const ok = await this.confirm.ask({
      title: 'Quitar del arancel',
      message: isProfessional
        ? `"${it.service.name}" dejará de tener precio propio en este arancel y se usará el precio del arancel de la clínica.`
        : `"${it.service.name}" quedará sin precio en este arancel. La prestación sigue existiendo en el catálogo.`,
      confirmText: 'Quitar',
      danger: true,
    });
    if (!ok) return;

    this.api.deleteItem(this.selectedId(), it.service.id).subscribe({
      next: () => {
        this.items.update((list) => list.filter((x) => x.service.id !== it.service.id));
        this.toast.success(`"${it.service.name}" quitada del arancel`);
      },
      error: () => this.toast.error('No pudimos quitar la prestación.'),
    });
  }

  // ---------- Agregar ----------
  openAdd(): void {
    this.cancelEdit();
    this.adding.set(true);
    this.addQuery.set('');
    this.addResults.set([]);
    this.addService.set(null);
  }

  closeAdd(): void {
    this.adding.set(false);
    this.addService.set(null);
  }

  onAddQuery(v: string): void {
    this.addQuery.set(v);
    this.addSearch$.next(v);
  }

  pickService(s: Service): void {
    this.addService.set(s);
    this.rowError.set(null);
    this.draft.set({ mode: 'fixed', value: '', allowsDiscount: true });
  }

  // ---------- Formato ----------
  /** Para la plantilla */
  date(iso: string | null): string {
    return shortDate(iso);
  }

  money(v: number | null): string {
    return v === null ? '—' : clp.format(v);
  }
}