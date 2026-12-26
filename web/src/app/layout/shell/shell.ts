import { Component, computed, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { NavigationEnd, Router, RouterLink, RouterLinkActive, RouterOutlet } from '@angular/router';
import { filter } from 'rxjs';
import { ROLE_LABEL } from '../../core/auth/auth.models';
import { AuthService } from '../../core/auth/auth.service';
import { NAV } from '../nav';
import { BranchService } from '../../core/branch/branch.service';
import { ToastHost } from '../../shared/ui/toast-host';
import { ConfirmDialog } from '../../shared/ui/confirm-dialog';

@Component({
  selector: 'app-shell',
  imports: [RouterOutlet, RouterLink, RouterLinkActive, ToastHost, ConfirmDialog],
  templateUrl: './shell.html',
  host: { '(document:keydown.escape)': 'closeAll()' },
})
export class Shell {
  private readonly auth = inject(AuthService);

  readonly session = this.auth.session;
  readonly sidebarOpen = signal(false);   // menú lateral en móvil
  readonly userMenuOpen = signal(false);  // menú del usuario
  readonly branch = inject(BranchService);

  /** Solo las opciones que el rol del usuario puede ver */
  readonly nav = computed(() => {
    const role = this.session()?.role;
    return NAV.filter((i) => i.roles === 'all' || (role !== undefined && i.roles.includes(role)));
  });

  readonly roleLabel = computed(() => {
    const role = this.session()?.role;
    return role ? ROLE_LABEL[role] : '';
  });

  readonly initials = computed(() =>
    (this.session()?.user.fullName ?? '')
      .split(' ').filter(Boolean).slice(0, 2)
      .map((p) => p[0]!.toUpperCase()).join(''),
  );

  constructor() {
    // Al navegar, cierra el menú lateral en móvil
    inject(Router).events
      .pipe(filter((e) => e instanceof NavigationEnd), takeUntilDestroyed())
      .subscribe(() => this.closeAll());
  }

  closeAll(): void {
    this.sidebarOpen.set(false);
    this.userMenuOpen.set(false);
  }

  logout(): void {
    this.closeAll();
    this.auth.logout();
  }
}
