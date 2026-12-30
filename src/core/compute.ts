// Сводка клеток суток пациента — для сетки, счётчика просрочек и перехода к следующей задаче.
import type { CancelReason, EditLog, MarkEvent, PatientDay, Prescription, RowFreq } from '../db/db';
import { hhmm, hourLabel, slotStart, slotsEvery, SLOTS } from './day';
import { cellState, type CellState } from './state';
import { MON_ROWS } from './rows';
import { overdueOrders } from './orders';

export function withCancelReasons(rxs: readonly Prescription[], edits: readonly EditLog[]): Prescription[] {
  const latest = new Map<string, EditLog>();
  for (const e of edits) {
    if (e.field !== 'cancelReason' || (e.newValue !== 'entered_in_error' && e.newValue !== 'discontinued')) continue;
    const prev = latest.get(e.entityId);
    if (!prev || e.at > prev.at || (e.at === prev.at && e.id > prev.id)) latest.set(e.entityId, e);
  }
  return rxs.map(r => {
    const e = r.cancelledAt ? latest.get(r.id) : undefined;
    return e ? { ...r, cancelReason: e.newValue as CancelReason } : r;
  });
}

/** Врач прекратил назначение. Отмена исходом (cancelledAt === closedAt) остаётся как прежде. */
export function stoppedByDoctor(rx: Prescription, closedAt?: string | null): boolean {
  return !!rx.cancelledAt && rx.cancelReason === 'discontinued' && (!closedAt || rx.cancelledAt !== closedAt);
}
export function discontinuedDose(rx: Prescription | undefined, closedAt: string | null | undefined, st: CellState): boolean {
  return !!rx && (st === 'planned' || st === 'due' || st === 'overdue') && stoppedByDoctor(rx, closedAt);
}
/** После закрытия карты доза текущего часа больше не требует введения; прежняя просрочка остаётся. */
export function inactiveDose(rx: Prescription | undefined, closedAt: string | null | undefined, st: CellState): boolean {
  return discontinuedDose(rx, closedAt, st) || (!!rx && !!closedAt && st === 'due');
}
export function stoppedNote(rx: Prescription, closedAt?: string | null): string {
  return stoppedByDoctor(rx, closedAt) ? 'отменено в ' + hhmm(rx.cancelledAt!) : '';
}

// Назначенное ошибочно и старые ручные отмены — без плановых слотов.
// Отменённое врачом или исходом — слоты до отмены остаются, чтобы пропущенная доза была видна.
export function rxSlots(rx: Prescription, dayKey: string, closedAt?: string | null): number[] {
  if (!rx.cancelledAt) return rx.slots;
  if ((!closedAt || rx.cancelledAt !== closedAt) && rx.cancelReason !== 'discontinued') return [];
  const c = new Date(rx.cancelledAt).getTime();
  return rx.slots.filter(s => slotStart(dayKey, s).getTime() < c);
}
export function monSlots(day: PatientDay, rowId: string): number[] {
  const f = day.rowFreq[rowId] ?? (rowId === 'appetite' ? day.rowFreq['feeding'] : undefined); // кратность убранной строки «Кормление»
  const all = f
    ? (Array.isArray(f.slots) && f.slots.length > 0
        ? [...new Set(f.slots.filter(i => Number.isInteger(i) && i >= 0 && i < SLOTS))].sort((a, b) => a - b)
        : slotsEvery(f.everyH, f.fromHour))
    : [];
  // После исхода плановые замеры не создаются (не будут просрочены).
  const c = day.closedAt ? new Date(day.closedAt).getTime() : null;
  return c == null ? all : all.filter(i => slotStart(day.date, i).getTime() < c);
}
export function rowFreqLabel(f: RowFreq | undefined): { full: string; short: string } {
  if (!f) return { full: 'кратность не задана', short: '' };
  if (Array.isArray(f.slots) && f.slots.length > 0) {
    const sorted = [...new Set(f.slots.filter(i => Number.isInteger(i) && i >= 0 && i < SLOTS))].sort((a, b) => a - b);
    if (sorted.length === 0) return { full: 'кратность не задана', short: '' };
    const every = f.everyH && f.fromHour != null ? slotsEvery(f.everyH, f.fromHour) : [];
    if (every.length === sorted.length && every.every((x, i) => x === sorted[i])) {
      return { full: `каждые ${f.everyH} ч с ${f.fromHour}:00`, short: ` · ${f.everyH} ч` };
    }
    return { full: `в ${sorted.map(hourLabel).join(', ')}`, short: ` · ${sorted.length}×` };
  }
  if (f.everyH) return { full: `каждые ${f.everyH} ч с ${f.fromHour}:00`, short: ` · ${f.everyH} ч` };
  return { full: 'кратность не задана', short: '' };
}
export interface Task { kind: 'rx' | 'mon'; rowId: string; slot: number }

/** Закрытая карта показывает состояние на момент исхода; прежние отметки и просрочки сохраняются. */
export const dayTime = (day: PatientDay, now: Date): Date => day.closedAt ? new Date(day.closedAt) : now;

export function stateOf(task: Task, day: PatientDay, rxs: Prescription[], events: MarkEvent[], now: Date, defaultWindow: number | null): CellState {
  now = dayTime(day, now);
  const marks = events.filter(e => e.kind === task.kind && e.rowId === task.rowId && e.slot === task.slot);
  let planned: boolean; let windowMin: number | null = defaultWindow;
  if (task.kind === 'rx') {
    const rx = rxs.find(r => r.id === task.rowId);
    planned = !!rx && rxSlots(rx, day.date, day.closedAt).includes(task.slot);
    if (rx?.windowMin) windowMin = rx.windowMin;
    if (rx?.awaitingDoctorConfirm) {
      const st = cellState({ planned, slotStart: slotStart(day.date, task.slot), windowMin, now, marks });
      if (st === 'done' || st === 'skipped') return st;
      return planned ? 'planned' : 'none';
    }
  } else planned = monSlots(day, task.rowId).includes(task.slot);
  return cellState({ planned, slotStart: slotStart(day.date, task.slot), windowMin, now, marks });
}

export function allTasks(day: PatientDay, rxs: Prescription[]): Task[] {
  const out: Task[] = [];
  for (let s = 0; s < SLOTS; s++) {
    for (const rx of rxs) if (!stoppedByDoctor(rx, day.closedAt) && rxSlots(rx, day.date, day.closedAt).includes(s)) out.push({ kind: 'rx', rowId: rx.id, slot: s });
    for (const r of MON_ROWS) if (monSlots(day, r.id).includes(s)) out.push({ kind: 'mon', rowId: r.id, slot: s });
  }
  return out;
}
export function overdueCount(day: PatientDay, rxs: Prescription[], events: MarkEvent[], now: Date, defaultWindow: number | null): number {
  return allTasks(day, rxs).filter(t => stateOf(t, day, rxs, events, now, defaultWindow) === 'overdue').length + overdueOrders(events, dayTime(day, now), defaultWindow).length;
}
/** Просрочки по видам: назначения и замеры. */
export function overdueSplit(day: PatientDay, rxs: Prescription[], events: MarkEvent[], now: Date, defaultWindow: number | null): { rx: number; mon: number; ord?: number } {
  const out: { rx: number; mon: number; ord?: number } = { rx: 0, mon: 0 };
  for (const t of allTasks(day, rxs)) if (stateOf(t, day, rxs, events, now, defaultWindow) === 'overdue') out[t.kind]++;
  // Разовые назначения (переоценка, анализы): ключ появляется только если они есть и просрочены.
  const ord = overdueOrders(events, dayTime(day, now), defaultWindow).length;
  if (ord) out.ord = ord;
  return out;
}
/** Следующее незакрытое назначение этого пациента в том же часе (проход по часу). */
export function nextRxInHour(after: Task, day: PatientDay, rxs: Prescription[], events: MarkEvent[], now: Date, defaultWindow: number | null): Task | null {
  const list = rxs.filter(r => !r.awaitingDoctorConfirm && !stoppedByDoctor(r, day.closedAt) && rxSlots(r, day.date, day.closedAt).includes(after.slot));
  const i = list.findIndex(r => r.id === after.rowId);
  for (const r of [...list.slice(i + 1), ...list.slice(0, Math.max(i, 0))]) {
    const t: Task = { kind: 'rx', rowId: r.id, slot: after.slot };
    const st = stateOf(t, day, rxs, events, now, defaultWindow);
    if (st !== 'done' && st !== 'skipped') return t;
  }
  return null;
}

export function plural(n: number, one: string, few: string, many: string): string {
  const m10 = n % 10, m100 = n % 100;
  return m10 === 1 && m100 !== 11 ? one : m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14) ? few : many;
}
/** «2 назначения · 5 замеров» (нулевые части не показываются). */
export function overdueText(s: { rx: number; mon: number; ord?: number }): string {
  const o = s.ord ?? 0;
  return [s.rx && `${s.rx} ${plural(s.rx, 'назначение', 'назначения', 'назначений')}`, s.mon && `${s.mon} ${plural(s.mon, 'замер', 'замера', 'замеров')}`, o && `${o} ${plural(o, 'разовое', 'разовых', 'разовых')}`].filter(Boolean).join(' · ');
}
