/**
 * Lectura y validación de los dos CSV exportados de Dentalink. Sin base de datos: todo lo
 * que se pueda rechazar mirando solo los archivos se rechaza aquí, con su número de fila.
 */
import { effectivePriceClp, type PricingMode, type ServiceKind } from '../../../shared/src/services';

/** V.R. de los aranceles que tienen precios por V.R., en pesos */
export const VR_VALUE_CLP = 14_500;

/** Nombre con que nace el arancel por defecto de toda clínica (migración 0011) */
export const SEEDED_LIST_NAME = 'Arancel base';
/** El primero es el por defecto de la clínica; el resto se crea como arancel de clínica */
export const LIST_NAMES = [
  'Arancel Dra. Rodríguez', 'Arancel Dra. Henríquez', 'Estética - valores normales', 'Estética - promoción',
] as const;
export const DEFAULT_LIST_NAME = LIST_NAMES[0];

export interface CatalogRow {
  code: string;
  name: string;
  category: string;
  kind: ServiceKind;
  isActive: boolean;
}

export interface PriceRow {
  list: string;
  code: string;
  mode: PricingMode;
  /** Unidades V.R. si mode = vr; pesos si mode = fixed */
  value: number;
  enabled: boolean;
  dentalinkId: string;
}

export interface ImportInput {
  catalog: CatalogRow[];
  prices: PriceRow[];
  /** Problemas que impiden importar */
  errors: string[];
  /** Cosas que conviene revisar, pero no impiden importar */
  warnings: string[];
}

/** CSV con comas y comillas dobles (RFC 4180). Devuelve filas de celdas; ignora líneas vacías. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  const endRow = () => {
    row.push(cell);
    if (row.length > 1 || row[0] !== '') rows.push(row);
    row = [];
    cell = '';
  };
  const src = text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (quoted) {
      if (ch !== '"') cell += ch;
      else if (src[i + 1] === '"') { cell += '"'; i++; } else quoted = false;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') { row.push(cell); cell = ''; } else if (ch === '\n') endRow();
    else cell += ch;
  }
  if (quoted) throw new Error('CSV con comillas sin cerrar');
  endRow();
  return rows;
}

const CATALOG_COLUMNS = ['codigo', 'prestacion', 'categoria', 'tipo', 'estado'];
const PRICE_COLUMNS = ['arancel', 'codigo', 'uco', 'precio', 'modo', 'estado', 'id_dentalink'];
const KINDS = new Map<string, ServiceKind>([['clinica', 'clinical'], ['laboratorio', 'laboratory']]);
const STATES = new Map([['activa', true], ['archivada', false]]);

export function groupBy<T>(rows: readonly T[], keyOf: (row: T) => string): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const row of rows) {
    const group = groups.get(keyOf(row));
    if (group) group.push(row);
    else groups.set(keyOf(row), [row]);
  }
  return groups;
}

/** Filas con encabezado exacto; cada una como objeto, con "archivo fila N" para los mensajes */
function records(text: string, file: string, columns: string[], errors: string[]) {
  const [header = [], ...rows] = parseCsv(text);
  if (header.join() !== columns.join()) {
    errors.push(`${file}: se esperaban las columnas ${columns.join(', ')}`);
    return [];
  }
  return rows.flatMap((cells, i) => {
    const at = `${file} fila ${i + 2}`;
    if (cells.length !== columns.length) {
      errors.push(`${at}: tiene ${cells.length} columnas, se esperaban ${columns.length}`);
      return [];
    }
    // Una celda que una planilla ejecutaría como fórmula no es un dato válido aquí
    if (cells.some((c) => /^[=+\-@]/.test(c.trim()))) {
      errors.push(`${at}: una celda empieza con =, +, - o @`);
      return [];
    }
    return [{ at, v: Object.fromEntries(columns.map((c, j) => [c, cells[j].trim()])) }];
  });
}

export function readInput(catalogCsv: string, pricesCsv: string): ImportInput {
  const errors: string[] = [];
  const warnings: string[] = [];

  const catalog: CatalogRow[] = [];
  const byCode = new Map<string, CatalogRow>();
  const names = new Set<string>();
  for (const { at, v } of records(catalogCsv, 'catálogo', CATALOG_COLUMNS, errors)) {
    const kind = KINDS.get(v.tipo);
    const isActive = STATES.get(v.estado);
    if (!v.codigo || !v.prestacion || !v.categoria) errors.push(`${at}: código, prestación o categoría vacíos`);
    else if (kind === undefined) errors.push(`${at}: tipo desconocido "${v.tipo}"`);
    else if (isActive === undefined) errors.push(`${at}: estado desconocido "${v.estado}"`);
    else if (byCode.has(v.codigo)) errors.push(`${at}: código repetido ${v.codigo}`);
    else if (names.has(v.prestacion.toLowerCase())) errors.push(`${at}: prestación repetida "${v.prestacion}"`);
    else {
      const row = { code: v.codigo, name: v.prestacion, category: v.categoria, kind, isActive };
      catalog.push(row);
      byCode.set(row.code, row);
      names.add(row.name.toLowerCase());
    }
  }

  const prices: PriceRow[] = [];
  const ids = new Set<string>();
  for (const { at, v } of records(pricesCsv, 'precios', PRICE_COLUMNS, errors)) {
    const enabled = STATES.get(v.estado);
    const service = byCode.get(v.codigo);
    if (!(LIST_NAMES as readonly string[]).includes(v.arancel)) errors.push(`${at}: arancel desconocido "${v.arancel}"`);
    else if (!service) errors.push(`${at}: el código ${v.codigo} no está en el catálogo`);
    else if (enabled === undefined) errors.push(`${at}: estado desconocido "${v.estado}"`);
    else if (v.modo !== 'vr' && v.modo !== 'fijo') errors.push(`${at}: modo desconocido "${v.modo}"`);
    else if (!/^\d+(\.\d{1,2})?$/.test(v.uco) || !/^\d+$/.test(v.precio)) errors.push(`${at}: uco o precio inválido`);
    else if (v.modo === 'vr' && service.kind === 'laboratory') errors.push(`${at}: laboratorio no puede ir por V.R.`);
    else if (!/^\d+$/.test(v.id_dentalink) || ids.has(v.id_dentalink)) errors.push(`${at}: id_dentalink inválido o repetido`);
    else {
      ids.add(v.id_dentalink);
      const mode = v.modo === 'vr' ? 'vr' : 'fixed';
      const priceClp = Number(v.precio);
      const vrUnits = Number(v.uco);
      if (mode === 'vr' && effectivePriceClp({ pricingMode: 'vr', priceClp: null, vrUnits }, VR_VALUE_CLP) !== priceClp) {
        warnings.push(`${v.arancel} ${v.codigo}: ${v.uco} UCO × ${VR_VALUE_CLP} no da los $${v.precio} del CSV`);
      }
      if (mode === 'fixed' && priceClp > 0 && priceClp < 1000) {
        warnings.push(`${v.arancel} ${v.codigo} ${service.name}: precio fijo de $${v.precio}, ¿faltan los miles?`);
      }
      prices.push({
        list: v.arancel, code: v.codigo, mode, value: mode === 'vr' ? vrUnits : priceClp,
        enabled, dentalinkId: v.id_dentalink,
      });
    }
  }
  return { catalog, prices, errors, warnings };
}

export interface ResolvedPrices {
  /** Como máximo una fila por arancel y código */
  selected: PriceRow[];
  discarded: { row: PriceRow; reason: string }[];
  /** Grupos con precios distintos entre los que nadie ha elegido */
  conflicts: PriceRow[][];
  errors: string[];
}

/**
 * La base admite un precio por prestación y arancel; Dentalink, varios. En cada repetido:
 * lo elegido a mano (chosen: ids de Dentalink); si no, lo habilitado sobre lo
 * deshabilitado; y si aún quedan precios distintos, es un conflicto: no se adivina.
 */
export function resolvePrices(input: ImportInput, chosen: ReadonlySet<string>): ResolvedPrices {
  const out: ResolvedPrices = { selected: [], discarded: [], conflicts: [], errors: [] };
  const activeCodes = new Set(input.catalog.filter((s) => s.isActive).map((s) => s.code));
  const groups = groupBy(input.prices, (p) => `${p.list}|${p.code}`);
  const usable = new Set<string>();

  for (const rows of groups.values()) {
    if (rows.length > 1) for (const r of rows) usable.add(r.dentalinkId);
    const enabled = rows.filter((r) => r.enabled);
    const picked = rows.filter((r) => chosen.has(r.dentalinkId));
    if (rows.length > 1 && picked.length > 1) {
      out.errors.push(`Elegiste más de un precio para ${rows[0].list} ${rows[0].code}`);
      continue;
    }
    // Un precio no tiene estado propio en OmniSalud: deshabilitado solo se representa
    // archivando la prestación, y esta sigue activa
    if (enabled.length === 0 && activeCodes.has(rows[0].code)) {
      for (const row of rows) out.discarded.push({ row, reason: 'deshabilitado, con la prestación activa' });
      continue;
    }
    const pool = rows.length > 1 && picked.length === 1 ? picked : enabled.length > 0 ? enabled : rows;
    const [winner] = pool;
    if (pool.some((r) => r.mode !== winner.mode || r.value !== winner.value)) {
      out.conflicts.push(rows);
      continue;
    }
    out.selected.push(winner);
    for (const row of rows) {
      if (row !== winner) out.discarded.push({ row, reason: `repetido: queda el ${winner.dentalinkId}` });
    }
  }
  for (const id of chosen) {
    if (!usable.has(id)) out.errors.push(`--elegir: ${id} no es un precio repetido`);
  }
  return out;
}
