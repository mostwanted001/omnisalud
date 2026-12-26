import { Component, computed, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { BranchesService } from '../branches.service';
import { Branch } from '../branch.models';
import { AuthService } from '../../../core/auth/auth.service';
import { ConfirmService } from '../../../shared/ui/confirm.service';
import { ToastService } from '../../../shared/ui/toast.service';

type Tab = 'active' | 'archived';

@Component({
  selector: 'app-branches-list',
  imports: [RouterLink],
  templateUrl: './branches-list.html',
})
export class BranchesList {
  private readonly api = inject(BranchesService);
  private readonly auth = inject(AuthService);
  private readonly confirm = inject(ConfirmService);
  private readonly toast = inject(ToastService);


  readonly all = signal<Branch[]>([]);
  readonly loading = signal(true);
  readonly error = signal<string | null>(null);
  readonly tab = signal<Tab>('active');
  readonly busyId = signal<string | null>(null);


  readonly active = computed(() =>
    this.all().filter((b) => b.isActive).sort((a, b) => Number(b.isMain) - Number(a.isMain) || a.name.localeCompare(b.name)),
  );
  readonly archived = computed(() => this.all().filter((b) => !b.isActive).sort((a, b) => a.name.localeCompare(b.name)));
  readonly visible = computed(() => (this.tab() === 'active' ? this.active() : this.archived()));

  constructor() {
    this.load();
  }

  load(): void {
    this.loading.set(true);
    this.error.set(null);
    this.api.listAll().subscribe({
      next: (list) => {
        this.all.set(list);
        this.loading.set(false);
      },
      error: () => {
        this.error.set('No pudimos cargar las sucursales. Intenta de nuevo.');
        this.loading.set(false);
      },
    });
  }

  location(b: Branch): string {
    return [b.address, b.commune, b.city].filter(Boolean).join(', ') || 'Sin dirección';
  }

  async toggleArchive(b: Branch): Promise<void> {
    if (b.isMain) return;
    const archiving = b.isActive;
    if (archiving && !(await this.confirm.ask({
      title: 'Archivar sucursal',
      message: `"${b.name}" dejará de aparecer en el selector y en la agenda. Puedes restaurarla cuando quieras.`,
      confirmText: 'Archivar',
      danger: true,
    }))) return;

    this.busyId.set(b.id);
    const req = archiving ? this.api.archive(b.id) : this.api.unarchive(b.id);
    req.subscribe({
      next: (updated) => {
        this.all.update((list) => list.map((x) => (x.id === updated.id ? updated : x)));
        this.busyId.set(null);
        this.auth.refresh().subscribe();
        this.toast.success(archiving ? `"${b.name}" archivada` : `"${b.name}" restaurada`);
      },
      error: () => {
        this.busyId.set(null);
        this.toast.error(archiving ? 'No pudimos archivar la sucursal.' : 'No pudimos restaurar la sucursal.');
      },
    });
  }
}