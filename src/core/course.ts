// Курс назначения: одно логическое назначение на несколько суток ОРИТ (12:00–11:00).
// На каждых сутках — своя запись-снимок с детерминированным id (от исходного id и даты суток),
// чтобы два устройства не создали дубль, прошлые отметки не затирались, а правка шла со следующего введения.
// Старые записи без полей курса ведут себя как курс на 1 сутки.
import { DEFAULT_FREQS, freqByLabel, freqMaxSlots, freqSlots, type Freq } from './freq';
import { HOURS, dayStart, nextDayKey, slotStart } from './day';

export const COURSE_PRESETS = [1, 3, 5, 7] as const;
export const COURSE_MAX = 30;
/** «До отмены» — число суток не ограничено, пока врач не отменит или карта не закроется исходом. */
export type CourseUntilCancel = true;

export interface CourseFields {
  /** Число суток курса. Нет поля или 1 — только эти сутки (как раньше). Не используется, если courseUntilCancel. */
  courseLen?: number;
  courseUntilCancel?: boolean;
  /** Id исходного назначения. У исходного совпадает с id; у копий — id первой записи. Нет поля — это само исходное (старые записи). */
  courseOriginId?: string;
  /** Сутки начала курса (ключ 12:00). Нет поля — дата листа, на котором лежит запись. */
  courseStartDate?: string;
  /** Дата суток этой записи-снимка. */
  courseDate?: string;
  /** Час первого введения (0–23), от него считается ритм (BID = каждые 12 ч). */
  courseFirstHour?: number | null;
  /** Если врач поправил часы вручную — эти часы повторяются каждые сутки (q48h и длинные интервалы по-прежнему считаются от первого часа). */
  courseCustomHours?: number[];
  /** Вес на момент назначения, кг (как ввели). На новых сутках не пересчитываем дозу; если вес дня другой — пометка врачу. */
  weightKgAtStart?: string;
}

export const COURSE_COPY_PREFIX = 'c:';
/** Детерминированный id снимка: один и тот же на всех устройствах. Исходное назначение остаётся со своим id. */
export function courseCopyId(originId: string, dayDate: string): string {
  return `${COURSE_COPY_PREFIX}${originId}:${dayDate}`;
}
export function isCourseCopyId(id: string): boolean { return id.startsWith(COURSE_COPY_PREFIX); }

export function originIdOf(rx: { id: string; courseOriginId?: string }): string {
  return rx.courseOriginId || rx.id;
}
export function startDateOf(rx: { courseStartDate?: string; courseDate?: string }, fallbackDate: string): string {
  return rx.courseStartDate || rx.courseDate || fallbackDate;
}

/** 1 = только эти сутки; Infinity = до отмены. Старая запись без полей = 1. */
export function courseLength(rx: CourseFields): number {
  if (rx.courseUntilCancel) return Infinity;
  const n = rx.courseLen;
  if (n == null || !Number.isFinite(n) || n < 1) return 1;
  return Math.min(COURSE_MAX, Math.floor(n));
}
export function isMultiDayCourse(rx: CourseFields): boolean {
  return rx.courseUntilCancel === true || (rx.courseLen != null && rx.courseLen > 1);
}

/** Дней от начала курса до date (0 = первые сутки). null — date раньше начала. */
export function courseOffset(startDate: string, date: string): number | null {
  if (date < startDate) return null;
  let k = startDate, n = 0;
  while (k < date) { k = nextDayKey(k); n++; if (n > 400) return null; }
  return n;
}

/** 1-based «день N»; null — вне курса (раньше начала, после конца или длина 1 и другой день). */
export function courseDayIndex(rx: CourseFields, date: string, fallbackStart: string): number | null {
  const start = startDateOf(rx, fallbackStart);
  const off = courseOffset(start, date);
  if (off == null) return null;
  const len = courseLength(rx);
  if (off >= len) return null;
  return off + 1;
}
export function courseCovers(rx: CourseFields, date: string, fallbackStart: string): boolean {
  return courseDayIndex(rx, date, fallbackStart) != null;
}
export function isLastCourseDay(rx: CourseFields, date: string, fallbackStart: string): boolean {
  const i = courseDayIndex(rx, date, fallbackStart);
  const len = courseLength(rx);
  return i != null && Number.isFinite(len) && i === len;
}

/** «день 2 из 5»; для «до отмены» — «день N». Пусто, если курс на одни сутки (как обычное назначение). */
export function courseCounterText(rx: CourseFields, date: string, fallbackStart: string): string {
  if (!isMultiDayCourse(rx)) return '';
  const i = courseDayIndex(rx, date, fallbackStart);
  if (i == null) return '';
  if (rx.courseUntilCancel) return `день ${i}`;
  return `день ${i} из ${courseLength(rx)}`;
}

export function sameWeight(a: string | null | undefined, b: number | null | undefined): boolean {
  if (a == null || String(a).trim() === '' || b == null || !Number.isFinite(b)) return true;
  const n = Number(String(a).replace(',', '.').replace(/\s/g, ''));
  if (!Number.isFinite(n)) return true;
  return Math.abs(n - b) < 1e-6;
}
/** Вес суток отличается от веса на момент назначения — дозу не пересчитываем, только предупреждаем. */
export function weightChanged(rx: CourseFields, dayWeightKg: number | null | undefined): boolean {
  return !sameWeight(rx.weightKgAtStart, dayWeightKg);
}

export function formatWeightKg(v: number | string | null | undefined): string {
  if (v == null || v === '') return '';
  const n = typeof v === 'number' ? v : Number(String(v).replace(',', '.').replace(/\s/g, ''));
  if (!Number.isFinite(n)) return String(v);
  return String(n).replace('.', ',');
}

/** Кратность записи: из справочника или собранная из полей самой записи. */
export function freqOf(rx: { frequency: string; freqKind?: Freq['kind'] }, freqs: readonly Freq[] = DEFAULT_FREQS): Freq {
  const found = freqByLabel(freqs, rx.frequency);
  if (found) return found;
  const kind = rx.freqKind ?? 'timed';
  return { label: rx.frequency || '—', kind, perDay: null, intervalH: null, fixedHours: [] };
}

function intervalOf(fr: Freq): number | null {
  if (fr.kind === 'prn' || fr.kind === 'cri') return null;
  if (fr.fixedHours.length) return null;
  if (fr.kind === 'once') return 24;
  const step = fr.intervalH ?? (fr.perDay ? 24 / fr.perDay : 0);
  return step > 0 ? step : null;
}

/**
 * Часы сетки на конкретных сутках курса.
 * Первые сутки: как сейчас (freqSlots / уже сохранённые slots) — поведение старых записей не меняем.
 * Следующие сутки: ритм вперёд от первого введения (BID — строго каждые 12 ч, q48h — через сутки и т. д.).
 */
export function courseSlotsOnDay(opts: {
  freq: Freq;
  startDate: string;
  dayDate: string;
  firstHour: number | null;
  customHours?: number[] | null;
  originSlots?: number[];
}): number[] {
  const { freq, startDate, dayDate, firstHour, customHours, originSlots } = opts;
  if (freq.kind === 'prn' || freq.kind === 'cri') return [];
  if (dayDate === startDate) {
    if (originSlots && originSlots.length) return [...originSlots].sort((a, b) => a - b);
    if (customHours?.length) return clockHoursToSlots(customHours);
    return freqSlots(freq, firstHour);
  }
  const max = freqMaxSlots(freq);
  const customSlots = customHours?.length ? clockHoursToSlots(customHours) : [];
  // Не переносим ручные часы, если их больше, чем допускает кратность (защита от 2 кружков при SID).
  const validCustom = customSlots.length > 0 && (max == null || customSlots.length <= max);
  if (validCustom && intervalOf(freq) !== 48 && (freq.intervalH == null || freq.intervalH <= 24)) {
    return customSlots;
  }
  if (freq.fixedHours.length) return clockHoursToSlots(freq.fixedHours);
  const step = intervalOf(freq);
  if (!step || firstHour == null) {
    if (customSlots.length) return max != null ? customSlots.slice(0, max) : customSlots;
    // Нет интервала — те же часы, что на первых сутках.
    const base = originSlots?.length ? originSlots : freqSlots(freq, firstHour);
    return base.slice();
  }
  // Отсчёт от первого введения на первых сутках: абсолютное время клетки firstHour.
  const firstIdx = HOURS.indexOf(firstHour);
  if (firstIdx < 0) return [];
  const t0 = slotStart(startDate, firstIdx).getTime();
  const from = dayStart(dayDate).getTime();
  const to = from + 24 * 3600000;
  const stepMs = step * 3600000;
  const out: number[] = [];
  // k такое, что t0 + k*step попадает в эти сутки (не раньше начала курса).
  let k = Math.ceil((from - t0) / stepMs - 1e-9);
  if (k < 0) k = 0;
  for (; ; k++) {
    const t = t0 + k * stepMs;
    if (t >= to) break;
    if (t < from) continue;
    const idx = Math.round((t - from) / 3600000);
    if (idx >= 0 && idx < 24 && !out.includes(idx)) out.push(idx);
    if (k > 200) break;
  }
  return out.sort((a, b) => a - b);
}

export function clockHoursToSlots(hours: number[]): number[] {
  const out: number[] = [];
  for (const h of hours) {
    const i = HOURS.indexOf(((h % 24) + 24) % 24);
    if (i >= 0 && !out.includes(i)) out.push(i);
  }
  return out.sort((a, b) => a - b);
}
export function slotsToClockHours(slots: number[]): number[] {
  return [...slots].sort((a, b) => a - b).map(i => HOURS[i]).filter(h => h != null);
}

export function parseCourseInput(p: { preset?: number | 'until' | 'other'; other?: string }): { courseLen?: number; courseUntilCancel?: boolean } {
  if (p.preset === 'until') return { courseUntilCancel: true };
  if (p.preset === 'other') {
    const n = Math.floor(Number(String(p.other ?? '').replace(',', '.').replace(/\s/g, '')));
    if (!Number.isFinite(n) || n < 1) return { courseLen: 1 };
    return { courseLen: Math.min(COURSE_MAX, n) };
  }
  const n = p.preset ?? 1;
  return { courseLen: Math.min(COURSE_MAX, Math.max(1, n)) };
}
