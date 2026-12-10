import { HttpErrorResponse } from '@angular/common/http';
import { Component, inject, signal } from '@angular/core';
import { NonNullableFormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { Router } from '@angular/router';
import type { ClinicOption, Role } from '../../../core/auth/auth.models';
import { AuthService } from '../../../core/auth/auth.service';

const ROLE_LABEL: Record<Role, string> = {
  admin: 'Administrador',
  dentist: 'Dentista',
  assistant: 'Asistente',
  reception: 'Recepción',
};

@Component({
  selector: 'app-login',
  imports: [ReactiveFormsModule],
  templateUrl: './login.html',
})
export class Login {
  private readonly auth = inject(AuthService);
  private readonly router = inject(Router);
  private readonly fb = inject(NonNullableFormBuilder);

  readonly form = this.fb.group({
    email: ['', [Validators.required, Validators.email, Validators.maxLength(254)]],
    password: ['', [Validators.required, Validators.maxLength(256)]],
  });

  readonly loading = signal(false);
  readonly error = signal<string | null>(null);
  readonly showPassword = signal(false);
  readonly clinics = signal<ClinicOption[] | null>(null);
  readonly roleLabel = ROLE_LABEL;

  submit(clinicId?: string): void {
    if (this.form.invalid) {
      this.form.markAllAsTouched();
      return;
    }
    this.loading.set(true);
    this.error.set(null);

    const { email, password } = this.form.getRawValue();
    this.auth.login(email.trim(), password, clinicId).subscribe({
      next: (res) => {
        this.loading.set(false);
        if ('requiresClinic' in res) {
          this.clinics.set(res.clinics);
          return;
        }
        this.form.reset(); // la contraseña no queda en memoria
        this.clinics.set(null);
        void this.router.navigateByUrl('/');
      },
      error: (e: unknown) => {
        this.loading.set(false);
        this.clinics.set(null);
        this.form.controls.password.reset();
        this.error.set(messageFor(e));
      },
    });
  }

  back(): void {
    this.clinics.set(null);
    this.form.controls.password.reset();
  }

  invalid(name: 'email' | 'password'): boolean {
    const c = this.form.controls[name];
    return c.invalid && (c.touched || c.dirty);
  }
}

function messageFor(e: unknown): string {
  if (e instanceof HttpErrorResponse) {
    if (e.status === 401) return 'Correo o contraseña incorrectos.';
    if (e.status === 429) return 'Demasiados intentos. Espera un minuto e inténtalo de nuevo.';
    if (e.status === 400) return 'Revisa el correo y la contraseña ingresados.';
    if (e.status === 0) return 'No pudimos conectar con el servidor. Revisa tu conexión.';
  }
  return 'Ocurrió un error inesperado. Inténtalo nuevamente.';
}