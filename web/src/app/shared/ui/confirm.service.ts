import { Injectable, signal } from '@angular/core';

export interface ConfirmOptions {
  title: string;
  message: string;
  confirmText?: string;
  cancelText?: string;
  danger?: boolean;
}
type Pending = ConfirmOptions & { resolve: (ok: boolean) => void };

@Injectable({ providedIn: 'root' })
export class ConfirmService {
  readonly current = signal<Pending | null>(null);

  /** Abre el modal y resuelve true si confirma, false si cancela o cierra. */
  ask(options: ConfirmOptions): Promise<boolean> {
    this.current()?.resolve(false); // si había otro abierto, se cancela
    return new Promise((resolve) => this.current.set({ ...options, resolve }));
  }

  close(ok: boolean): void {
    const c = this.current();
    if (!c) return;
    this.current.set(null);
    c.resolve(ok);
  }
}