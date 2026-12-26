import { Component, ElementRef, effect, inject, viewChild } from '@angular/core';
import { ConfirmService } from './confirm.service';

@Component({
  selector: 'app-confirm-dialog',
  template: `
    <dialog #dlg (cancel)="$event.preventDefault(); confirm.close(false)" (click)="onBackdrop($event)"
            aria-labelledby="confirm-title" aria-describedby="confirm-msg"
            class="m-auto w-[calc(100%-2rem)] max-w-md rounded-2xl p-0 shadow-xl backdrop:bg-ink/40">
      @if (confirm.current(); as c) {
        <div class="p-6">
          <h2 id="confirm-title" class="text-lg font-bold text-ink">{{ c.title }}</h2>
          <p id="confirm-msg" class="mt-2 text-sm text-ink/70">{{ c.message }}</p>
          <div class="mt-6 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <button type="button" (click)="confirm.close(false)" autofocus
                    class="rounded-lg border border-line px-4 py-2.5 text-sm font-medium text-ink hover:bg-canvas">
              {{ c.cancelText ?? 'Cancelar' }}
            </button>
            <button type="button" (click)="confirm.close(true)"
                    class="rounded-lg px-4 py-2.5 text-sm font-semibold text-white"
                    [class]="c.danger ? 'bg-danger hover:bg-danger/90' : 'bg-primary hover:bg-primary/90'">
              {{ c.confirmText ?? 'Confirmar' }}
            </button>
          </div>
        </div>
      }
    </dialog>
  `,
})
export class ConfirmDialog {
  readonly confirm = inject(ConfirmService);
  private readonly dlg = viewChild.required<ElementRef<HTMLDialogElement>>('dlg');

  constructor() {
    effect(() => {
      const d = this.dlg().nativeElement;
      if (this.confirm.current() && !d.open) d.showModal();
      if (!this.confirm.current() && d.open) d.close();
    });
  }

  /** Clic fuera del cuadro = cancelar */
  onBackdrop(e: MouseEvent): void {
    if (e.target === this.dlg().nativeElement) this.confirm.close(false);
  }
}