import { HttpErrorResponse } from '@angular/common/http';
import { Component, ElementRef, computed, inject, signal } from '@angular/core';
import { takeUntilDestroyed, toSignal } from '@angular/core/rxjs-interop';
import { NonNullableFormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';
import { catchError, debounceTime, distinctUntilChanged, map, of, switchMap } from 'rxjs';
import { ageFrom } from '../../../shared/format';
import { formatRutInput, isValidRut, normalizeRut } from '../../../shared/rut';
import { notFutureDate, rutValidator, todayISO } from '../../../shared/validators';
import type { CreatePatientDto, DocumentType, Insurance, PatientListItem, Sex } from '../patient.models';
import { PatientsService } from '../patients.service';

const GUARDIAN_FIELDS = ['guardianName', 'guardianDocument', 'guardianPhone', 'guardianRelationship'] as const;

@Component({
  selector: 'app-patient-new',
  imports: [ReactiveFormsModule, RouterLink],
  templateUrl: './patient-new.html',
  host: { '(window:beforeunload)': 'onBeforeUnload($event)' },
})
export class PatientNew {
  private readonly fb = inject(NonNullableFormBuilder);
  private readonly api = inject(PatientsService);
  private readonly router = inject(Router);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);

  readonly today = todayISO();
  readonly saving = signal(false);
  readonly submitted = signal(false);
  readonly serverError = signal<string | null>(null);
  readonly duplicate = signal<PatientListItem | null>(null);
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

  private readonly docType = toSignal(this.form.controls.documentType.valueChanges, { initialValue: 'rut' as DocumentType });
  private readonly birthDate = toSignal(this.form.controls.birthDate.valueChanges, { initialValue: '' });

  readonly isRut = computed(() => this.docType() === 'rut');
  readonly isMinor = computed(() => {
    const age = ageFrom(this.birthDate() || null);
    return age !== null && age < 18;
  });
  readonly showGuardian = computed(() => this.isMinor() || this.guardianManual());

  constructor() {
    const doc = this.form.controls.documentNumber;

    // Al cambiar el tipo de documento, cambian las reglas del número
    this.form.controls.documentType.valueChanges.pipe(takeUntilDestroyed()).subscribe((type) => {
      doc.setValidators(type === 'rut'
        ? [Validators.required, rutValidator]
        : [Validators.required, Validators.maxLength(20)]);
      doc.setValue('');
    });

    // Aviso de duplicado en vivo
    doc.valueChanges.pipe(
      debounceTime(400),
      map(() => this.normalizedDocument()),
      distinctUntilChanged(),
      switchMap((value) => !value ? of(null) :
        this.api.list({ q: value, limit: 5 }).pipe(
          map((r) => r.items.find((p) =>
            p.documentType === this.form.controls.documentType.value && p.documentNumber === value) ?? null),
          catchError(() => of(null)),
        )),
      takeUntilDestroyed(),
    ).subscribe((p) => this.duplicate.set(p));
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

    this.saving.set(true);
    this.api.create(this.toPayload()).subscribe({
      next: (p) => {
        this.saved = true;
        this.router.navigate(['/pacientes', p.id]);
      },
      error: (e: HttpErrorResponse) => {
        this.saving.set(false);
        this.serverError.set(
          e.status === 409 ? 'Ya existe un paciente con ese documento en tu clínica.'
          : e.status === 400 ? 'Revisa los datos ingresados.'
          : 'No pudimos guardar el paciente. Inténtalo de nuevo.',
        );
      },
    });
  }

  /** Solo enviamos los campos con valor; nada vacío */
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

  /** Usado por canDeactivate: avisa si hay cambios sin guardar */
  canLeave(): boolean {
    return this.saved || !this.form.dirty || confirm('Tienes cambios sin guardar. ¿Salir de todos modos?');
  }

  onBeforeUnload(e: BeforeUnloadEvent): void {
    if (!this.saved && this.form.dirty) e.preventDefault();
  }
}
