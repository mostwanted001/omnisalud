import { groupBy, VR_VALUE_CLP, type PriceRow } from './csv';
import type { ImportPlan } from './importer';

const priceText = (p: PriceRow) =>
  `${p.dentalinkId}: ${p.mode === 'vr' ? `${p.value} UCO ($${Math.round(p.value * VR_VALUE_CLP)})` : `$${p.value}`}` +
  `${p.enabled ? '' : ' (deshabilitado)'}`;

function section(title: string, lines: string[]): string[] {
  return lines.length === 0 ? [] : ['', `${title} (${lines.length})`, ...lines.map((l) => `  - ${l}`)];
}

/** Reporte en texto de lo que se haría (o de lo que quedó, si se arma tras importar) */
export function formatReport({ input, resolved, errors, differences, lists, services }: ImportPlan): string {
  const names = new Map(input.catalog.map((s) => [s.code, s.name]));
  const toCreate = services.filter((s) => s.id === null);
  const byCategory = groupBy(input.catalog, (s) => s.category);
  const labelOf = (p: PriceRow) => `${p.list} ${p.code} ${names.get(p.code)}`;

  return [
    `Prestaciones: ${input.catalog.length} en el CSV; ${toCreate.length} por crear ` +
      `(${toCreate.filter((s) => !s.row.isActive).length} archivadas), ${services.length - toCreate.length} ya existen`,
    ...section('Categorías usadas', [...byCategory].map(([name, rows]) => `${name}: ${rows.length}`)),
    '',
    'Aranceles',
    ...lists.flatMap((l) => {
      const rows = input.prices.filter((p) => p.list === l.name);
      const selected = resolved.selected.filter((p) => p.list === l.name);
      const vr = selected.filter((p) => p.mode === 'vr').length;
      const change = l.currentVr !== null && l.currentVr !== VR_VALUE_CLP ? ` (hoy ${l.currentVr})` : '';
      return [
        `  ${l.name}: ${l.action}${l.needsVr ? `, V.R. ${VR_VALUE_CLP}${change}` : ''}`,
        `    ${rows.length} filas en el CSV: ${rows.filter((p) => !p.enabled).length} deshabilitadas, ` +
          `${rows.filter((p) => p.value === 0).length} en $0`,
        `    ${selected.length} precios (${selected.length - vr} fijos, ${vr} por V.R.): ` +
          `${l.newPrices} por crear, ${l.existingPrices} ya existen; ` +
          `${resolved.conflicts.filter((g) => g[0].list === l.name).length} por decidir`,
      ];
    }),
    ...section('Precios en $0', input.prices.filter((p) => p.value === 0).map(labelOf)),
    ...section('Precios sospechosos', input.warnings),
    ...section('Filas descartadas', resolved.discarded.map(({ row, reason }) => `${labelOf(row)} [${priceText(row)}] ${reason}`)),
    ...section('POR DECIDIR: usa --elegir=<id>,<id>', resolved.conflicts.map((g) => `${labelOf(g[0])} → ${g.map(priceText).join(' | ')}`)),
    ...section('Ya existe y difiere del CSV; no se toca', differences),
    ...section('ERRORES', errors),
  ].join('\n');
}
