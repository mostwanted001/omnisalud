/** '12345678-9' → '12.345.678-9' */
export function formatRut(rut: string): string {
  const [body, dv] = rut.split('-');
  if (!body || !dv) return rut;
  return `${body.replace(/\B(?=(\d{3})+(?!\d))/g, '.')}-${dv}`;
}

export function formatDocument(type: string, value: string): string {
  return type === 'rut' ? formatRut(value) : value;
}

/** Edad a partir de 'YYYY-MM-DD' (sin problemas de zona horaria) */
export function ageFrom(birthDate: string | null): number | null {
  if (!birthDate) return null;
  const [y = 0, m = 0, d = 0] = birthDate.split('-').map(Number);
  const now = new Date();
  let age = now.getFullYear() - y;
  const month = now.getMonth() + 1;
  if (month < m || (month === m && now.getDate() < d)) age--;
  return age;
}

export function initials(name: string): string {
  return name.split(' ').filter(Boolean).slice(0, 2).map((p) => p[0]!.toUpperCase()).join('');
}

export function whatsappUrl(phone: string): string {
  return `https://wa.me/${phone.replace(/\D/g, '')}`;
}

/** '1990-05-03' o un timestamp → '3 de mayo de 1990' */
export function formatDate(value: string | null): string | null {
  if (!value) return null;
  const date = /^\d{4}-\d{2}-\d{2}$/.test(value)
    ? (() => { const [y = 0, m = 1, d = 1] = value.split('-').map(Number); return new Date(y, m - 1, d); })()
    : new Date(value);
  return date.toLocaleDateString('es-CL', { day: 'numeric', month: 'long', year: 'numeric' });
}