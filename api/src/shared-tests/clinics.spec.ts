// Tests de shared/src/clinics.ts (corren con `npm run test` de api). Datos inventados.
import { CLINIC_SLUG_PATTERN } from '../../../shared/src/clinics';

describe('shared/clinics: CLINIC_SLUG_PATTERN', () => {
  const re = new RegExp(CLINIC_SLUG_PATTERN);

  it.each(['demo', 'abc', 'demo-2', '3-dientes', 'a'.repeat(40)])('válido: %s', (slug) => {
    expect(re.test(slug)).toBe(true);
  });

  it.each(['', 'ab', '-demo', 'demo-', 'Demo', 'clínica', 'con espacio', 'a_b_c', 'a'.repeat(41)])(
    'inválido: %j', (slug) => {
      expect(re.test(slug)).toBe(false);
    },
  );
});
