// Возраст пациента: из даты рождения, а если её нет — из приблизительного возраста на дату ввода. Сам ничего не додумывает.
export interface AgeSource { birthDate?: string; ageYears?: string; ageMonths?: string; ageAsOf?: string }
const RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const parse = (s: string | undefined) => { const m = (s ?? '').match(RE); return m ? { y: +m[1], m: +m[2], d: +m[3] } : null; };
const dim = (y: number, m: number) => new Date(y, m, 0).getDate(); // m: 1–12

/** Полных лет, месяцев, дней между датой рождения и датой onDate; null — даты нет или рождение позже. */
export function ageFromBirth(birth: string | undefined, onDate: string): { y: number; m: number; d: number } | null {
  const b = parse(birth), o = parse(onDate); if (!b || !o) return null;
  let y = o.y - b.y, m = o.m - b.m, d = o.d - b.d;
  if (d < 0) { m--; d += dim(o.m === 1 ? o.y - 1 : o.y, o.m === 1 ? 12 : o.m - 1); }
  if (m < 0) { y--; m += 12; }
  return y < 0 ? null : { y, m, d };
}
function monthsText(total: number): string {
  const y = Math.floor(total / 12), m = total % 12;
  if (y >= 1) return m ? `${y} г. ${m} мес.` : `${y} г.`;
  return `${m} мес.`;
}
/** Возраст на дату суток: «3 г. 2 мес.», «5 мес.», «12 дн.»; приблизительный — с «≈». Пусто, если данных нет. */
export function ageText(p: AgeSource | undefined, onDate: string): string {
  if (!p) return '';
  const a = ageFromBirth(p.birthDate, onDate);
  if (a) {
    if (a.y >= 1) return a.m ? `${a.y} г. ${a.m} мес.` : `${a.y} г.`;
    if (a.m >= 1) return `${a.m} мес.`;
    return `${a.d} дн.`;
  }
  const y = Number((p.ageYears ?? '').replace(',', '.')) || 0, mo = Number((p.ageMonths ?? '').replace(',', '.')) || 0;
  if (!y && !mo) return '';
  let total = Math.floor(y) * 12 + Math.floor(mo);
  const f = parse(p.ageAsOf), o = parse(onDate);
  if (f && o) { const el = (o.y - f.y) * 12 + (o.m - f.m) - (o.d < f.d ? 1 : 0); if (el > 0) total += el; }
  return total > 0 ? `≈ ${monthsText(total)}` : '';
}
export const BIRTH_ERR = 'Дата рождения не может быть позже даты суток';
export function validateBirth(birth: string, onDate: string): string | null {
  if (!birth) return null;
  if (!RE.test(birth)) return 'Дата рождения в формате ГГГГ-ММ-ДД';
  return ageFromBirth(birth, onDate) ? null : BIRTH_ERR;
}
