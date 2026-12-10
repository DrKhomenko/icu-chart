// Анестезия в листе ОРИТ: связь с наркозной картой. Всё — события kind:'anesthesia' в `events` (только добавление, схема сервера не меняется).
// Цепочка события = linkId (rowId). Операции:
//   plan     — врач ОРИТ нажал «Анестезия» (снимок пациента: кличка, вид, вес, возраст, код листа, владелец);
//   sync     — наркозная карта сообщила время начала/конца и название процедуры (поле отсутствует = не менялось; null = очищено);
//   fix      — правка времени в ОРИТ (с причиной, ещё и в журнале правок);
//   cancel / restore — убрать полосу из листа / вернуть. Ничего не стирается.
import { SLOTS, dayStart, hhmm } from './day';
import type { MarkEvent } from '../db/db';

export const ANES_VERSION = 1;
export type AnesOp = 'plan' | 'sync' | 'fix' | 'cancel' | 'restore';
/** Снимок пациента, который уходит в наркозную карту. Только то, что есть в листе ОРИТ; пустое поле не передаётся. */
export interface AnesPatient { name?: string; species?: string; weightKg?: string; age?: string; code?: string; allergies?: string; /** Владелец — уходит в поле «Владелец» наркозной карты. */ owner?: string }
export interface AnesMeta {
  v: number; op: AnesOp;
  patient?: AnesPatient;
  /** Номер ОРИТ-пациента и сутки листа — нужны наркозной карте, чтобы вернуть время в нужный лист. */
  patientId?: string; dayDate?: string;
  caseId?: string; caseNumber?: string; procedure?: string | null;
  startAt?: string | null; endAt?: string | null;
  src?: 'icu' | 'anesthesia' | 'anesthesia-link';
}
export const isAnesEv = (e: MarkEvent): e is MarkEvent & { anesthesia: AnesMeta } => e.kind === 'anesthesia' && !!e.anesthesia && typeof e.anesthesia === 'object' && !!e.anesthesia.op;

export type AnesState = 'planned' | 'running' | 'ended' | 'cancelled';
export interface AnesStep { op: AnesOp; at: Date; by: string; reason?: string; time: Date; startAt?: string | null; endAt?: string | null; src?: string }
export interface AnesView {
  id: string; dayId: string; state: AnesState; planAt: Date | null; planBy: string;
  patient: AnesPatient; patientId?: string; dayDate?: string;
  caseId: string; caseNumber: string; procedure: string;
  startAt: Date | null; endAt: Date | null;
  cancelReason?: string; cancelBy?: string; steps: AnesStep[];
}

const toDate = (s: string | null | undefined): Date | null => { if (!s) return null; const d = new Date(s); return Number.isFinite(d.getTime()) ? d : null; };

/** Все анестезии из событий (любых суток пациента). Порядок цепочки — по времени записи createdAt. */
export function buildAnesthesias(events: readonly MarkEvent[]): AnesView[] {
  const byId = new Map<string, { e: MarkEvent & { anesthesia: AnesMeta }; i: number }[]>();
  events.forEach((e, i) => { if (isAnesEv(e)) { const l = byId.get(e.rowId) ?? []; l.push({ e, i }); byId.set(e.rowId, l); } });
  const out: AnesView[] = [];
  for (const [id, list] of byId) {
    list.sort((a, b) => a.e.createdAt.localeCompare(b.e.createdAt) || a.i - b.i);
    const v: AnesView = { id, dayId: list[0].e.patientDayId, state: 'planned', planAt: null, planBy: '', patient: {}, caseId: '', caseNumber: '', procedure: '', startAt: null, endAt: null, steps: [] };
    let cancelled = false;
    for (const { e } of list) {
      const m = e.anesthesia;
      v.steps.push({ op: m.op, at: new Date(e.createdAt), by: e.authorInitials, reason: e.reason, time: new Date(e.time), ...('startAt' in m ? { startAt: m.startAt } : {}), ...('endAt' in m ? { endAt: m.endAt } : {}), src: m.src });
      if (m.op === 'plan') {
        if (!v.planAt) { v.planAt = new Date(e.time); v.planBy = e.authorInitials; v.dayId = e.patientDayId; }
        if (m.patient) v.patient = { ...v.patient, ...m.patient };
        if (m.patientId) v.patientId = m.patientId;
        if (m.dayDate) v.dayDate = m.dayDate;
      } else if (m.op === 'cancel') { cancelled = true; v.cancelReason = e.reason; v.cancelBy = e.authorInitials; }
      else if (m.op === 'restore') { cancelled = false; v.cancelReason = undefined; v.cancelBy = undefined; }
      if (m.op === 'sync' || m.op === 'fix') {
        if ('startAt' in m) v.startAt = toDate(m.startAt);
        if ('endAt' in m) v.endAt = toDate(m.endAt);
        if ('procedure' in m) v.procedure = (m.procedure ?? '').trim();
        if (m.caseId) v.caseId = m.caseId;
        if (m.caseNumber) v.caseNumber = m.caseNumber;
      }
    }
    v.state = cancelled ? 'cancelled' : v.endAt ? 'ended' : v.startAt ? 'running' : 'planned';
    out.push(v);
  }
  return out.sort((a, b) => (a.startAt ?? a.planAt ?? new Date(0)).getTime() - (b.startAt ?? b.planAt ?? new Date(0)).getTime());
}
/** Живые (не убранные) анестезии. */
export const liveAnes = (events: readonly MarkEvent[]): AnesView[] => buildAnesthesias(events).filter(a => a.state !== 'cancelled');
/** Есть незавершённая — вторую рядом не начинаем, кнопка открывает эту. */
export const activeAnes = (list: readonly AnesView[]): AnesView | undefined => [...list].reverse().find(a => a.state === 'planned' || a.state === 'running');

export const STATE_LABEL: Record<AnesState, string> = { planned: 'карта открыта, анестезия не начата', running: 'идёт', ended: 'закончена', cancelled: 'убрана из листа' };

export interface AnesSeg {
  view: AnesView; fromMs: number; toMs: number;
  /** Начало раньше этих суток / конец позже — полоса обрезана. */
  cutL: boolean; cutR: boolean; open: boolean; planned: boolean; invalid: boolean;
}
/** Куда падает анестезия на сетке суток dayKey. null — вне этих суток. Идущая — открыта до now. Конец раньше начала — invalid (полоса не рисуется, врач видит предупреждение). */
export function segmentOnDay(v: AnesView, dayKey: string, now: Date): AnesSeg | null {
  const from = dayStart(dayKey).getTime(), to = from + SLOTS * 3600000;
  if (v.state === 'cancelled') return null;
  if (!v.startAt) {
    const p = v.planAt?.getTime();
    if (p == null || p < from || p >= to) return null;
    return { view: v, fromMs: p, toMs: p, cutL: false, cutR: false, open: false, planned: true, invalid: false };
  }
  const s = v.startAt.getTime();
  const e = v.endAt ? v.endAt.getTime() : Math.max(now.getTime(), s);
  const invalid = !!v.endAt && e < s;
  if (e < from || s >= to) return null;
  return { view: v, fromMs: Math.max(s, from), toMs: Math.min(Math.max(e, s), to), cutL: s < from, cutR: e > to, open: !v.endAt, planned: false, invalid };
}
/** Анестезии пациента, попадающие в сутки dayKey: события всех суток этого пациента (анестезия через 12:00 видна на обоих листах). */
export function anesForDay(events: readonly MarkEvent[], dayIds: ReadonlySet<string>, dayKey: string, now: Date): AnesSeg[] {
  const mine = events.filter(e => e.kind === 'anesthesia' && dayIds.has(e.patientDayId));
  return liveAnes(mine).map(v => segmentOnDay(v, dayKey, now)).filter((x): x is AnesSeg => !!x);
}

/** «10:05–11:40», «с 10:05 · идёт», «карта открыта». Время — как в событии, без пересчёта. */
export function anesSpanText(v: AnesView): string {
  if (!v.startAt) return STATE_LABEL.planned;
  return v.endAt ? `${hhmm(v.startAt)}–${hhmm(v.endAt)}` : `с ${hhmm(v.startAt)} · идёт`;
}

/** Проверка времени при ручной правке в ОРИТ. '' — можно. */
export function validateAnesFix(a: { by: string; start: string; end: string; reason: string }): string {
  if (!a.by.trim()) return 'Выберите инициалы';
  const re = /^([01]?\d|2[0-3]):[0-5]\d$/;
  if (!a.start.trim()) return 'Укажите время начала';
  if (!re.test(a.start)) return 'Время начала в формате ЧЧ:ММ';
  if (a.end.trim() && !re.test(a.end)) return 'Время конца в формате ЧЧ:ММ';
  if (!a.reason.trim()) return 'Напишите причину правки';
  return '';
}

export const ANES_LEGEND = 'Анестезия';
