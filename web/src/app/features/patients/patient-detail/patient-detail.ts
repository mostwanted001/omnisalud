import { HttpErrorResponse } from '@angular/common/http';
import { Component, computed, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { catchError, map, of, switchMap, tap } from 'rxjs';
import { AuthService } from '../../../core/auth/auth.service';
import { ageFrom, formatDate, formatDocument, initials, whatsappUrl } from '../../../shared/format';
import { DOCUMENT_LABEL, INSURANCE_LABEL, SEX_LABEL, type Patient } from '../patient.models';
import { PatientsService } from '../patients.service';
import { ConfirmService } from '../../../shared/ui/confirm.service';
import { ToastService } from '../../../shared/ui/toast.service';

type Status = 'loading' | 'ok' | 'notfound' | 'error';
interface Section { title: string; rows: [string, string | null][] }

@Component({
  selector: 'app-patient-detail',
  imports: [RouterLink],
  templateUrl: './patient-detail.html',
  host: { '(document:keydown.escape)': 'menuOpen.set(false)' },
})
export class PatientDetail {
  private readonly api = inject(PatientsService);
  private readonly auth = inject(AuthService);
  private readonly confirm = inject(ConfirmService);
  private readonly toast = inject(ToastService);

  readonly patient = signal<Patient | null>(null);
  readonly status = signal<Status>('loading');
  readonly menuOpen = signal(false);
  readonly busy = signal(false);
  readonly actionError = signal<string | null>(null);

  readonly isAdmin = computed(() => this.auth.session()?.role === 'admin');
  readonly tabs = ['Resumen', 'Ficha clínica', 'Citas', 'Presupuestos'];

  readonly name = computed(() => {
    const p = this.patient();
    return p ? p.socialName || `${p.firstName} ${p.lastName}` : '';
  });
  readonly initials = computed(() => initials(this.name()));
  readonly age = computed(() => ageFrom(this.patient()?.birthDate ?? null));
  readonly document = computed(() => {
    const p = this.patient();
    return p ? `${DOCUMENT_LABEL[p.documentType]} ${formatDocument(p.documentType, p.documentNumber)}` : '';
  });
  readonly whatsapp = computed(() => {
    const phone = this.patient()?.mobilePhone;
    return phone ? whatsappUrl(phone) : null;
  });

  readonly sections = computed<Section[]>(() => {
    const p = this.patient();
    if (!p) return [];
    const place = [p.address, p.commune, p.city].filter(Boolean).join(', ') || null;
    const sections: Section[] = [
      { title: 'Contacto', rows: [
        ['Celular', p.mobilePhone], ['Teléfono fijo', p.phone], ['Email', p.email], ['Dirección', place],
      ] },
      { title: 'Datos personales', rows: [
        ['Documento', this.document()],
        ['Fecha de nacimiento', formatDate(p.birthDate)],
        ['Sexo', p.sex ? SEX_LABEL[p.sex] : null],
        ['Ocupación', p.occupation],
      ] },
      { title: 'Previsión y otros', rows: [
        ['Previsión', p.insurance ? INSURANCE_LABEL[p.insurance] : null],
        ['¿Cómo nos conoció?', p.referralSource],
        ['Paciente desde', formatDate(p.createdAt)],
      ] },
    ];
    if (p.guardianName || p.guardianPhone || p.guardianDocument) {
      sections.push({ title: 'Apoderado', rows: [
        ['Nombre', p.guardianName], ['Relación', p.guardianRelationship],
        ['Documento', p.guardianDocument], ['Teléfono', p.guardianPhone],
      ] });
    }
    return sections;
  });

  constructor() {
    inject(ActivatedRoute).paramMap.pipe(
      map((params) => params.get('id') ?? ''),
      tap(() => { this.status.set('loading'); this.patient.set(null); }),
      switchMap((id) => this.api.get(id).pipe(
        map((p) => ({ p, status: 'ok' as Status })),
        catchError((e: HttpErrorResponse) =>
          of({ p: null, status: (e.status === 404 || e.status === 400 ? 'notfound' : 'error') as Status })),
      )),
      takeUntilDestroyed(),
    ).subscribe(({ p, status }) => {
      this.patient.set(p);
      this.status.set(status);
    });
  }

  async toggleArchive(): Promise<void> {
    const p = this.patient();
    if (!p || this.busy()) return;
    this.menuOpen.set(false);
    const archiving = p.isActive;

    if (archiving && !(await this.confirm.ask({
      title: 'Archivar paciente',
      message: `${this.name()} dejará de aparecer en la lista de activos. Su ficha y su historial se conservan, y podrás restaurarlo cuando quieras.`,
      confirmText: 'Archivar',
      danger: true,
    }))) return;

    this.busy.set(true);
    this.actionError.set(null);
    (archiving ? this.api.archive(p.id) : this.api.unarchive(p.id)).subscribe({
      next: () => {
        this.patient.set({ ...p, isActive: !archiving });
        this.busy.set(false);
        this.toast.success(archiving ? `${this.name()} archivado` : `${this.name()} restaurado`);
      },
      error: () => {
        this.busy.set(false);
        this.toast.error('No pudimos completar la acción. Inténtalo de nuevo.');
      },
    });
  }
}
