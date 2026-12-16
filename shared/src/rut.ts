/**
 * RUT chileno: dígito verificador (módulo 11), validación y normalización.
 * TypeScript puro, sin dependencias: lo usan la API, la web y la app.
 *
 * Forma normalizada (la que se guarda en la base): cuerpo sin puntos ni ceros
 * a la izquierda, guion y dígito verificador con K mayúscula. Ej.: "12345678-5".
 */

/** Largo máximo de entrada que se intenta interpretar como RUT (evita trabajo inútil) */
export const RUT_MAX_INPUT_LENGTH = 20;

/** Patrón de la forma normalizada. Es el mismo del CHECK `patients_rut_formato` en la base. */
export const RUT_NORMALIZED_PATTERN = '^[1-9][0-9]{0,7}-[0-9K]$';
const RUT_NORMALIZED_RE = new RegExp(RUT_NORMALIZED_PATTERN);

/** Entradas aceptadas: con o sin puntos, con o sin guion, k minúscula o mayúscula */
const RUT_INPUT_RE = /^[0-9.]+-?[0-9K]$/;

/** Dígito verificador ("0"–"9" o "K") de un cuerpo de RUT formado solo por dígitos */
export function computeRutCheckDigit(body: string): string {
  if (!/^[0-9]+$/.test(body)) throw new Error('El cuerpo del RUT debe tener solo dígitos');
  let sum = 0;
  let factor = 2;
  for (let i = body.length - 1; i >= 0; i--) {
    sum += Number(body[i]) * factor;
    factor = factor === 7 ? 2 : factor + 1;
  }
  const rest = 11 - (sum % 11);
  if (rest === 11) return '0';
  if (rest === 10) return 'K';
  return String(rest);
}

/**
 * Normaliza un RUT a "12345678-5". Devuelve null si el formato es inválido,
 * el cuerpo está fuera de rango (1 a 99.999.999) o el dígito verificador no calza.
 */
export function normalizeRut(input: string): string | null {
  if (typeof input !== 'string' || input.length > RUT_MAX_INPUT_LENGTH) return null;
  const compact = input.trim().toUpperCase();
  if (!RUT_INPUT_RE.test(compact)) return null;

  const clean = compact.replace(/[.-]/g, '');
  const body = clean.slice(0, -1).replace(/^0+/, '');
  const dv = clean.slice(-1);
  if (!/^[1-9][0-9]{0,7}$/.test(body)) return null;
  if (computeRutCheckDigit(body) !== dv) return null;
  return `${body}-${dv}`;
}

export function isValidRut(input: string): boolean {
  return normalizeRut(input) !== null;
}

/** true si el valor ya está en forma normalizada y su dígito verificador es correcto */
export function isNormalizedRut(value: string): boolean {
  return typeof value === 'string' && RUT_NORMALIZED_RE.test(value) && normalizeRut(value) === value;
}

/** Formato para mostrar: "12.345.678-5". null si el RUT es inválido. */
export function formatRut(input: string): string | null {
  const normalized = normalizeRut(input);
  if (!normalized) return null;
  const [body, dv] = normalized.split('-');
  return `${body.replace(/\B(?=(\d{3})+(?!\d))/g, '.')}-${dv}`;
}
