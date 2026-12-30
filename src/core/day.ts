// Сутки листа ОРИТ: с 12:00 до 11:00 следующего дня, 24 часовые клетки.
export const DAY_START_HOUR = 12;
export const SLOTS = 24;
/** Часы клеток по порядку: 12, 13, … 23, 0, 1, … 11 */
export const HOURS: readonly number[] = Array.from({ length: SLOTS }, (_, i) => (DAY_START_HOUR + i) % 24);

const pad = (n: number) => String(n).padStart(2, '0');
export const CLINIC_TZ = 'Europe/Simferopol';
const clinicFmt = new Intl.DateTimeFormat('en-GB', { timeZone: CLINIC_TZ, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' });
/** Календарные поля момента по времени клиники, независимо от пояса браузера. */
export function clinicClock(d: Date) {
  const v: Record<string, number> = {};
  if (Number.isFinite(d.getTime())) {
    for (const p of clinicFmt.formatToParts(d)) if (p.type !== 'literal') v[p.type] = Number(p.value);
  } else for (const k of ['year', 'month', 'day', 'hour', 'minute', 'second']) v[k] = NaN;
  return {
    getFullYear: () => v.year, getMonth: () => v.month - 1, getDate: () => v.day,
    getHours: () => v.hour % 24, getMinutes: () => v.minute, getSeconds: () => v.second,
  };
}
/** Настенное время клиники → момент. Месяц с нуля, как у Date. */
export function clinicTime(y: number, month: number, day: number, h = 0, mi = 0, s = 0): Date {
  const wall = Date.UTC(y, month, day, h, mi, s);
  if (!Number.isFinite(wall)) return new Date(NaN);
  const offset = (ms: number) => {
    const c = clinicClock(new Date(ms));
    return Date.UTC(c.getFullYear(), c.getMonth(), c.getDate(), c.getHours(), c.getMinutes(), c.getSeconds()) - Math.floor(ms / 1000) * 1000;
  };
  const first = wall - offset(wall);
  return new Date(wall - offset(first));
}
/** Календарная дата клиники через offset дней; время — настенное время клиники. */
export function clinicAt(key: string, offsetDays: number, h = 0, mi = 0): Date {
  const [y, m, d] = key.split('-').map(Number);
  return clinicTime(y, m - 1, d + offsetDays, h, mi);
}
/** «ЧЧ:ММ» → ближайший к base момент (в пределах ±12 ч) по времени клиники. */
export function clinicNear(base: Date, time: string): Date {
  const [h, m] = time.split(':').map(Number);
  const key = ymd(base);
  const at = (n: number) => clinicAt(key, n, h || 0, m || 0);
  const d = at(0), diff = d.getTime() - base.getTime();
  if (diff > 12 * 3600000) return at(-1);
  if (diff < -12 * 3600000) return at(1);
  return d;
}
export function clinicLocale(d: Date, options?: Intl.DateTimeFormatOptions, kind: 'both' | 'date' | 'time' = 'both'): string {
  const o = { ...options, timeZone: CLINIC_TZ };
  if (kind === 'date') return d.toLocaleDateString('ru-RU', o);
  if (kind === 'time') return d.toLocaleTimeString('ru-RU', o);
  return d.toLocaleString('ru-RU', o);
}
export function ymd(d: Date): string { return `${clinicClock(d).getFullYear()}-${pad(clinicClock(d).getMonth() + 1)}-${pad(clinicClock(d).getDate())}`; }

/** Ключ суток для момента времени: до 12:00 — это ещё вчерашний лист. */
export function dayKeyFor(d: Date): string {
  if (!Number.isFinite(d.getTime())) return 'NaN-NaN-NaN';
  const c = clinicClock(d);
  const shift = c.getHours() < DAY_START_HOUR ? -1 : 0;
  const x = new Date(Date.UTC(c.getFullYear(), c.getMonth(), c.getDate() + shift));
  return x.toISOString().slice(0, 10);
}
export function dayStart(key: string): Date {
  return clinicAt(key, 0, DAY_START_HOUR);
}
export function nextDayKey(key: string): string { return ymd(clinicAt(key, 1, DAY_START_HOUR)); }
/** Начало клетки idx (0 = 12:00, 23 = 11:00 следующего дня). */
export function slotStart(key: string, idx: number): Date {
  return clinicAt(key, 0, DAY_START_HOUR + idx);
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
export function hhmm(d: Date | string): string { const x = typeof d === 'string' ? new Date(d) : d; return `${pad(clinicClock(x).getHours())}:${pad(clinicClock(x).getMinutes())}`; }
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
export function needsAdmitChoice(now: Date): boolean { return clinicClock(now).getHours() < DAY_START_HOUR; }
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
  return { date: ymd(t), hour: clinicClock(t).getHours() };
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
