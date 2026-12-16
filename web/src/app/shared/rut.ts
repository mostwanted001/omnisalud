/** Deja solo dígitos y K: '12.345.678-k' → '12345678K' */
export function cleanRut(value: string): string {
  return value.toUpperCase().replace(/[^0-9K]/g, '');
}

/** Dígito verificador (módulo 11) */
export function rutDv(body: string): string {
  let sum = 0;
  let mul = 2;
  for (let i = body.length - 1; i >= 0; i--) {
    sum += Number(body[i]) * mul;
    mul = mul === 7 ? 2 : mul + 1;
  }
  const r = 11 - (sum % 11);
  return r === 11 ? '0' : r === 10 ? 'K' : String(r);
}

export function isValidRut(value: string): boolean {
  const c = cleanRut(value);
  if (!/^\d{7,8}[0-9K]$/.test(c)) return false;
  return rutDv(c.slice(0, -1)) === c.slice(-1);
}

/** Formato que guarda la API: '12345678-K' */
export function normalizeRut(value: string): string {
  const c = cleanRut(value);
  return `${c.slice(0, -1)}-${c.slice(-1)}`;
}

/** Formato mientras escribe: '12.345.678-K' */
export function formatRutInput(value: string): string {
  const c = cleanRut(value).slice(0, 9);
  if (c.length < 2) return c;
  const body = c.slice(0, -1).replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  return `${body}-${c.slice(-1)}`;
}