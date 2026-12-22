import { Injectable, computed, inject, linkedSignal } from '@angular/core';
import { AuthService } from '../auth/auth.service';
import { BranchOption } from '../auth/auth.models';

@Injectable({ providedIn: 'root' })
export class BranchService {
  private readonly auth = inject(AuthService);

  readonly branches = computed<BranchOption[]>(() => this.auth.session()?.branches ?? []);
  readonly hasMany = computed(() => this.branches().length > 1);

  private readonly storageKey = computed(() => {
    const clinicId = this.auth.session()?.clinic?.id;
    return clinicId ? `os.branch.${clinicId}` : null;
  });

  private readonly selectedId = linkedSignal<string | null>(() => {
    const key = this.storageKey();
    if (!key) return null;
    try {
      return localStorage.getItem(key);
    } catch {
      return null;
    }
  });

  /** Sucursal actual: la elegida si sigue siendo válida; si no, la principal. */
  readonly current = computed<BranchOption | null>(() => {
    const list = this.branches();
    if (list.length === 0) return null;
    const chosen = list.find((b) => b.id === this.selectedId());
    return chosen ?? list.find((b) => b.isMain) ?? list[0];
  });

  select(id: string): void {
    if (!this.branches().some((b) => b.id === id)) return; // solo sucursales permitidas
    this.selectedId.set(id);
    const key = this.storageKey();
    if (!key) return;
    try {
      localStorage.setItem(key, id);
    } catch {
      /* modo privado o almacenamiento lleno: se usa solo en memoria */
    }
  }
}