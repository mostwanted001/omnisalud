import { Component, inject } from '@angular/core';
import { ActivatedRoute } from '@angular/router';

@Component({
  selector: 'app-coming-soon',
  template: `
    <h1 class="text-2xl font-semibold tracking-tight text-ink">{{ title }}</h1>
    <div class="mt-6 grid place-items-center rounded-2xl border border-dashed border-line bg-white px-6 py-20 text-center">
      <img src="brand/omnisalud-icon.png" alt="" class="size-12 opacity-80" />
      <p class="mt-4 font-medium text-ink">Estamos construyendo esta sección</p>
      <p class="mt-1 text-sm text-muted">Muy pronto vas a poder usarla aquí.</p>
    </div>
  `,
})
export class ComingSoon {
  readonly title: string = inject(ActivatedRoute).snapshot.data['title'] ?? '';
}