import { clockNowMs } from './clock';
// Инфузии: несколько одновременно. Запись — только добавление: start, change (новая скорость или состав), pause, resume, stop.
// Отрезок — от start/change/resume до следующего change/pause/stop. Пауза не входит в отрезки и даёт 0 мл к объёму.
export type InfKind = 'start' | 'change' | 'pause' | 'resume' | 'stop';
export const INF_UNITS = ['мл/ч', 'мл/кг/ч', 'мкг/кг/мин'] as const;
export interface InfEventLike {
  id: string; infusionId: string; kind: InfKind; time: string; createdAt: string;
  solution: string; additives: string; rate: string; rateUnit: string; authorInitials: string; voidedAt?: string;
}
export interface Segment {
  infusionId: string; eventId: string; kind: 'start' | 'change' | 'resume'; startMs: number; endMs: number | null;
  solution: string; additives: string; rate: string; rateUnit: string; authorInitials: string; endAuthor?: string; endKind?: 'change' | 'pause' | 'stop';
}
export interface PauseSpan {
  infusionId: string; eventId: string; startMs: number; endMs: number | null;
  authorInitials: string; endAuthor?: string; endKind?: 'resume' | 'change' | 'stop';
}
export interface InfusionView {
  infusionId: string; segments: Segment[]; pauses: PauseSpan[]; firstMs: number;
  pausedMs: number | null; pauseAuthor?: string;
  stoppedMs: number | null; stopAuthor?: string;
  current: Segment | null; lastRunning: Segment | null; lastEventMs: number;
}
const ms = (s: string) => new Date(s).getTime();
export function parseRate(s: string): number | null {
  const n = Number((s ?? '').trim().replace(',', '.'));
  return (s ?? '').trim() && isFinite(n) && n > 0 ? n : null;
}
/** Собрать инфузии из событий; отменённые события не учитываются. Без start событие игнорируется. */
export function buildInfusions(events: readonly InfEventLike[]): InfusionView[] {
  const by = new Map<string, InfEventLike[]>();
  for (const e of events) if (!e.voidedAt) { const l = by.get(e.infusionId) ?? []; l.push(e); by.set(e.infusionId, l); }
  const out: InfusionView[] = [];
  for (const [infusionId, list] of by) {
    list.sort((a, b) => ms(a.time) - ms(b.time) || a.createdAt.localeCompare(b.createdAt));
    const segs: Segment[] = [];
    const pauses: PauseSpan[] = [];
    let open: Segment | null = null;
    let openPause: PauseSpan | null = null;
    let lastRunning: Segment | null = null;
    let stopped: number | null = null; let stopAuthor: string | undefined;
    let last = 0; let started = false;
    for (const e of list) {
      const t = ms(e.time); if (!isFinite(t)) continue;
      if (e.kind === 'start') {
        if (started) continue; started = true;
        open = { infusionId, eventId: e.id, kind: 'start', startMs: t, endMs: null, solution: e.solution, additives: e.additives, rate: e.rate, rateUnit: e.rateUnit, authorInitials: e.authorInitials };
        segs.push(open); lastRunning = open; last = Math.max(last, t);
      } else if (e.kind === 'pause') {
        if (!open) continue;
        open.endMs = t; open.endAuthor = e.authorInitials; open.endKind = 'pause';
        open = null;
        openPause = { infusionId, eventId: e.id, startMs: t, endMs: null, authorInitials: e.authorInitials };
        pauses.push(openPause); last = Math.max(last, t);
      } else if (e.kind === 'resume') {
        if (!openPause || !lastRunning) continue;
        openPause.endMs = t; openPause.endAuthor = e.authorInitials; openPause.endKind = 'resume';
        openPause = null;
        open = {
          infusionId, eventId: e.id, kind: 'resume', startMs: t, endMs: null,
          solution: e.solution || lastRunning.solution, additives: e.additives || lastRunning.additives,
          rate: e.rate || lastRunning.rate, rateUnit: e.rateUnit || lastRunning.rateUnit, authorInitials: e.authorInitials,
        };
        segs.push(open); lastRunning = open; last = Math.max(last, t);
      } else if (e.kind === 'change') {
        if (!open && !openPause) continue;
        if (open) { open.endMs = t; open.endAuthor = e.authorInitials; open.endKind = 'change'; }
        if (openPause) { openPause.endMs = t; openPause.endAuthor = e.authorInitials; openPause.endKind = 'change'; openPause = null; }
        open = { infusionId, eventId: e.id, kind: 'change', startMs: t, endMs: null, solution: e.solution, additives: e.additives, rate: e.rate, rateUnit: e.rateUnit, authorInitials: e.authorInitials };
        segs.push(open); lastRunning = open; last = Math.max(last, t);
      } else if (e.kind === 'stop') {
        if (!open && !openPause) continue;
        if (open) { open.endMs = t; open.endAuthor = e.authorInitials; open.endKind = 'stop'; open = null; }
        if (openPause) { openPause.endMs = t; openPause.endAuthor = e.authorInitials; openPause.endKind = 'stop'; openPause = null; }
        stopped = t; stopAuthor = e.authorInitials; last = Math.max(last, t);
      }
    }
    if (segs.length) {
      out.push({
        infusionId, segments: segs, pauses, firstMs: segs[0].startMs,
        pausedMs: openPause ? openPause.startMs : null, pauseAuthor: openPause?.authorInitials,
        stoppedMs: stopped, stopAuthor, current: open, lastRunning, lastEventMs: last,
      });
    }
  }
  return out.sort((a, b) => a.firstMs - b.firstMs);
}
/** Инфузия касается суток [fromMs, toMs): начата раньше конца и не остановлена до начала. */
export function overlapsDay(v: InfusionView, fromMs: number, toMs: number): boolean {
  return v.firstMs < toMs && (v.stoppedMs == null || v.stoppedMs > fromMs);
}
/** Конец отрезка или паузы для расчёта и рисования: у открытого — «сейчас». */
export const segEnd = (s: { startMs: number; endMs: number | null }, nowMs: number): number => (s.endMs ?? Math.max(nowMs, s.startMs));
export function segmentOverlapH(s: Segment, fromMs: number, toMs: number, nowMs: number): number {
  return Math.max(0, Math.min(segEnd(s, nowMs), toMs) - Math.max(s.startMs, fromMs)) / 3600000;
}
export interface InfTotal { ml: number | null; needsWeight: boolean; notVolume: boolean }
/** Объём за сутки по отрезкам. Паузы не входят в отрезки и дают 0 мл. ml — null, если ничего не посчитано. */
export function infusionTotal(v: InfusionView, fromMs: number, toMs: number, nowMs: number, weightKg: number | null): InfTotal {
  let ml = 0, any = false, needsWeight = false, notVolume = false;
  for (const s of v.segments) {
    const h = segmentOverlapH(s, fromMs, toMs, nowMs); if (h <= 0) continue;
    const r = parseRate(s.rate); if (r == null) continue;
    if (s.rateUnit === 'мл/ч') { ml += r * h; any = true; }
    else if (s.rateUnit === 'мл/кг/ч') { if (weightKg && weightKg > 0) { ml += r * weightKg * h; any = true; } else needsWeight = true; }
    else notVolume = true;
  }
  return { ml: any ? Math.round(ml * 10) / 10 : null, needsWeight, notVolume };
}
export function sumTotals(list: readonly InfTotal[]): { ml: number | null; partial: boolean } {
  const got = list.filter(t => t.ml != null);
  return { ml: got.length ? Math.round(got.reduce((a, t) => a + (t.ml ?? 0), 0) * 10) / 10 : null, partial: list.some(t => t.needsWeight || t.notVolume) };
}
export const fmtMl = (n: number): string => String(n).replace('.', ',');
export function rateText(s: { rate: string; rateUnit: string }): string { return [s.rate.trim(), s.rateUnit].filter(Boolean).join(' '); }
export interface StepInput { kind: InfKind; time: string; solution: string; additives?: string; rate: string; rateUnit: string; authorInitials: string }
/** Проверка шага: start/change — раствор, скорость числом и единица; change — что-то изменилось; время не раньше последней записи и не в будущем. */
export interface DayWindow { fromMs: number; toMs: number; label: string }
/** Была бы запись видна на листе суток [fromMs, toMs): старт/изменение/пауза/возобновление — раньше конца суток; остановка — позже начала суток. */
export function stepVisibleOnDay(kind: InfKind, tMs: number, w: { fromMs: number; toMs: number }): boolean {
  return kind === 'stop' ? tMs > w.fromMs : tMs < w.toMs;
}
export const outsideDayText = (w: DayWindow): string => `Время вне суток этого листа (${w.label}) — запись не будет видна здесь. Откройте лист за нужные сутки («Новые сутки»).`;
export function validateStep(i: StepInput, prev: { current: Segment | null; pausedMs?: number | null; lastEventMs: number } | null, nowMs = clockNowMs(), win?: DayWindow): string | null {
  const t = new Date(i.time).getTime();
  if (!i.time || !isFinite(t)) return 'Укажите время';
  if (t > nowMs + 5 * 60000) return 'Время не может быть в будущем';
  if (!i.authorInitials.trim()) return 'Выберите инициалы';
  if (i.kind !== 'start' && prev && t < prev.lastEventMs) return 'Время раньше предыдущей записи этой инфузии';
  if (win && !stepVisibleOnDay(i.kind, t, win)) return outsideDayText(win);
  if (i.kind === 'stop') return null;
  if (i.kind === 'pause') return prev?.current ? null : 'Инфузия уже на паузе или остановлена';
  if (i.kind === 'resume') return prev?.pausedMs != null ? null : 'Инфузия не на паузе';
  if (!i.solution.trim()) return 'Укажите раствор';
  if (parseRate(i.rate) == null) return 'Скорость — число больше нуля';
  if (!i.rateUnit) return 'Выберите единицу скорости';
  if (i.kind === 'change' && prev?.current && prev.current.solution.trim() === i.solution.trim() && prev.current.additives.trim() === (i.additives ?? '').trim() && (parseRate(prev.current.rate) === parseRate(i.rate)) && prev.current.rateUnit === i.rateUnit) return 'Скорость и состав не изменились';
  return null;
}
