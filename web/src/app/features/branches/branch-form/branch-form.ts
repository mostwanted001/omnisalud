import { Component, HostListener, computed, inject,signal } from '@angular/core';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { HttpErrorResponse } from '@angular/common/http';
import { BranchesService } from '../branches.service';
import { BRANCH_LIMITS as L, Branch, CreateBranchDto, UpdateBranchDto } from '../branch.models';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { AuthService } from '../../../core/auth/auth.service';

type FieldKey = 'name' | 'address' | 'commune' | 'city' | 'phone';
const FIELDS: FieldKey[] = ['name', 'address', 'commune', 'city', 'phone'];

@Component({
  selector: 'app-branch-form',
  imports: [ReactiveFormsModule, RouterLink],
  templateUrl: './branch-form.html',
})
export class BranchForm {
  private readonly api = inject(BranchesService);
  private readonly router = inject(Router);
  private readonly fb = inject(FormBuilder).nonNullable;
  private readonly auth = inject(AuthService);

  /** Viene de la ruta (:id) gracias a withComponentInputBinding; vacío = crear. */
  private readonly route = inject(ActivatedRoute);
  readonly id = signal<string | null>(this.route.snapshot.paramMap.get('id'));

  readonly isEdit = computed(() => !!this.id());

  readonly L = L;
  readonly loading = signal(false);
  readonly saving = signal(false);
  readonly error = signal<string | null>(null);
  private original: Branch | null = null;
  private saved = false;

  readonly form = this.fb.group({
    name: ['', [Validators.required, Validators.maxLength(L.name)]],
    address: ['', Validators.maxLength(L.address)],
    commune: ['', Validators.maxLength(L.commune)],
    city: ['', Validators.maxLength(L.city)],
    phone: ['', Validators.maxLength(L.phone)],
  });

  ngOnInit(): void {
    const id = this.id();
    if (!id) return;
    this.loading.set(true);
    this.api.listAll().subscribe({
      next: (list) => {
        const b = list.find((x) => x.id === id);
        if (!b || !b.isActive) {
          this.error.set('La sucursal no existe o está archivada.');
          this.loading.set(false);
          return;
        }
        this.original = b;
        this.form.reset({
          name: b.name,
          address: b.address ?? '',
          commune: b.commune ?? '',
          city: b.city ?? '',
          phone: b.phone ?? '',
        });
        this.loading.set(false);
      },
      error: () => {
        this.error.set('No pudimos cargar la sucursal.');
        this.loading.set(false);
      },
    });
  }

  invalid(field: FieldKey): boolean {
    const c = this.form.controls[field];
    return c.invalid && (c.touched || c.dirty);
  }

  submit(): void {
    this.form.markAllAsTouched();
    if (this.form.invalid || this.saving()) return;

    const v = this.form.getRawValue();
    const clean = (s: string) => s.trim();
    this.saving.set(true);
    this.error.set(null);

    const request = this.isEdit() ? this.api.update(this.id()!, this.changes(v)) : this.api.create(this.payload(v));

    request.subscribe({
      next: () => {
        this.saved = true;
        this.auth.refresh().subscribe();
        this.router.navigate(['/configuracion/sucursales']);
      },
      error: (e: HttpErrorResponse) => {
        this.saving.set(false);
        this.error.set(
          e.status === 400 ? 'Revisa los datos: hay un campo con un formato no válido.'
          : e.status === 404 ? 'La sucursal ya no existe.'
          : e.status === 409 ? 'Ya existe una sucursal con ese nombre.'
          : 'No pudimos guardar. Intenta de nuevo.',
        );
      },
    });
    void clean;
  }

  /** Alta: omite los opcionales vacíos. */
  private payload(v: Record<FieldKey, string>): CreateBranchDto {
    const dto: CreateBranchDto = { name: v.name.trim() };
    for (const k of FIELDS.slice(1) as Exclude<FieldKey, 'name'>[]) {
      const t = v[k].trim();
      if (t) dto[k] = t;
    }
    return dto;
  }

  /** Edición: solo lo que cambió; vaciado = null (name nunca va vacío). */
  private changes(v: Record<FieldKey, string>): UpdateBranchDto {
    const o = this.original!;
    const dto: UpdateBranchDto = {};
    const name = v.name.trim();
    if (name !== o.name) dto.name = name;
    for (const k of FIELDS.slice(1) as Exclude<FieldKey, 'name'>[]) {
      const now = v[k].trim() || null;
      if (now !== (o[k] ?? null)) dto[k] = now;
    }
    return dto;
  }

  canLeave(): boolean {
    return this.saved || !this.form.dirty || confirm('Tienes cambios sin guardar. ¿Salir de todas formas?');
  }

  @HostListener('window:beforeunload', ['$event'])
  onBeforeUnload(e: BeforeUnloadEvent): void {
    if (!this.saved && this.form.dirty) e.preventDefault();
  }
}