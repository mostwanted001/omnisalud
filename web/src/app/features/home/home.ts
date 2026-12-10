import { Component, inject } from '@angular/core';
import { AuthService } from '../../core/auth/auth.service';

@Component({
  selector: 'app-home',
  template: `
    <div class="grid min-h-dvh place-items-center p-6">
      <div class="w-full max-w-md rounded-2xl border border-line bg-white p-8 shadow-lg shadow-primary/5">
        <img src="brand/omnisalud-icon.png" alt="" class="size-12" />
        <h1 class="mt-4 text-xl font-semibold text-ink">Hola, {{ session()?.user?.fullName }}</h1>
        <p class="mt-1 text-sm text-muted">{{ session()?.clinic?.name }} · {{ session()?.role }}</p>
        <button
          type="button" (click)="logout()"
          class="mt-6 rounded-lg border border-line px-4 py-2 text-sm font-medium text-ink transition hover:bg-canvas"
        >
          Cerrar sesión
        </button>
      </div>
    </div>
  `,
})
export class Home {
  private readonly auth = inject(AuthService);
  readonly session = this.auth.session;
  logout(): void {
    this.auth.logout();
  }
}