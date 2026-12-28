// Таблетки: концентрация в «мг/таб», доза — мг на приём и число таблеток (¼, ½, ¾, 1, 1½, 2…). Ничего не подставляется само.
export const TABLET_UNIT = 'мг/таб';
export const FIXED_ML_UNIT = 'мл';
/** Единицы концентрации в назначении и справочнике препаратов. */
export const CONC_UNITS = ['мг/мл', '%', 'мкг/мл', 'Ед/мл', 'мэкв/мл', TABLET_UNIT, FIXED_ML_UNIT] as const;
export const isTabletUnit = (u: string | undefined | null): boolean => (u ?? '').trim().toLowerCase() === TABLET_UNIT;
export const isFixedMlUnit = (u: string | undefined | null): boolean => (u ?? '').trim().toLowerCase() === FIXED_ML_UNIT;
export const TAB_FRACTIONS = ['¼', '½', '¾', '1', '1½', '2', '2½', '3'] as const;

const FR: Record<string, number> = { '¼': 0.25, '½': 0.5, '¾': 0.75 };
/** «½», «1½», «1 1/2», «1/2», «0,5», «2» → число таблеток; пусто или не больше нуля → null. */
export function parseTabQty(text: string): number | null {
  const t = (text ?? '').trim().replace(',', '.').replace(/\s*таб\.?$/i, '').trim();
  if (!t) return null;
  let v: number | null = null;
  let m: RegExpMatchArray | null;
  if ((m = t.match(/^(\d+)?\s*([¼½¾])$/))) v = Number(m[1] ?? 0) + FR[m[2]];
  else if ((m = t.match(/^(\d+)\s+(\d+)\/(\d+)$/))) v = Number(m[3]) ? Number(m[1]) + Number(m[2]) / Number(m[3]) : null;
  else if ((m = t.match(/^(\d+)\/(\d+)$/))) v = Number(m[2]) ? Number(m[1]) / Number(m[2]) : null;
  else if (/^\d+(\.\d+)?$/.test(t)) v = Number(t);
  return v != null && isFinite(v) && v > 0 ? v : null;
}
/** Число таблеток словами-долями: 0.5 → «½», 1.5 → «1½», 3 → «3», 0.3 → «0,3». */
export function formatTabQty(n: number): string {
  const whole = Math.floor(n + 1e-9), frac = Math.round((n - whole) * 100) / 100;
  const sym = frac === 0.25 ? '¼' : frac === 0.5 ? '½' : frac === 0.75 ? '¾' : '';
  if (frac === 0) return String(whole);
  if (sym) return whole ? `${whole}${sym}` : sym;
  return String(Math.round(n * 100) / 100).replace('.', ',');
}
/** Мг на приём: введённое значение, иначе число таблеток × мг/таб (простое умножение). */
export function tabMg(rx: { doseMg?: string; tabQty?: string; concentration: string; concUnit: string }): string {
  const own = (rx.doseMg ?? '').trim();
  if (own) return own;
  const q = parseTabQty(rx.tabQty ?? ''), c = Number((rx.concentration ?? '').replace(',', '.'));
  if (!isTabletUnit(rx.concUnit) || q == null || !isFinite(c) || c <= 0) return '';
  return String(Math.round(q * c * 100) / 100).replace('.', ',');
}
/** Если мг и таблетки введены оба и не сходятся с мг/таб — предупреждение (только подсказка). */
export function tabMismatch(rx: { doseMg?: string; tabQty?: string; concentration: string; concUnit: string }): boolean {
  const q = parseTabQty(rx.tabQty ?? ''), c = Number((rx.concentration ?? '').replace(',', '.')), mg = Number((rx.doseMg ?? '').replace(',', '.'));
  if (!isTabletUnit(rx.concUnit) || q == null || !(c > 0) || !(mg > 0)) return false;
  return Math.abs(q * c - mg) > 0.01 * Math.max(q * c, mg);
}
