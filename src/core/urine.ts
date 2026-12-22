// Мочеиспускание и диурез: хранение («−», «+» или «N мл» / «N мл / H ч»), разбор и расчёт мл/кг/ч.
// Клинические пороги не задаются: только факт, объём и расчёт по весу и интервалу.
import type { MarkEvent } from '../db/db';

export type UrineKind = 'no' | 'yes' | 'ml';
export interface UrineParsed {
  kind: UrineKind;
  ml?: number;
  /** Явно указанный интервал в часах (если врач задал «за N ч»). */
  hours?: number;
}

const fmtNum = (n: number): string => {
  const r = Math.round(n * 10) / 10;
  return Number.isInteger(r) ? String(r) : String(r).replace('.', ',');
};

const fmtRate = (r: number): string => (r < 10 ? r.toFixed(1).replace('.', ',') : String(Math.round(r)));

export function parseUrine(v: string | null | undefined): UrineParsed | null {
  const s = (v ?? '').trim();
  if (!s) return null;
  const low = s.toLowerCase();
  if (s === '−' || s === '-' || low === 'не было') return { kind: 'no' };
  if (s === '+' || low === 'было') return { kind: 'yes' };
  const m = s.match(/^(\d+(?:[.,]\d+)?)\s*(?:мл|ml)?(?:\s*\/\s*(\d+(?:[.,]\d+)?)\s*(?:ч|h)?)?$/i);
  if (!m) return null;
  const ml = Number(m[1].replace(',', '.'));
  if (!Number.isFinite(ml) || ml < 0) return null;
  if (m[2] != null) {
    const hours = Number(m[2].replace(',', '.'));
    if (!Number.isFinite(hours) || hours <= 0) return null;
    return { kind: 'ml', ml, hours };
  }
  return { kind: 'ml', ml };
}

export function formatUrineValue(u: UrineParsed): string {
  if (u.kind === 'no') return '−';
  if (u.kind === 'yes') return '+';
  const ml = u.ml ?? 0;
  return u.hours != null && u.hours > 0 ? `${fmtNum(ml)} мл / ${fmtNum(u.hours)} ч` : `${fmtNum(ml)} мл`;
}

export type UrineEventLike = Pick<MarkEvent, 'kind' | 'rowId' | 'slot' | 'value' | 'status' | 'createdAt'>;

/** Последний слот этих суток до slot, в котором было мочеиспускание («+» или объём в мл; «−» не обнуляет интервал). */
export function prevUrineSlot(events: readonly UrineEventLike[], slot: number): number | null {
  const latest = new Map<number, UrineEventLike>();
  for (const e of events) {
    if (e.kind !== 'mon' || e.rowId !== 'urine' || e.slot >= slot || e.slot < 0) continue;
    const prev = latest.get(e.slot);
    if (!prev || e.createdAt > prev.createdAt) latest.set(e.slot, e);
  }
  let best: number | null = null;
  for (const [s, e] of latest) {
    if (e.status === 'void' || typeof e.value !== 'string') continue;
    const p = parseUrine(e.value);
    if (p && (p.kind === 'yes' || p.kind === 'ml') && (best == null || s > best)) best = s;
  }
  return best;
}

/** Диурез в мл/кг/ч = объём / (вес × часы). null, если нет положительного веса или интервала. */
export function calcDiuresisMlKgH(ml: number, weightKg: number | null | undefined, hours: number | null | undefined): number | null {
  if (!Number.isFinite(ml) || ml < 0 || weightKg == null || !Number.isFinite(weightKg) || weightKg <= 0) return null;
  if (hours == null || !Number.isFinite(hours) || hours <= 0) return null;
  return ml / (weightKg * hours);
}

/** Текст клетки сетки и печати для строки «Мочеиспускание»: «−», «+» или «45 мл» (+ «1,5 мл/кг/ч» снизу). */
export function urineCellDisplay(
  value: string | null | undefined,
  opts?: { slot?: number; weightKg?: number | null; events?: readonly UrineEventLike[] },
): { main: string; sub?: string } {
  const p = parseUrine(value);
  if (!p) return { main: (value ?? '').trim() };
  if (p.kind === 'no') return { main: '−' };
  if (p.kind === 'yes') return { main: '+' };
  const main = `${fmtNum(p.ml!)} мл`;
  const autoHours = opts?.slot != null && opts.events ? (() => {
    const prev = prevUrineSlot(opts.events, opts.slot);
    return prev != null ? opts.slot - prev : null;
  })() : null;
  const hours = p.hours ?? autoHours;
  const rate = calcDiuresisMlKgH(p.ml!, opts?.weightKg, hours);
  const sub = rate != null ? `${fmtRate(rate)} мл/кг/ч` : (p.hours != null ? `за ${fmtNum(p.hours)} ч` : undefined);
  return { main, sub };
}
