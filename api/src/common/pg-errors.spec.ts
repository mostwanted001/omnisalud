import { findPgError, isExclusionViolation, isUniqueViolation } from './pg-errors';

describe('pg-errors', () => {
  it('encuentra code y constraint en la cadena de cause (DrizzleQueryError → pg)', () => {
    const err = Object.assign(new Error('Failed query: INSERT ... params: datos'), {
      cause: { code: '23505', constraint: 'patients_documento_unico' },
    });
    expect(findPgError(err)).toEqual({ code: '23505', constraint: 'patients_documento_unico' });
    expect(isUniqueViolation(err, 'patients_documento_unico')).toBe(true);
  });

  it('otra constraint u otro código no cuentan como esa violación', () => {
    const other = { cause: { code: '23505', constraint: 'patients_numero_interno_unico' } };
    const check = { cause: { code: '23514', constraint: 'patients_documento_unico' } };
    expect(isUniqueViolation(other, 'patients_documento_unico')).toBe(false);
    expect(isUniqueViolation(check, 'patients_documento_unico')).toBe(false);
  });

  it('isExclusionViolation: solo 23P01 sobre esa constraint', () => {
    const of = (code: string, constraint: string) => ({ cause: { code, constraint } });
    expect(isExclusionViolation(of('23P01', 'sin_cruce'), 'sin_cruce')).toBe(true);
    expect(isExclusionViolation(of('23P01', 'otra'), 'sin_cruce')).toBe(false);
    expect(isExclusionViolation(of('23505', 'sin_cruce'), 'sin_cruce')).toBe(false);
  });

  it('sin código de Postgres → undefined', () => {
    expect(findPgError(new Error('x'))).toBeUndefined();
    expect(findPgError(null)).toBeUndefined();
    expect(findPgError({ code: 'ECONNREFUSED' })).toBeUndefined();
  });
});
