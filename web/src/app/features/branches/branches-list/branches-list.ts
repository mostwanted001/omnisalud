import { Component, computed, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { BranchesService } from '../branches.service';
import { Branch } from '../branch.models';
import { AuthService } from '../../../core/auth/auth.service';

type Tab = 'active' | 'archived';

@Component({
  selector: 'app-branches-list',
  imports: [RouterLink],
  templateUrl: './branches-list.html',
})
export class BranchesList {
  private readonly api = inject(BranchesService);
  private readonly auth = inject(AuthService);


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

  toggleArchive(b: Branch): void {
    if (b.isMain) return;
    const archiving = b.isActive;
    if (archiving && !confirm(`¿Archivar "${b.name}"? Dejará de aparecer en el selector y en la agenda.`)) return;

    this.busyId.set(b.id);
    const req = archiving ? this.api.archive(b.id) : this.api.unarchive(b.id);
    req.subscribe({
      next: (updated) => {
        this.all.update((list) => list.map((x) => (x.id === updated.id ? updated : x)));
        this.busyId.set(null);
        this.auth.refresh().subscribe();
      },
      error: () => {
        this.error.set(archiving ? 'No pudimos archivar la sucursal.' : 'No pudimos restaurar la sucursal.');
        this.busyId.set(null);
      },
    });
  }
}