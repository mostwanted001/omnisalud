import { HttpErrorResponse } from '@angular/common/http';
import { Component, ElementRef, computed, inject, signal } from '@angular/core';
import { takeUntilDestroyed, toSignal } from '@angular/core/rxjs-interop';
import { NonNullableFormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { Observable, catchError, debounceTime, distinctUntilChanged, forkJoin, map, of, switchMap } from 'rxjs';
import { AuthService } from '../../../core/auth/auth.service';
import { ageFrom } from '../../../shared/format';
import { formatRutInput, isValidRut, normalizeRut } from '../../../shared/rut';
import { notFutureDate, rutValidator, todayISO } from '../../../shared/validators';
import type {
  CreatePatientDto, DocumentType, Insurance, Patient, PatientListItem, Sex, UpdatePatientDto,
} from '../patient.models';
import { PatientsService } from '../patients.service';
import { ToastService } from '../../../shared/ui/toast.service';
import { DatePicker } from '../../../shared/ui/date-picker/date-picker';

const GUARDIAN_FIELDS = ['guardianName', 'guardianDocument', 'guardianPhone', 'guardianRelationship'] as const;
type LoadState = 'loading' | 'ready' | 'notfound' | 'error';
type DuplicateMatch = { patient: PatientListItem; archived: boolean };

@Component({
  selector: 'app-patient-new',
  imports: [ReactiveFormsModule, RouterLink, DatePicker],
  templateUrl: './patient-new.html',
  host: { '(window:beforeunload)': 'onBeforeUnload($event)' },
})
export class PatientNew {
  private readonly fb = inject(NonNullableFormBuilder);
  private readonly api = inject(PatientsService);
  private readonly router = inject(Router);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly auth = inject(AuthService);
  private readonly toast = inject(ToastService);

  /** Si viene :id en la ruta, estamos editando */
  readonly patientId = inject(ActivatedRoute).snapshot.paramMap.get('id');
  readonly isEdit = this.patientId !== null;
  readonly loadState = signal<LoadState>(this.isEdit ? 'loading' : 'ready');
  private original: Patient | null = null;

  readonly today = todayISO();
  readonly saving = signal(false);
  readonly submitted = signal(false);
  readonly serverError = signal<string | null>(null);

  readonly isAdmin = computed(() => this.auth.session()?.role === 'admin');
  readonly duplicate = signal<DuplicateMatch | null>(null);
  readonly restoring = signal(false);
  readonly guardianManual = signal(false);
  private saved = false;

  readonly form = this.fb.group({
    documentType: this.fb.control<DocumentType>('rut'),
    documentNumber: ['', [Validators.required, rutValidator]],
    firstName: ['', [Validators.required, Validators.maxLength(80)]],
    lastName: ['', [Validators.required, Validators.maxLength(80)]],
    socialName: ['', Validators.maxLength(80)],
    birthDate: ['', notFutureDate],
    sex: this.fb.control<Sex | ''>(''),
    mobilePhone: ['', Validators.pattern(/^9\d{8}$/)],
    phone: ['', Validators.maxLength(20)],
    email: ['', [Validators.email, Validators.maxLength(120)]],
    address: ['', Validators.maxLength(160)],
    commune: ['', Validators.maxLength(60)],
    city: ['', Validators.maxLength(60)],
    insurance: this.fb.control<Insurance | ''>(''),
    occupation: ['', Validators.maxLength(80)],
    referralSource: ['', Validators.maxLength(80)],
    notes: ['', Validators.maxLength(1000)],
    guardianName: ['', Validators.maxLength(120)],
    guardianDocument: ['', Validators.maxLength(20)],
    guardianPhone: ['', Validators.maxLength(20)],
    guardianRelationship: ['', Validators.maxLength(40)],
  });

  // docType es un signal propio para poder fijarlo al cargar sin disparar valueChanges
  private readonly docType = signal<DocumentType>('rut');
  private readonly birthDate = toSignal(this.form.controls.birthDate.valueChanges, { initialValue: '' });

  readonly isRut = computed(() => this.docType() === 'rut');
  readonly isMinor = computed(() => {
    const age = ageFrom(this.birthDate() || null);
    return age !== null && age < 18;
  });
  readonly showGuardian = computed(() => this.isMinor() || this.guardianManual());

  constructor() {
    const doc = this.form.controls.documentNumber;

    // Al cambiar el tipo de documento (a mano), cambian las reglas y se limpia el número
    this.form.controls.documentType.valueChanges.pipe(takeUntilDestroyed()).subscribe((type) => {
      this.docType.set(type);
      this.applyDocumentRules(type);
      doc.setValue('');
    });

       // Aviso de duplicado en vivo: busca en activos y archivados (excluye al mismo paciente al editar)
       doc.valueChanges.pipe(
        debounceTime(400),
        map(() => this.normalizedDocument()),
        distinctUntilChanged(),
        switchMap((value) => {
          if (!value) return of(null);
          const type = this.form.controls.documentType.value;
          const match = (items: PatientListItem[]) =>
            items.find((p) => p.id !== this.patientId && p.documentType === type && p.documentNumber === value) ?? null;

          return forkJoin({
            active: this.api.list({ q: value, limit: 5 }).pipe(map((r) => match(r.items))),
            archived: this.api.list({ q: value, limit: 5, archived: true }).pipe(map((r) => match(r.items))),
          }).pipe(
            map(({ active, archived }): DuplicateMatch | null =>
              active ? { patient: active, archived: false }
              : archived ? { patient: archived, archived: true }
              : null),
            catchError(() => of(null)),
          );
        }),
        takeUntilDestroyed(),
      ).subscribe((d) => this.duplicate.set(d));

    if (this.patientId) this.load(this.patientId);
  }

  private applyDocumentRules(type: DocumentType): void {
    const doc = this.form.controls.documentNumber;
    doc.setValidators(type === 'rut'
      ? [Validators.required, rutValidator]
      : [Validators.required, Validators.maxLength(20)]);
    doc.updateValueAndValidity({ emitEvent: false });
  }

  /** Carga el paciente y llena el formulario */
  private load(id: string): void {
    this.api.get(id).subscribe({
      next: (p) => {
        this.original = p;
        // Primero el tipo, sin disparar la limpieza del número
        this.form.controls.documentType.setValue(p.documentType, { emitEvent: false });
        this.docType.set(p.documentType);
        this.applyDocumentRules(p.documentType);

        this.form.patchValue({
          documentNumber: p.documentType === 'rut' ? formatRutInput(p.documentNumber) : p.documentNumber,
          firstName: p.firstName,
          lastName: p.lastName,
          socialName: p.socialName ?? '',
          birthDate: p.birthDate ?? '',
          sex: p.sex ?? '',
          mobilePhone: p.mobilePhone?.replace(/^\+56/, '') ?? '',
          phone: p.phone ?? '',
          email: p.email ?? '',
          address: p.address ?? '',
          commune: p.commune ?? '',
          city: p.city ?? '',
          insurance: p.insurance ?? '',
          occupation: p.occupation ?? '',
          referralSource: p.referralSource ?? '',
          notes: p.notes ?? '',
          guardianName: p.guardianName ?? '',
          guardianDocument: p.guardianDocument ?? '',
          guardianPhone: p.guardianPhone ?? '',
          guardianRelationship: p.guardianRelationship ?? '',
        });
        this.guardianManual.set(GUARDIAN_FIELDS.some((f) => !!p[f]));
        this.form.markAsPristine();
        this.loadState.set('ready');
      },
      error: (e: HttpErrorResponse) =>
        this.loadState.set(e.status === 404 || e.status === 400 ? 'notfound' : 'error'),
    });
  }

  /** Documento listo para la API, o '' si todavía no es válido */
  private normalizedDocument(): string {
    const v = this.form.controls.documentNumber.value.trim();
    if (this.isRut()) return isValidRut(v) ? normalizeRut(v) : '';
    return v;
  }

  invalid(name: string): boolean {
    const c = this.form.get(name);
    return !!c && c.invalid && (c.touched || this.submitted());
  }

  onDocumentInput(): void {
    if (!this.isRut()) return;
    const c = this.form.controls.documentNumber;
    c.setValue(formatRutInput(c.value), { emitEvent: false });
  }

  onPhoneInput(): void {
    const c = this.form.controls.mobilePhone;
    c.setValue(c.value.replace(/\D/g, '').slice(0, 9), { emitEvent: false });
  }

  /** "mARTINA paz" → "Martina Paz" al salir del campo */
  capitalize(field: 'firstName' | 'lastName' | 'socialName' | 'guardianName'): void {
    const c = this.form.controls[field];
    const v = c.value.trim().toLocaleLowerCase('es-CL')
      .replace(/(^|[\s-])(\p{L})/gu, (_m: string, sep: string, ch: string) => sep + ch.toLocaleUpperCase('es-CL'));
    if (v !== c.value) c.setValue(v);
  }

  submit(): void {
    this.submitted.set(true);
    this.serverError.set(null);
    this.form.markAllAsTouched();

    if (this.form.invalid) {
      this.host.nativeElement
        .querySelector<HTMLElement>('input.ng-invalid, select.ng-invalid, textarea.ng-invalid')
        ?.focus();
      return;
    }
    if (this.duplicate()) return;

    let request: Observable<Patient>;
    if (this.patientId) {
      const patch = this.toPatch();
      if (Object.keys(patch).length === 0) {   // nada cambió
        this.saved = true;
        void this.router.navigate(['/pacientes', this.patientId]);
        return;
      }
      request = this.api.update(this.patientId, patch);
    } else {
      request = this.api.create(this.toPayload());
    }

    this.saving.set(true);
    request.subscribe({
      next: (p) => {
        this.saved = true;
        this.toast.success(this.patientId ? 'Cambios guardados' : `Paciente ${p.firstName} ${p.lastName} creado`);
        void this.router.navigate(['/pacientes', this.patientId ?? p.id]);
      },
      error: (e: HttpErrorResponse) => {
        this.saving.set(false);
        this.serverError.set(
          e.status === 409 ? 'Ya existe un paciente con ese documento en tu clínica (puede estar archivado).'
          : e.status === 404 ? 'Este paciente ya no existe o no pertenece a tu clínica.'
          : e.status === 400 ? 'Revisa los datos ingresados.'
          : 'No pudimos guardar el paciente. Inténtalo de nuevo.',
        );
      },
    });
  }

    /** Restaura al paciente archivado que tiene este documento y abre su ficha (solo admin). */
    restoreDuplicate(): void {
      const d = this.duplicate();
      if (!d?.archived || !this.isAdmin() || this.restoring()) return;

      this.restoring.set(true);
      this.api.unarchive(d.patient.id).subscribe({
        next: () => {
          this.saved = true; // no preguntar por cambios sin guardar al salir
          void this.router.navigate(['/pacientes', d.patient.id]);
        },
        error: () => {
          this.restoring.set(false);
          this.serverError.set('No pudimos restaurar al paciente. Inténtalo de nuevo.');
        },
      });
    }

  /** Alta: solo los campos con valor */
  private toPayload(): CreatePatientDto {
    const raw = this.form.getRawValue();
    const out: Record<string, string> = {};
    for (const [key, value] of Object.entries(raw)) {
      const v = value.trim();
      if (v) out[key] = v;
    }
    out['documentNumber'] = this.normalizedDocument();
    if (raw.mobilePhone) out['mobilePhone'] = `+56${raw.mobilePhone}`;
    if (!this.showGuardian()) GUARDIAN_FIELDS.forEach((f) => delete out[f]);
    return out as unknown as CreatePatientDto;
  }

  /** Edición: solo lo que cambió; un campo vaciado se envía como null */
  private toPatch(): UpdatePatientDto {
    const next = this.toPayload() as unknown as Record<string, string | undefined>;
    const orig = this.original as unknown as Record<string, string | null>;
    const out: Record<string, string | null> = {};
    for (const key of Object.keys(this.form.controls)) {
      const n = next[key] ?? null;
      const o = orig?.[key] ?? null;
      if (n !== o) out[key] = n;
    }
    return out as UpdatePatientDto;
  }

  /** Usado por canDeactivate: avisa si hay cambios sin guardar */
  canLeave(): boolean {
    return this.saved || !this.form.dirty || confirm('Tienes cambios sin guardar. ¿Salir de todos modos?');
  }

  onBeforeUnload(e: BeforeUnloadEvent): void {
    if (!this.saved && this.form.dirty) e.preventDefault();
  }
}