import { Component, inject } from '@angular/core';
import { ToastService } from './toast.service';

@Component({
  selector: 'app-toast-host',
  template: `
    <div class="pointer-events-none fixed inset-x-0 bottom-4 z-[60] flex flex-col items-center gap-2 px-4 sm:inset-x-auto sm:right-6 sm:items-end"
         aria-live="polite" aria-atomic="false">
      @for (t of toasts.toasts(); track t.id) {
        <div class="pointer-events-auto flex w-full max-w-sm items-start gap-3 rounded-xl border bg-white px-4 py-3 text-sm shadow-lg"
             [class]="t.kind === 'success' ? 'border-emerald-200' : t.kind === 'error' ? 'border-danger/30' : 'border-line'"
             [attr.role]="t.kind === 'error' ? 'alert' : 'status'">
          <span class="mt-0.5 grid size-5 shrink-0 place-items-center rounded-full text-white"
                [class]="t.kind === 'success' ? 'bg-emerald-600' : t.kind === 'error' ? 'bg-danger' : 'bg-primary'" aria-hidden="true">
            @if (t.kind === 'success') {
              <svg class="size-3.5" fill="none" viewBox="0 0 24 24" stroke-width="3" stroke="currentColor"><path stroke-linecap="round" stroke-linejoin="round" d="m4.5 12.75 6 6 9-13.5" /></svg>
            } @else {
              <span class="text-xs font-bold">!</span>
            }
          </span>
          <p class="flex-1 text-ink">{{ t.message }}</p>
          <button type="button" (click)="toasts.dismiss(t.id)" class="-m-1 rounded p-1 text-muted hover:text-ink" aria-label="Cerrar aviso">
            <svg class="size-4" fill="none" viewBox="0 0 24 24" stroke-width="2" stroke="currentColor" aria-hidden="true"><path stroke-linecap="round" stroke-linejoin="round" d="M6 18 18 6M6 6l12 12" /></svg>
          </button>
        </div>
      }
    </div>
  `,
})
export class ToastHost {
  readonly toasts = inject(ToastService);
}