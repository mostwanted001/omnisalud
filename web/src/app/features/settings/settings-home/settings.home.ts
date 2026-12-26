import { Component } from '@angular/core';
import { RouterLink } from '@angular/router';

interface Section {
  path: string;
  title: string;
  description: string;
  icon: string[];
}

@Component({
  selector: 'app-settings-home',
  imports: [RouterLink],
  templateUrl: './settings-home.html',
})
export class SettingsHome {
  readonly sections: Section[] = [
    {
      path: 'sucursales',
      title: 'Sucursales',
      description: 'Sedes de la clínica, dirección y teléfono.',
      icon: [
        'M15 10.5a3 3 0 1 1-6 0 3 3 0 0 1 6 0Z',
        'M19.5 10.5c0 7.142-7.5 11.25-7.5 11.25S4.5 17.642 4.5 10.5a7.5 7.5 0 1 1 15 0Z',
      ],
    },
    {
      path: 'prestaciones',
      title: 'Prestaciones',
      description: 'Catálogo de tratamientos y acciones clínicas, por categoría.',
      icon: [
        'M9 12h3.75M9 15h3.75M9 18h3.75m3 .75H18a2.25 2.25 0 0 0 2.25-2.25V6.108c0-1.135-.845-2.098-1.976-2.192a48.424 48.424 0 0 0-1.123-.08M15.75 18H18m-6.75-12.858a48.47 48.47 0 0 0-1.123.08C9.095 5.32 8.25 6.282 8.25 7.418V9M6.75 9h6.75c.621 0 1.125.504 1.125 1.125v9.75c0 .621-.504 1.125-1.125 1.125H6.75a1.125 1.125 0 0 1-1.125-1.125v-9.75C5.625 9.504 6.129 9 6.75 9Z',
      ],
    },
    {
      path: 'aranceles',
      title: 'Aranceles',
      description: 'Precios de la clínica y de cada profesional, promociones y valor referencial.',
      icon: [
        'M12 6v12m-3-2.818.879.659c1.171.879 3.07.879 4.242 0 1.172-.879 1.172-2.303 0-3.182C13.536 12.219 12.768 12 12 12c-.725 0-1.45-.22-2.003-.659-1.106-.879-1.106-2.303 0-3.182s2.9-.879 4.006 0l.415.33M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0Z',
      ],
    },
    {
      path: 'categorias',
      title: 'Categorías',
      description: 'Especialidades con que se agrupan las prestaciones.',
      icon: [
        'M9.568 3H5.25A2.25 2.25 0 0 0 3 5.25v4.318c0 .597.237 1.17.659 1.591l9.581 9.581c.699.699 1.78.872 2.607.33a18.095 18.095 0 0 0 5.223-5.223c.542-.827.369-1.908-.33-2.607L11.16 3.66A2.25 2.25 0 0 0 9.568 3Z',
        'M6 6h.008v.008H6V6Z',
      ],
    },
  ];
}