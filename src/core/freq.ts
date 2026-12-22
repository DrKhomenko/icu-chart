// Кратность назначения: врач выбирает кнопку и первый час, остальные часы расставляются сами (их можно поправить касанием).
// Названия и число введений в сутки — определение сокращений (SID=1, BID=2, TID=3, QID=4). Фиксированные часы клиники (например, BID «утром и вечером»)
// по умолчанию пусты и задаются справочником; тогда предлагаются они, а не равные интервалы.
import { HOURS } from './day';

export type FreqKind = 'timed' | 'once' | 'prn' | 'cri';
export interface Freq { label: string; kind: FreqKind; perDay: number | null; intervalH: number | null; fixedHours: number[] }
const f = (label: string, perDay: number | null, intervalH: number | null = null): Freq => ({ label, kind: 'timed', perDay, intervalH, fixedHours: [] });
export const DEFAULT_FREQS: readonly Freq[] = [
  f('SID', 1), f('BID', 2), f('TID', 3), f('QID', 4),
  f('q1h', null, 1), f('q2h', null, 2), f('q4h', null, 4), f('q6h', null, 6), f('q8h', null, 8), f('q12h', null, 12), f('q24h', null, 24), f('q48h', null, 48),
  { label: 'Разово', kind: 'once', perDay: 1, intervalH: null, fixedHours: [] },
  { label: 'PRN', kind: 'prn', perDay: null, intervalH: null, fixedHours: [] },
  { label: 'CRI', kind: 'cri', perDay: null, intervalH: null, fixedHours: [] },
];
export const FREQ_KIND_LABEL: Record<FreqKind, string> = { timed: 'по часам', once: 'разово', prn: 'по требованию', cri: 'постоянная инфузия' };

/** Максимум введений в сутки, который допускает кратность (null — без ограничения, ручной выбор). */
export function freqMaxSlots(fr: Freq): number | null {
  if (fr.kind === 'prn' || fr.kind === 'cri') return 0;
  if (fr.kind === 'once') return 1;
  if (fr.perDay != null && fr.perDay > 0) return Math.floor(fr.perDay);
  if (fr.intervalH != null && fr.intervalH > 0) return Math.max(1, Math.floor(24 / fr.intervalH));
  if (fr.fixedHours.length > 0) return fr.fixedHours.length;
  return null;
}

/** Часы суток (0–23) введений для кратности от первого часа. */
export function freqHours(fr: Freq, firstHour: number | null): number[] {
  if (fr.kind === 'prn' || fr.kind === 'cri') return [];
  if (fr.fixedHours.length) return [...new Set(fr.fixedHours.map(h => ((h % 24) + 24) % 24))];
  if (firstHour == null) return [];
  if (fr.kind === 'once') return [firstHour];
  const step = fr.intervalH ?? (fr.perDay ? 24 / fr.perDay : 0);
  if (!step || step <= 0) return [];
  const count = fr.perDay ?? Math.max(1, Math.floor(24 / step));
  const out: number[] = [];
  for (let k = 0; k < count; k++) out.push(Math.round(firstHour + k * step) % 24);
  return [...new Set(out)];
}
/** Номера клеток сетки (0 = 12:00) по возрастанию. */
export function freqSlots(fr: Freq, firstHour: number | null): number[] {
  return freqHours(fr, firstHour).map(h => HOURS.indexOf(h)).filter(i => i >= 0).sort((a, b) => a - b);
}
export function freqByLabel(list: readonly Freq[], label: string): Freq | undefined { return list.find(x => x.label.toLowerCase() === label.trim().toLowerCase()); }

/** Одна сетка часов: соблюдает потолок кратности (SID заменяет час, BID/TID/QID не накапливают лишние кружки). */
export function tapHour(slots: number[], fr: Freq, hour: number): { slots: number[]; firstHour: number | null } {
  const i = HOURS.indexOf(hour);
  if (i < 0) return { slots: [...slots], firstHour: hour };
  const max = freqMaxSlots(fr);
  if (max === 0) return { slots: [], firstHour: null };
  if (slots.length === 0) return { slots: freqSlots(fr, hour), firstHour: hour };
  if (slots.includes(i)) {
    const next = slots.filter(x => x !== i);
    return { slots: next, firstHour: next.length ? HOURS[next[0]] : null };
  }
  if (max === 1) return { slots: [i], firstHour: hour };
  if (max != null && slots.length >= max) {
    const reset = freqSlots(fr, hour);
    return { slots: reset, firstHour: hour };
  }
  const next = [...slots, i].sort((a, b) => a - b);
  return { slots: next, firstHour: HOURS[next[0]] };
}
