// Сутки листа ОРИТ: с 12:00 до 11:00 следующего дня, 24 часовые клетки.
export const DAY_START_HOUR = 12;
export const SLOTS = 24;
/** Часы клеток по порядку: 12, 13, … 23, 0, 1, … 11 */
export const HOURS: readonly number[] = Array.from({ length: SLOTS }, (_, i) => (DAY_START_HOUR + i) % 24);

const pad = (n: number) => String(n).padStart(2, '0');
export function ymd(d: Date): string { return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; }

/** Ключ суток для момента времени: до 12:00 — это ещё вчерашний лист. */
export function dayKeyFor(d: Date): string {
  const x = new Date(d.getTime());
  if (x.getHours() < DAY_START_HOUR) x.setDate(x.getDate() - 1);
  return ymd(x);
}
export function dayStart(key: string): Date {
  const [y, m, dd] = key.split('-').map(Number);
  return new Date(y, m - 1, dd, DAY_START_HOUR, 0, 0, 0);
}
export function nextDayKey(key: string): string { const d = dayStart(key); d.setDate(d.getDate() + 1); return ymd(d); }
/** Начало клетки idx (0 = 12:00, 23 = 11:00 следующего дня). */
export function slotStart(key: string, idx: number): Date {
  const d = dayStart(key); d.setHours(d.getHours() + idx); return d;
}
/** Номер клетки для момента, null — вне этих суток. */
export function slotIndexOf(key: string, at: Date): number | null {
  const i = Math.floor((at.getTime() - dayStart(key).getTime()) / 3600000);
  return i >= 0 && i < SLOTS ? i : null;
}
/** Ночь 18–06 (как чёрные столбцы на бумажном листе). */
export function isNightSlot(idx: number): boolean { const h = HOURS[idx]; return h >= 18 || h <= 6; }
/** Подпись часа: полночь = 0. */
export function hourLabel(idx: number): string { return String(HOURS[idx]); }
/** Утолщённая линия слева у каждого третьего часа (12, 15, 18, 21, 0, 3, 6, 9). */
export function isThirdHour(idx: number): boolean { return idx % 3 === 0; }
/** Минуты от 12:00 до момента, null — вне суток. */
export function minutesIntoDay(key: string, at: Date): number | null {
  const m = (at.getTime() - dayStart(key).getTime()) / 60000;
  return m >= 0 && m < SLOTS * 60 ? m : null;
}
export function hhmm(d: Date | string): string { const x = typeof d === 'string' ? new Date(d) : d; return `${pad(x.getHours())}:${pad(x.getMinutes())}`; }
export function ruDate(key: string): string { const [y, m, d] = key.split('-'); return `${d}.${m}.${y.slice(2)}`; }
/** Короткая дата без года: 27.11 — для узкого экрана. */
export function ruDateShort(key: string): string { const [, m, d] = key.split('-'); return `${d}.${m}`; }

/** Новая постановка или замена. Пусто у старых записей. */
export function catheterPlaceLabel(p: string | undefined | null): string {
  return p === 'new' ? 'новая постановка' : p === 'replace' ? 'замена' : '';
}
/** День катетера: дата постановки = день 1. */
export function catheterDay(placedOn: string | undefined, key: string): number | null {
  if (!placedOn) return null;
  const [y, m, d] = placedOn.split('-').map(Number);
  const [y2, m2, d2] = key.split('-').map(Number);
  const diff = Math.round((Date.UTC(y2, m2 - 1, d2) - Date.UTC(y, m - 1, d)) / 86400000);
  return diff >= 0 ? diff + 1 : null;
}
/** Слоты «каждые N ч начиная с часа H» — только когда врач их задал. */
export function slotsEvery(everyH: number | null | undefined, fromHour: number | null | undefined): number[] {
  if (!everyH || everyH <= 0 || fromHour == null) return [];
  const first = HOURS.indexOf(fromHour);
  if (first < 0) return [];
  const out: number[] = [];
  for (let i = first; i < SLOTS; i += everyH) out.push(i);
  return out;
}

/** Полная дата для подписей выбора суток: 26.11.2026. */
export function ruDateLong(key: string): string { const [y, m, d] = key.split('-'); return `${d}.${m}.${y}`; }

export type AdmitChoice = 'current' | 'next';
/** До 12:00 при заведении пациента нужно явно выбрать сутки — иначе модуль молча отнесёт лист к вчерашним. */
export function needsAdmitChoice(now: Date): boolean { return now.getHours() < DAY_START_HOUR; }
export interface AdmitOption { id: AdmitChoice; key: string; title: string; detail: string }
/** Два варианта до полудня: текущие сутки (с 12:00 вчера) и следующие (с 12:00 сегодня). */
export function admitOptions(now: Date): [AdmitOption, AdmitOption] {
  const current = dayKeyFor(now);
  const next = nextDayKey(current);
  return [
    { id: 'current', key: current, title: 'На сейчас (до 12:00)', detail: 'сутки ' + ruDateLong(current) + ' — пациент уже в ОРИТ, отметки сразу' },
    { id: 'next', key: next, title: 'Заранее с 12:00', detail: 'сутки ' + ruDateLong(next) + ' — на следующую смену' },
  ];
}
/** Можно ли создать лист: до 12:00 без выбранного варианта — нет. */
export function canCreateAdmit(p: { now: Date; hasNameOrCode: boolean; birthError: boolean; choice: AdmitChoice | '' }): boolean {
  if (!p.hasNameOrCode || p.birthError) return false;
  return !needsAdmitChoice(p.now) || !!p.choice;
}

/** День 1 при заведении: сутки текущего момента и клетка часа создания (0 — ровно с 12:00, тогда поле не нужно). */
export function admitStart(now: Date): { date: string; startSlot?: number } {
  const date = dayKeyFor(now);
  const startSlot = slotIndexOf(date, now) ?? 0;
  return startSlot > 0 ? { date, startSlot } : { date };
}
/** Начало короткого Дня 1: настоящая календарная дата клетки startSlot и её час. null — лист полный. */
export function dayDisplayStart(date: string, startSlot?: number): { date: string; hour: number } | null {
  if (startSlot == null || !Number.isInteger(startSlot) || startSlot <= 0 || startSlot >= SLOTS) return null;
  const t = slotStart(date, startSlot);
  return { date: ymd(t), hour: t.getHours() };
}
/** Клетки сетки с firstSlot: все до 23 или окно до 6 ч, не раньше firstSlot. Индексы — настоящие 0..23. */
export function visibleSlots(firstSlot: number, six: boolean, start: number): number[] {
  const from = Number.isInteger(firstSlot) ? Math.max(0, Math.min(SLOTS - 1, firstSlot)) : 0;
  if (!six) return Array.from({ length: SLOTS - from }, (_, i) => from + i);
  const s = Math.max(from, Math.min(Math.max(from, SLOTS - 6), Math.trunc(Number.isFinite(start) ? start : from)));
  return Array.from({ length: Math.min(6, SLOTS - s) }, (_, i) => s + i);
}

/** Сдвиг строки часов внутри сетки, чтобы она оставалась под шапкой страницы. */
export const hourRowOffset = (topBottom: number, gridTop: number) => Math.max(0, Math.round(topBottom - gridTop));
