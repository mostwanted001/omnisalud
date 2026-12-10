import { Component, computed, inject } from '@angular/core';
import { AuthService } from '../../core/auth/auth.service';

@Component({
  selector: 'app-home',
  template: `
    <h1 class="text-2xl font-semibold tracking-tight text-ink">Hola, {{ firstName() }} 👋</h1>
    <p class="mt-1 text-sm text-muted">Este es el resumen de {{ session()?.clinic?.name }}.</p>

    <div class="mt-8 grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
      @for (card of cards; track card) {
        <div class="rounded-2xl border border-line bg-white p-5 shadow-xs">
          <p class="text-sm text-muted">{{ card }}</p>
          <p class="mt-2 text-2xl font-semibold text-ink">—</p>
          <p class="mt-1 text-xs text-muted">Disponible pronto</p>
        </div>
      }
    </div>
  `,
})
export class Home {
  readonly session = inject(AuthService).session;
  readonly firstName = computed(() => this.session()?.user.fullName.split(' ')[0] ?? '');
  readonly cards = ['Citas de hoy', 'Pacientes activos', 'Presupuestos pendientes'];
}