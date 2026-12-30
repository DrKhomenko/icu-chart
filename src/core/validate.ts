export function parseWeight(s: string): { ok: true; kg: number } | { ok: false; error: string } {
  const t = s.trim().replace(',', '.');
  if (!t) return { ok: false, error: 'Введите вес' };
  const n = Number(t);
  if (!isFinite(n)) return { ok: false, error: 'Вес — число в кг' };
  if (n <= 0) return { ok: false, error: 'Вес должен быть больше 0 кг' };
  return { ok: true, kg: n };
}
export function validateMark(m: { status: 'done' | 'skipped'; reason?: string; authorInitials?: string; dose?: string }): string | null {
  if (!m.authorInitials?.trim()) return 'Выберите инициалы';
  if (m.status === 'skipped' && !m.reason?.trim()) return 'Для «пропущено» нужна причина';
  if (m.status === 'done' && !m.dose?.trim()) return 'Укажите фактическую дозу или объём';
  return null;
}
/** Доза в мл считается только при весе дня > 0. */
export function canCalcDose(weightKg: number | null | undefined): boolean { return weightKg != null && weightKg > 0; }

export const FUTURE_MARK_ERR = 'Нельзя сохранить введение больше чем на 5 минут вперёд. Исправьте время.';
export function futureMark(time: number, now: number): boolean { return time - now > 5 * 60000; }
export function afterCancellation(time: number, cancelledAt?: string | null): boolean {
  return !!cancelledAt && time > Date.parse(cancelledAt);
}
