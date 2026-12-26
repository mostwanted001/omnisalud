import { Component, computed, input } from '@angular/core';

/**
 * Esqueleto de carga para listas: tabla en escritorio y tarjetas en móvil.
 * Respeta "reducir movimiento" (sin animación) y anuncia la carga a lectores de pantalla.
 */
@Component({
  selector: 'app-list-skeleton',
  template: `
    <div role="status" aria-live="polite" class="mt-4">
      <span class="sr-only">{{ label() }}</span>

      <!-- Escritorio -->
      <div class="hidden overflow-hidden rounded-xl border border-line bg-white md:block" aria-hidden="true">
        <div class="flex gap-4 bg-canvas px-4 py-3">
          @for (c of colList(); track $index) {
            <div class="h-3 rounded bg-line" [style.width]="c"></div>
          }
        </div>
        <div class="divide-y divide-line">
          @for (r of rowList(); track $index) {
            <div class="flex items-center gap-4 px-4 py-4 animate-pulse motion-reduce:animate-none">
              @for (c of colList(); track $index; let first = $first) {
                <div class="rounded bg-canvas" [class]="first ? 'h-4' : 'h-3'" [style.width]="c"></div>
              }
              <div class="ml-auto h-7 w-20 rounded-lg bg-canvas"></div>
            </div>
          }
        </div>
      </div>

      <!-- Móvil -->
      <ul class="space-y-3 md:hidden" aria-hidden="true">
        @for (r of rowList(); track $index) {
          <li class="rounded-xl border border-line bg-white p-4 animate-pulse motion-reduce:animate-none">
            <div class="h-4 w-2/3 rounded bg-canvas"></div>
            <div class="mt-2 h-3 w-1/2 rounded bg-canvas"></div>
            <div class="mt-4 flex gap-2">
              <div class="h-9 flex-1 rounded-lg bg-canvas"></div>
              <div class="h-9 flex-1 rounded-lg bg-canvas"></div>
            </div>
          </li>
        }
      </ul>
    </div>
  `,
})
export class ListSkeleton {
  /** Filas a dibujar */
  readonly rows = input(6);
  /** Ancho de cada columna (CSS), en orden */
  readonly cols = input<string[]>(['30%', '20%', '15%', '10%']);
  /** Texto para lectores de pantalla */
  readonly label = input('Cargando…');

  readonly rowList = computed(() => Array.from({ length: this.rows() }));
  readonly colList = computed(() => this.cols());
}