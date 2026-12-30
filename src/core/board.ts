import { futureWarningFor } from './futureTime';
// Доска отделения и сводка передачи смены. Пороги и длительность смены не задаём:
// окно «скоро» — 2 часа; просрочки и пропуски — по текущему листу суток (12:00–11:00).
import { noteLine, statusNotes } from './statusNotes';
import type { MarkEvent, Patient, PatientDay, Prescription } from '../db/db';
import { dayTime, monSlots, overdueSplit, rxSlots, stateOf } from './compute';
import { hm, liveOrders, orderTypeOf, overdueOrders } from './orders';
import { courseCounterText, startDateOf } from './course';
import { hhmm, slotStart } from './day';
import { rxParts } from './lists';
import { MON_ROWS } from './rows';
import { PAIN_SCALE_IDS, scaleById } from './scales';
import { severityLabel, severityOf, severityRank, type Severity } from './severity';
import { feedBanAt, feedBanLabel } from './feeding';
import { wardOf, type WardId } from './ward';
import { isPlannedPatient } from './patientMeta';
import { activeCatheters, catheterLine, type CatheterView } from './catheter';

export const SOON_HOURS = 2;

export interface SoonRx { drug: string; time: string; at: number }
export interface PainMark { time: string; at: number; author: string; text: string }
export interface ShiftItem { label: string; time: string; author?: string }

export interface BoardPatient {
  patientId: string;
  dayId: string;
  name: string;
  species: string;
  severity: Severity;
  severityText: string;
  problems: string;
  dayDate: string;
  isToday: boolean;
  overdue: number;
  overdueRx: number;
  overdueMon: number;
  soon: SoonRx | null;
  pain: PainMark | null;
  rxs: { id: string; line: string; course: string; cancelled: boolean }[];
  skipped: ShiftItem[];
  overdueList: ShiftItem[];
  handoverNote: string;
  futureWarning?: string;
  /** Лента заметок по состоянию за эти сутки, строки «ЧЧ:ММ · смена · ИН · текст». */
  notes: string[];
  /** Палата для доски. Пусто — вид не кошка и не собака, и палату не назначили. */
  ward: WardId | '';
  /** Стоящие катетеры одной строкой: «Катетер 22G · лев. передняя · 15.12 · 2-е сутки». */
  catheter: string;
  /** Действующий запрет на кормление: «Не кормить с 20:00». Пусто — запрета нет. */
  feedBan: string;
  /** Пациент запланирован и ещё не поступил в ОРИТ. */
  planned?: boolean;
}

export function soonRx(
  day: PatientDay,
  rxs: readonly Prescription[],
  events: readonly MarkEvent[],
  now: Date,
  defaultWindow: number | null,
  aheadH = SOON_HOURS,
): SoonRx | null {
  const from = now.getTime();
  const to = from + aheadH * 3600000;
  let best: SoonRx | null = null;
  for (const rx of rxs) {
    if (rx.cancelledAt) continue;
    for (const slot of rxSlots(rx, day.date, day.closedAt)) {
      const st = stateOf({ kind: 'rx', rowId: rx.id, slot }, day, rxs as Prescription[], events as MarkEvent[], now, defaultWindow);
      if (st === 'done' || st === 'skipped' || st === 'overdue' || st === 'none') continue;
      const start = slotStart(day.date, slot);
      const at = start.getTime();
      // due — текущий час, ещё не просрочено; planned — только в окне следующих часов.
      if (st === 'planned' && (at < from || at > to)) continue;
      if (st === 'due' && at > to) continue;
      if (!best || at < best.at) best = { drug: rx.drug, time: hhmm(start), at };
    }
  }
  return best;
}

export function lastPain(events: readonly MarkEvent[]): PainMark | null {
  const list = events.filter(e => e.kind === 'scale' && e.status !== 'void' && e.scale && (PAIN_SCALE_IDS as readonly string[]).includes(e.scale.scaleId));
  if (!list.length) return null;
  list.sort((a, b) => b.time.localeCompare(a.time) || b.createdAt.localeCompare(a.createdAt));
  const e = list[0];
  const id = e.scale!.scaleId;
  const short = id.startsWith('csu_') ? 'CSU' : id === 'feline_grimace_scale' ? 'FGS' : (scaleById(id)?.name_ru || id);
  const tot = e.scale!.total != null ? `${e.scale!.total}${e.scale!.totalMax != null ? '/' + e.scale!.totalMax : ''}` : '';
  const text = [short, tot].filter(Boolean).join(' ');
  return { time: hhmm(e.time), at: new Date(e.time).getTime(), author: e.authorInitials, text };
}

export function skippedOnDay(rxs: readonly Prescription[], events: readonly MarkEvent[]): ShiftItem[] {
  const byId = new Map(rxs.map(r => [r.id, r]));
  const mon = Object.fromEntries(MON_ROWS.map(r => [r.id, r.label]));
  const base = events
    .filter(e => e.status === 'skipped' && (e.kind === 'rx' || e.kind === 'mon'))
    .slice()
    .sort((a, b) => a.time.localeCompare(b.time) || a.createdAt.localeCompare(b.createdAt))
    .map(e => ({
      label: e.kind === 'rx' ? (byId.get(e.rowId)?.drug || 'Назначение') : (mon[e.rowId] || e.rowId),
      time: hhmm(e.time),
      author: e.authorInitials,
    }));
  // Разовые назначения, отмеченные «не выполнено» (причина — в окне назначения).
  const ord = liveOrders(events).filter(o => o.status === 'skipped').map(o => ({ label: orderTypeOf(o.type).label, time: hm(o.plannedAt), author: o.closedBy ?? '' }));
  return [...base, ...ord];
}

export function overdueListOf(
  day: PatientDay,
  rxs: readonly Prescription[],
  events: readonly MarkEvent[],
  now: Date,
  defaultWindow: number | null,
): ShiftItem[] {
  const out: ShiftItem[] = [];
  for (const rx of rxs) {
    if (rx.cancelledAt) continue;
    for (const slot of rxSlots(rx, day.date, day.closedAt)) {
      const st = stateOf({ kind: 'rx', rowId: rx.id, slot }, day, rxs as Prescription[], events as MarkEvent[], now, defaultWindow);
      if (st === 'overdue') out.push({ label: rx.drug, time: hhmm(slotStart(day.date, slot)) });
    }
  }
  for (const row of MON_ROWS) {
    for (const slot of monSlots(day, row.id)) {
      const st = stateOf({ kind: 'mon', rowId: row.id, slot }, day, rxs as Prescription[], events as MarkEvent[], now, defaultWindow);
      if (st === 'overdue') out.push({ label: row.label, time: hhmm(slotStart(day.date, slot)) });
    }
  }
  for (const o of overdueOrders(events, dayTime(day, now), defaultWindow)) out.push({ label: orderTypeOf(o.type).label, time: hm(o.plannedAt) });
  return out;
}

export function buildBoardPatient(input: {
  patient: Patient;
  day: PatientDay;
  rxs: Prescription[];
  events: MarkEvent[];
  now: Date;
  today: string;
  defaultWindow: number | null;
  /** Катетеры пациента (все сутки). */
  catheters?: CatheterView[];
  /** События запрета на кормление всех суток пациента. Без них — только события этих суток. */
  feedEvents?: MarkEvent[];
}): BoardPatient {
  const { patient, day, rxs, events, now, today, defaultWindow } = input;
  const planned = isPlannedPatient(patient);
  const od = planned ? { rx: 0, mon: 0, ord: 0 } : overdueSplit(day, rxs, events, now, defaultWindow);
  const sev = severityOf(day);
  return {
    patientId: patient.id,
    dayId: day.id,
    name: patient.name?.trim() || 'Без клички',
    species: patient.species || '',
    severity: sev,
    severityText: severityLabel(sev),
    problems: day.problems || '',
    dayDate: day.date,
    isToday: day.date === today,
    overdue: od.rx + od.mon + (od.ord ?? 0),
    overdueRx: od.rx,
    overdueMon: od.mon,
    soon: planned ? null : soonRx(day, rxs, events, now, defaultWindow),
    pain: lastPain(events),
    feedBan: (() => { const b = planned ? null : feedBanAt(input.feedEvents ?? events, now); return b ? feedBanLabel(b, day.date) : ''; })(),
    rxs: rxs.map(r => ({
      id: r.id,
      line: [r.drug, rxParts(r).map(p => p.text).filter(t => t && t !== '—').join(' · ')].filter(Boolean).join(' · '),
      course: courseCounterText(r, day.date, startDateOf(r, day.date)),
      cancelled: !!r.cancelledAt,
    })),
    skipped: skippedOnDay(rxs, events),
    overdueList: planned ? [] : overdueListOf(day, rxs, events, now, defaultWindow),
    handoverNote: day.handoverNote ?? '',
    futureWarning: futureWarningFor(rxs, events.filter(e => e.patientDayId === day.id), now.getTime()),
    notes: statusNotes(events.filter(e => e.patientDayId === day.id)).map(noteLine),
    ward: wardOf(patient),
    catheter: activeCatheters(input.catheters ?? [], now).map(c => catheterLine(c, now)).join('; '),
    ...(planned ? { planned: true } : {}),
  };
}

export function overduePhrase(list: ShiftItem[]): string {
  if (!list.length) return '';
  const first = `${list[0].label} ${list[0].time}`;
  return list.length === 1 ? `Просрочено: ${first}` : `Просрочено: ${first} +${list.length - 1}`;
}

export function sortBoard(rows: BoardPatient[]): BoardPatient[] {
  return rows.slice().sort((a, b) => {
    if (!!a.planned !== !!b.planned) return a.planned ? 1 : -1;
    if (b.overdue !== a.overdue) return b.overdue - a.overdue;
    const r = severityRank(a.severity) - severityRank(b.severity);
    if (r) return r;
    if (a.soon && b.soon && a.soon.at !== b.soon.at) return a.soon.at - b.soon.at;
    if (!!a.soon !== !!b.soon) return a.soon ? -1 : 1;
    return a.name.localeCompare(b.name, 'ru');
  });
}

export function ownerKeysInBoard(row: BoardPatient): string[] {
  const blob = JSON.stringify(row).toLowerCase();
  return ['телефон', 'phone', 'address', 'адрес', 'email', 'согласие владельца'].filter(k => blob.includes(k));
}
