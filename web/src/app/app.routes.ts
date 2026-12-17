import { Routes } from '@angular/router';
import { authGuard, guestGuard, roleGuard } from './core/auth/auth.guards';

const soon = () => import('./features/comming-soon/comming-soon').then((m) => m.ComingSoon);

export const routes: Routes = [
  {
    path: 'login',
    canActivate: [guestGuard],
    title: 'Iniciar sesión · OmniSalud',
    loadComponent: () => import('./features/auth/login/login').then((m) => m.Login),
  },
  {
    path: '',
    canActivate: [authGuard], // protege todas las rutas hijas
    loadComponent: () => import('./layout/shell/shell').then((m) => m.Shell),
    children: [
      { path: '', title: 'Inicio · OmniSalud',
        loadComponent: () => import('./features/home/home').then((m) => m.Home) },

        { path: 'agenda', title: 'Agenda · OmniSalud', data: { title: 'Agenda' }, loadComponent: soon },

        { path: 'pacientes', title: 'Pacientes · OmniSalud',
        loadComponent: () => import('./features/patients/patients-list/patients-list').then((m) => m.PatientsList) },

        { path: 'pacientes/nuevo', title: 'Nuevo paciente · OmniSalud',
          loadComponent: () => import('./features/patients/patient-new/patient-new').then((m) => m.PatientNew),
          canDeactivate: [(c: { canLeave(): boolean }) => c.canLeave()] },

        { path: 'pacientes/:id', title: 'Ficha · OmniSalud',
            loadComponent: () => import('./features/patients/patient-detail/patient-detail').then((m) => m.PatientDetail) },

        { path: 'pacientes/:id/editar', title: 'Editar paciente · OmniSalud',
              loadComponent: () => import('./features/patients/patient-new/patient-new').then((m) => m.PatientNew),
              canDeactivate: [(c: { canLeave(): boolean }) => c.canLeave()] },

        { path: 'presupuestos', title: 'Presupuestos · OmniSalud', data: { title: 'Presupuestos' },
          canActivate: [roleGuard(['admin', 'dentist', 'reception'])], loadComponent: soon },

        { path: 'equipo', title: 'Equipo · OmniSalud', data: { title: 'Equipo' },
          canActivate: [roleGuard(['admin'])], loadComponent: soon },

        { path: 'configuracion', title: 'Configuración · OmniSalud', data: { title: 'Configuración' },
          canActivate: [roleGuard(['admin'])], loadComponent: soon },
    ],
  },
  { path: '**', redirectTo: '' },
];
