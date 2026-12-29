/**
 * Importador de aranceles (OMNI-55) contra omnisalud_test, con CSV inventados: lectura,
 * precios repetidos, simulación sin escrituras, importación, re-ejecución y aislamiento.
 * Correr con: npm run test:e2e:isolated
 */
import { INestApplicationContext } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { parseCsv, readInput, resolvePrices } from '../../scripts/import-aranceles/csv';
import { PricingImporter } from '../../scripts/import-aranceles/importer';
import { formatReport } from '../../scripts/import-aranceles/report';
import { AppModule } from '../../src/app.module';
import { PriceListsService } from '../../src/pricing/price-lists.service';
import { ServicesService } from '../../src/pricing/services.service';
import { CLINIC_A, CLINIC_B, USERS, readPricingRows, resetPricing, seedPricingSample } from './fixtures';

const CATALOG = `codigo,prestacion,categoria,tipo,estado
Q1,QA Uno,Cirugía,clinica,activa
Q2,"QA Dos, ""especial""",Cirugía,clinica,activa
Q3,QA Tres,Operatoria,clinica,archivada
Q4,QA Corona,Laboratorio,laboratorio,activa
`;
const HEADER = 'arancel,codigo,uco,precio,modo,estado,id_dentalink';
const PRICES = `${HEADER}
Arancel Dra. Rodríguez,Q1,2.07,30015,vr,activa,1
Arancel Dra. Rodríguez,Q2,0,50000,fijo,activa,2
Arancel Dra. Rodríguez,Q2,0,60000,fijo,archivada,3
Arancel Dra. Rodríguez,Q3,0,7000,fijo,archivada,4
Arancel Dra. Rodríguez,Q4,0,0,fijo,activa,5
Arancel Dra. Henríquez,Q1,1,14500,vr,activa,6
Estética - valores normales,Q1,0,20000,fijo,activa,7
Estética - promoción,Q1,0,15000,fijo,activa,8
Estética - promoción,Q1,0,12000,fijo,activa,9
`;
const CHOSEN = new Set(['9']);
const A = { userId: USERS.aAdmin.id, clinicId: CLINIC_A.id, role: 'admin' } as const;

describe('Importar aranceles - lectura de los CSV', () => {
  it('parseCsv: comillas, comas y saltos dentro de una celda, BOM y CRLF', () => {
    const bom = String.fromCodePoint(0xfeff);
    expect(parseCsv(`${bom}a,b\r\n"x, ""y""","1\r\n2"\r\n\r\n,z`)).toEqual([['a', 'b'], ['x, "y"', '1\n2'], ['', 'z']]);
    expect(() => parseCsv('a,"b')).toThrow('comillas');
  });

  it('los CSV de ejemplo no tienen errores', () => {
    const input = readInput(CATALOG, PRICES);
    expect(input.errors).toEqual([]);
    expect(input.catalog[1]).toEqual({
      code: 'Q2', name: 'QA Dos, "especial"', category: 'Cirugía', kind: 'clinical', isActive: true,
    });
    expect(input.prices).toHaveLength(9);
  });

  it.each([
    ['columnas', `${CATALOG}`, 'a,b\n1,2', 'columnas'],
    ['código repetido', `${CATALOG}Q1,Otro,Cirugía,clinica,activa`, PRICES, 'código repetido Q1'],
    ['nombre repetido', `${CATALOG}Q9,qa uno,Cirugía,clinica,activa`, PRICES, 'prestación repetida'],
    ['tipo', `${CATALOG}Q9,Otro,Cirugía,constructor,activa`, PRICES, 'tipo desconocido'],
    ['fórmula', `${CATALOG}Q9,=1+1,Cirugía,clinica,activa`, PRICES, 'empieza con'],
    ['código sin catálogo', CATALOG, `${PRICES}Arancel Dra. Henríquez,ZZ,0,1000,fijo,activa,99`, 'ZZ no está en el catálogo'],
    ['arancel', CATALOG, `${PRICES}Otro arancel,Q1,0,1000,fijo,activa,99`, 'arancel desconocido'],
    ['precio', CATALOG, `${PRICES}Arancel Dra. Henríquez,Q2,0,1.5,fijo,activa,99`, 'precio inválido'],
    ['uco con 3 decimales', CATALOG, `${PRICES}Arancel Dra. Henríquez,Q2,1.555,1000,vr,activa,99`, 'uco o precio inválido'],
    ['laboratorio por V.R.', CATALOG, `${PRICES}Arancel Dra. Henríquez,Q4,1,14500,vr,activa,99`, 'laboratorio'],
  ])('error: %s', (_n, catalog, prices, message) => {
    expect(readInput(catalog, prices).errors.join('\n')).toContain(message);
  });

  it('avisa un precio fijo menor a $1.000 y un V.R. que no da el precio del CSV', () => {
    const { errors, warnings } = readInput(CATALOG, `${HEADER}
Arancel Dra. Henríquez,Q1,0,169,fijo,activa,1
Arancel Dra. Henríquez,Q2,1,14000,vr,activa,2`);
    expect(errors).toEqual([]);
    expect(warnings).toHaveLength(2);
  });
});

describe('Importar aranceles - precios repetidos', () => {
  const resolve = (rows: string, chosen: string[] = []) =>
    resolvePrices(readInput(CATALOG, `${HEADER}\n${rows}`), new Set(chosen));
  const L = 'Arancel Dra. Henríquez';
  const idsOf = (rows: { dentalinkId: string }[]) => rows.map((r) => r.dentalinkId);

  it('gana el habilitado; dos iguales quedan en uno', () => {
    const r = resolve(`${L},Q1,0,9000,fijo,archivada,1\n${L},Q1,0,8000,fijo,activa,2\n${L},Q2,1,14500,vr,activa,3\n${L},Q2,1,14500,vr,activa,4`);
    expect(idsOf(r.selected)).toEqual(['2', '3']);
    expect(idsOf(r.discarded.map((d) => d.row))).toEqual(['1', '4']);
    expect(r.conflicts).toEqual([]);
  });

  it('dos distintos: conflicto hasta elegir uno', () => {
    const rows = `${L},Q1,0,9000,fijo,activa,1\n${L},Q1,0,8000,fijo,activa,2`;
    expect(resolve(rows)).toMatchObject({ selected: [], conflicts: [[{ dentalinkId: '1' }, { dentalinkId: '2' }]] });
    const chosen = resolve(rows, ['2']);
    expect(idsOf(chosen.selected)).toEqual(['2']);
    expect(chosen.conflicts).toEqual([]);
    expect(resolve(rows, ['1', '2']).errors).toHaveLength(1);
    expect(resolve(rows, ['1', '77']).errors).toEqual(['--elegir: 77 no es un precio repetido']);
  });

  it('deshabilitado: se carga si la prestación está archivada; si está activa, se descarta', () => {
    const r = resolve(`${L},Q3,0,9000,fijo,archivada,1\n${L},Q1,0,8000,fijo,archivada,2`);
    expect(idsOf(r.selected)).toEqual(['1']);
    expect(r.discarded).toMatchObject([{ row: { dentalinkId: '2' } }]);
  });
});

describe('Importar aranceles - contra la base', () => {
  let app: INestApplicationContext;
  let importer: PricingImporter;
  const input = readInput(CATALOG, PRICES);

  beforeAll(async () => {
    app = await Test.createTestingModule({ imports: [AppModule] }).compile();
    importer = new PricingImporter(app, A);
  });
  beforeEach(resetPricing);
  afterAll(async () => {
    await app?.close();
    // Lo que rls-check.cjs espera encontrar, igual que al final de pricing.e2e-spec.ts
    await resetPricing();
    await seedPricingSample();
  });

  /** Precios guardados en A como "arancel código modo valor" */
  async function savedPrices() {
    const rows = await readPricingRows(CLINIC_A.id);
    const nameOf = new Map(rows.price_lists.map((l) => [l.id, l.name]));
    const codeOf = new Map(rows.services.map((s) => [s.id, s.code]));
    return rows.price_list_items.map((i) =>
      `${String(nameOf.get(i.price_list_id))} ${String(codeOf.get(i.service_id))} ${String(i.pricing_mode)} ${Number(i.price_clp ?? i.vr_units)}`,
    ).sort();
  }

  it('simular no escribe nada, y con precios por decidir no deja importar', async () => {
    const before = await readPricingRows(CLINIC_A.id);
    const plan = await importer.plan(input);
    expect(plan.errors).toEqual([]);
    expect(plan.resolved.conflicts).toHaveLength(1);
    expect(plan.lists.map((l) => l.action)).toEqual(['renombrar', 'crear', 'crear', 'crear']);
    expect(formatReport(plan)).toContain('POR DECIDIR');
    await expect(importer.apply(plan)).rejects.toThrow('no se importó nada');
    expect(await readPricingRows(CLINIC_A.id)).toEqual(before);
  });

  it('importa: renombra el por defecto, crea el resto, y no toca B', async () => {
    const [before, otherClinic] = [await readPricingRows(CLINIC_A.id), await readPricingRows(CLINIC_B.id)];
    await importer.apply(await importer.plan(input, CHOSEN));

    const after = await readPricingRows(CLINIC_A.id);
    expect(after.service_categories).toEqual(before.service_categories);
    expect(after.price_lists).toHaveLength(4);
    expect(after.price_lists.find((l) => l.id === before.price_lists[0].id)).toMatchObject({
      name: 'Arancel Dra. Rodríguez', is_default: true, vr_value_clp: 14_500,
    });
    expect(after.price_lists.filter((l) => l.is_default)).toHaveLength(1);
    expect(after.price_lists.every((l) => l.professional_id === null && l.valid_from === null && l.valid_to === null)).toBe(true);
    // V.R. solo en los aranceles con precios por V.R.
    expect(after.price_lists.filter((l) => l.vr_value_clp === null).map((l) => String(l.name)).sort())
      .toEqual(['Estética - promoción', 'Estética - valores normales']);

    expect(after.services.map((s) => `${String(s.code)} ${String(s.kind)} ${String(s.is_active)}`).sort())
      .toEqual(['Q1 clinical true', 'Q2 clinical true', 'Q3 clinical false', 'Q4 laboratory true']);
    expect(await savedPrices()).toEqual([
      'Arancel Dra. Henríquez Q1 vr 1',
      'Arancel Dra. Rodríguez Q1 vr 2.07',
      'Arancel Dra. Rodríguez Q2 fixed 50000',
      'Arancel Dra. Rodríguez Q3 fixed 7000',
      'Arancel Dra. Rodríguez Q4 fixed 0',
      'Estética - promoción Q1 fixed 12000',
      'Estética - valores normales Q1 fixed 20000',
    ]);
    expect(await readPricingRows(CLINIC_B.id)).toEqual(otherClinic);
  });

  it('volver a importar no cambia nada', async () => {
    await importer.apply(await importer.plan(input, CHOSEN));
    const before = await readPricingRows(CLINIC_A.id);
    const again = await importer.plan(input, CHOSEN);
    expect(again.differences).toEqual([]);
    expect(again.lists.every((l) => l.action === 'ya existe' && l.newPrices === 0)).toBe(true);
    await importer.apply(again);
    expect(await readPricingRows(CLINIC_A.id)).toEqual(before);
  });

  it('una importación cortada a la mitad se completa al repetirla', async () => {
    const services = app.get(ServicesService, { strict: false });
    const create = services.create.bind(services);
    let calls = 0;
    const spy = jest.spyOn(services, 'create').mockImplementation((ctx, dto) => {
      if (++calls === 3) throw new Error('corte');
      return create(ctx, dto);
    });
    await expect(importer.apply(await importer.plan(input, CHOSEN))).rejects.toThrow('corte');
    spy.mockRestore();
    expect((await readPricingRows(CLINIC_A.id)).services).toHaveLength(2);

    await importer.apply(await importer.plan(input, CHOSEN));
    expect((await readPricingRows(CLINIC_A.id)).services).toHaveLength(4);
    expect(await savedPrices()).toHaveLength(7);
  });

  it('lo editado a mano se informa y se conserva', async () => {
    await importer.apply(await importer.plan(input, CHOSEN));
    const services = app.get(ServicesService, { strict: false });
    const { items } = await services.list(A, { page: 1, limit: 50, archived: false, q: 'Q1' });
    await services.update(A, items[0].id, { name: 'QA Uno corregido' });
    const plan = await importer.plan(input, CHOSEN);
    expect(plan.errors).toEqual([]);
    expect(plan.differences).toEqual(['Prestación Q1: cambió nombre']);
    await importer.apply(plan);
    expect((await readPricingRows(CLINIC_A.id)).services.map((s) => s.name)).toContain('QA Uno corregido');
  });

  it('se detiene si una categoría no calza, un nombre está ocupado o el por defecto es otro', async () => {
    const unknown = await importer.plan(readInput(CATALOG.replace('Operatoria', 'operatoria'), PRICES), CHOSEN);
    expect(unknown.errors).toEqual(['La categoría "operatoria" no existe o está archivada en la clínica']);

    const { service_categories, price_lists } = await readPricingRows(CLINIC_A.id);
    await app.get(ServicesService, { strict: false })
      .create(A, { categoryId: String(service_categories[0].id), name: 'qa uno', kind: 'clinical' });
    await app.get(PriceListsService, { strict: false }).update(A, String(price_lists[0].id), { name: 'Otro' });
    const before = await readPricingRows(CLINIC_A.id);
    const plan = await importer.plan(input, CHOSEN);
    expect(plan.errors).toHaveLength(2);
    await expect(importer.apply(plan)).rejects.toThrow('no se importó nada');
    expect(await readPricingRows(CLINIC_A.id)).toEqual(before);
  });
});
