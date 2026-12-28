// Быстрые отметки со списка и обход: те же append-only события мониторинга, что и в листе суток.
import { activeOutcomeFor, addEvent, CLOSED_ERR, createNextDay, db, saveSingleMon, voidSingleMon, type MarkEvent, type Outcome, type Patient, type PatientDay } from './db';
import { countsByDay, sortDaysNewest } from '../core/audit';
import { dayKeyFor, slotIndexOf } from '../core/day';
import { clockNow } from '../core/clock';
import { currentOutcome, inCurrentEpisode } from '../core/outcome';
import { isPlannedPatient } from '../core/patientMeta';
import { wardOf, type BoardWardFilter } from '../core/ward';
import { isEmptyValue, type MonValue } from '../core/carry';
import { isPmNo, PM_YES, showPm } from '../core/lists';
import { formatUrineValue, parseUrine } from '../core/urine';
import { FEED_MON_ROW, FEED_OVERRIDE_NOTE, feedBanInSlot, feedBanLabel, withLegacyFeeding } from '../core/feeding';
import { MON_ROW_BY_ID } from '../core/rows';
import { painScoreError, painScoreText, quickPainAssessment } from '../core/pain';
import { scaleById } from '../core/scales';

export const QUICK_MARKS = [
  { id: 'urine', label: 'Пописал' },
  { id: 'stool', label: 'Стул' },
  { id: 'appetite', label: 'Поел' },
  { id: 'vomit', label: 'Рвота' },
] as const;
export type QuickMarkId = (typeof QUICK_MARKS)[number]['id'];

export class NeedsConfirm extends Error {
  constructor(message: string, public signature = '') { super(message); }
}

export function roundPatients<T extends { p: Patient }>(rows: readonly T[], ward: BoardWardFilter, outcomes: readonly Outcome[], days: readonly PatientDay[] = []): T[] {
  return rows.filter(({ p }) => !p.archivedAt && !isPlannedPatient(p)
    && !currentOutcome(outcomes.filter(o => o.patientId === p.id), days.filter(d => d.patientId === p.id))
    && (ward === 'all' || wardOf(p) === ward));
}

function latestCell(events: readonly MarkEvent[], kind: MarkEvent['kind'], rowId: string, slot: number): MarkEvent | undefined {
  let best: MarkEvent | undefined;
  for (const e of events) if (e.kind === kind && e.rowId === rowId && e.slot === slot && (!best || e.createdAt > best.createdAt)) best = e;
  return best;
}
const live = (e: MarkEvent | undefined): e is MarkEvent => !!e && e.status !== 'void' && !isEmptyValue(e.value);

/** Последние значения пациента, включая прошлые сутки, — только для подсказок в форме обхода. */
export function lastPatientValues(days: readonly PatientDay[], events: readonly MarkEvent[]): Record<string, MarkEvent> {
  const cells = new Map<string, MarkEvent>();
  for (const e of withLegacyFeeding(events)) {
    if (e.kind !== 'mon' && e.kind !== 'scale') continue;
    const k = e.patientDayId + '|' + e.kind + '|' + e.rowId + '|' + e.slot;
    const b = cells.get(k);
    if (!b || e.createdAt > b.createdAt) cells.set(k, e);
  }
  const dates = new Map(days.filter(d => !d.archivedAt).map(d => [d.id, d.date]));
  const out: Record<string, MarkEvent> = {};
  for (const e of cells.values()) {
    const date = dates.get(e.patientDayId);
    if (!date || !live(e)) continue;
    const k = e.kind === 'scale' ? 'scale:' + e.rowId : e.rowId;
    const b = out[k];
    if (!b) { out[k] = e; continue; }
    const bd = dates.get(b.patientDayId)!;
    if (date > bd || (date === bd && (e.slot > b.slot || (e.slot === b.slot && e.createdAt > b.createdAt)))) out[k] = e;
  }
  return out;
}

async function inTransaction<T>(fn: () => Promise<T>): Promise<T> {
  return db.transaction('rw', db.tables, fn);
}

async function patientEvents(patientId: string): Promise<MarkEvent[]> {
  const days = (await db.days.where('patientId').equals(patientId).toArray()).filter(d => !d.archivedAt);
  return db.events.where('patientDayId').anyOf(days.map(d => d.id)).toArray();
}

async function currentDay(patientId: string, at: Date) {
  const patient: Patient | undefined = await db.patients.get(patientId);
  if (!patient || patient.archivedAt || isPlannedPatient(patient)) throw new Error('Пациент не находится в стационаре');
  if (await activeOutcomeFor(patientId)) throw new Error(CLOSED_ERR);
  const key = dayKeyFor(at);
  const days = (await db.days.where('patientId').equals(patientId).toArray()).filter(d => !d.archivedAt);
  const all = await patientEvents(patientId);
  const sorted = sortDaysNewest(days, countsByDay(days, all, [], []));
  const day = sorted.find(d => d.date === key && inCurrentEpisode(d, days)) ?? sorted.find(d => d.date === key);
  const prev = sorted.find(d => d.date < key);
  if (day?.closedAt) throw new Error(CLOSED_ERR);
  if (!day && !prev) {
    const future = sorted.find(d => d.date > key);
    if (future) throw new Error('Лист откроется в 12:00');
    throw new Error('Нет листа текущих суток');
  }
  return { patient, day, prev, key, all };
}

async function ensureDay(c: Awaited<ReturnType<typeof currentDay>>): Promise<PatientDay> {
  return c.day ?? createNextDay(c.prev!, c.key);
}

// Сетка выбирает запись по createdAt: новая должна быть строго позже предыдущей, даже в ту же миллисекунду.
async function after(e: MarkEvent, prev: MarkEvent | undefined): Promise<MarkEvent> {
  if (!prev || e.createdAt > prev.createdAt) return e;
  const createdAt = new Date(Date.parse(prev.createdAt) + 1).toISOString();
  await db.events.update(e.id, { createdAt });
  return { ...e, createdAt };
}

function cellOf(all: MarkEvent[], dayId: string | undefined, rowId: string, slot: number): MarkEvent | undefined {
  if (!dayId) return undefined;
  const own = all.filter(e => e.patientDayId === dayId);
  const e = latestCell(own, 'mon', rowId, slot);
  if (rowId === FEED_MON_ROW && !live(e)) {
    const legacy = latestCell(own, 'mon', 'feeding', slot);
    if (live(legacy)) return legacy;
  }
  return e;
}

function positive(rowId: QuickMarkId, v: MonValue | null): boolean {
  if (typeof v !== 'string' || !v.trim()) return false;
  if (rowId === 'urine') {
    const u = parseUrine(v);
    return !!u && (u.kind === 'yes' || (u.kind === 'ml' && (u.ml ?? 0) > 0));
  }
  return !isPmNo(v);
}

/** Все действующие быстрые отметки текущего часа — по данным БД, а не по последнему нажатию. */
export function activeQuickMarks(days: readonly PatientDay[], events: readonly MarkEvent[], patientId: string, at: Date): Partial<Record<QuickMarkId, MarkEvent>> {
  const key = dayKeyFor(at);
  const slot = slotIndexOf(key, at);
  const out: Partial<Record<QuickMarkId, MarkEvent>> = {};
  if (slot == null) return out;
  const ownDays = days.filter(d => d.patientId === patientId && !d.archivedAt);
  const candidates = ownDays.filter(d => d.date === key);
  if (!candidates.length) return out;
  const ids = new Set(ownDays.map(d => d.id));
  const all = events.filter(e => ids.has(e.patientDayId));
  const cur = candidates.filter(d => inCurrentEpisode(d, ownDays));
  const pick = cur.length ? cur : candidates;
  const day = pick.length === 1 ? pick[0] : sortDaysNewest(pick, countsByDay(pick, all, [], []))[0];
  for (const q of QUICK_MARKS) {
    const e = cellOf(all, day.id, q.id, slot);
    if (live(e) && !e.carried && positive(q.id, e.value)) out[q.id] = e;
  }
  return out;
}

export interface QuickMarkResult { event: MarkEvent; previous?: MarkEvent; created: boolean }

export async function quickMark(patientId: string, rowId: QuickMarkId, author: string, feedOverride = false, at = clockNow()): Promise<QuickMarkResult> {
  if (!author.trim()) throw new Error('Выберите, кто отмечает');
  return inTransaction(async () => {
    const c = await currentDay(patientId, at);
    const slot = slotIndexOf(c.key, at)!;
    const existing = cellOf(c.all, c.day?.id, rowId, slot);
    if (live(existing) && !existing.carried && positive(rowId, existing.value)) return { event: existing, created: false };
    const ban = rowId === FEED_MON_ROW ? feedBanInSlot(c.all, c.key, slot) : null;
    if (ban && !feedOverride) throw new NeedsConfirm(feedBanLabel(ban, c.key) + '. Всё равно отметить кормление?');
    const day = await ensureDay(c);
    const previous = latestCell(c.all.filter(e => e.patientDayId === day.id), 'mon', rowId, slot);
    const value = rowId === 'urine' ? formatUrineValue({ kind: 'yes' }) : PM_YES;
    const note = [ban ? FEED_OVERRIDE_NOTE : '', live(existing) ? existing.note ?? '' : ''].filter(Boolean).join(' · ');
    const saved = await saveSingleMon({ day, rowId, slot, value, authorInitials: author, species: c.patient.species, time: at, note });
    const event = await after(saved, previous);
    return { event, previous: live(previous) ? previous : undefined, created: true };
  });
}

export async function undoQuickMark(mark: QuickMarkResult, author: string): Promise<void> {
  if (!author.trim()) throw new Error('Выберите, кто отмечает');
  if (!mark.created) return;
  await inTransaction(async () => {
    const e = mark.event;
    const events = await db.events.where('patientDayId').equals(e.patientDayId).toArray();
    const current = latestCell(events, 'mon', e.rowId, e.slot);
    if (current?.id !== e.id) throw new Error('Отметку уже изменили — проверьте её в карте');
    if (mark.previous) {
      const { id: _id, createdAt: _created, deviceId: _device, updatedAt: _updated, lateEntry: _late, ...rest } = mark.previous;
      const restored = await addEvent({ ...rest, authorInitials: author });
      await after(restored, e);
    } else {
      const v = await voidSingleMon(e.patientDayId, e.rowId, e.slot, author);
      await after(v, e);
    }
  });
}

export const ROUND_ROWS = ['temp', 'pulse', 'rr', 'bp', 'mucosa', 'urine', 'stool', 'appetite', 'vomit', 'glucose', 'catheter', 'qsofa'] as const;
export interface RoundInput {
  values: Record<string, MonValue | undefined>;
  pain?: { scaleId: string; score: string };
  feedOverride?: boolean;
  replaceConfirmed?: string;
}

const numeric = (s: string) => {
  const t = s.trim().replace(',', '.');
  return /^\d+(?:\.\d+)?$/.test(t) && Number.isFinite(Number(t)) && Number(t) > 0;
};

export function monText(v: MonValue | null | undefined): string {
  if (v == null) return '';
  if (typeof v === 'string') return showPm(v);
  return (v.sys || '—') + '/' + (v.dia || '—');
}

export async function saveRound(patientId: string, input: RoundInput, author: string, at = clockNow()): Promise<PatientDay> {
  if (!author.trim()) throw new Error('Выберите, кто отмечает');
  const entries: [string, MonValue][] = [];
  for (const id of ROUND_ROWS) {
    const raw = input.values[id];
    if (isEmptyValue(raw)) continue;
    const v = typeof raw === 'string' ? raw.trim() : raw!;
    const row = MON_ROW_BY_ID[id];
    if (id === 'qsofa') {
      if (typeof v !== 'string' || !/^[0-3]$/.test(v)) throw new Error('qSOFA: выберите балл от 0 до 3');
    } else if (row.kind === 'num' && (typeof v !== 'string' || !numeric(v))) throw new Error(row.label + ': введите число больше 0');
    if (row.kind === 'bp' && (typeof v !== 'object' || [v.sys, v.dia, v.map].some(x => x.trim() !== '' && !numeric(x)))) throw new Error('АД: введите числа больше 0');
    if (id === 'urine' && (typeof v !== 'string' || !parseUrine(v))) throw new Error('Моча: введите объём в мл или выберите «было» / «не было»');
    entries.push([id, id === 'urine' && typeof v === 'string' ? formatUrineValue(parseUrine(v)!) : v]);
  }
  const painRaw = input.pain?.score.trim() ?? '';
  const scale = input.pain ? scaleById(input.pain.scaleId) : undefined;
  if (painRaw) {
    const err = painScoreError(scale, painRaw);
    if (err) throw new Error(err);
  }
  if (!entries.length && !painRaw) throw new Error('Заполните хотя бы одно поле или нажмите «Пропустить»');

  return inTransaction(async () => {
    const c = await currentDay(patientId, at);
    const slot = slotIndexOf(c.key, at)!;
    const own = c.all.filter(e => e.patientDayId === c.day?.id);
    const writes = entries.filter(([id, v]) => {
      const cur = cellOf(c.all, c.day?.id, id, slot);
      return !(live(cur) && !cur.carried && JSON.stringify(cur.value) === JSON.stringify(v));
    });
    const appetite = writes.find(([id]) => id === FEED_MON_ROW);
    const ban = appetite && typeof appetite[1] === 'string' && !isPmNo(appetite[1]) ? feedBanInSlot(c.all, c.key, slot) : null;
    const painPrev = painRaw && scale ? latestCell(own, 'scale', scale.id, slot) : undefined;

    const conflicts: { id: string; text: string }[] = [];
    for (const [id, v] of writes) {
      const cur = cellOf(c.all, c.day?.id, id, slot);
      if (live(cur) && !cur.carried) conflicts.push({ id: cur.id, text: MON_ROW_BY_ID[id].label + ': ' + monText(cur.value) + ' → ' + monText(v) });
    }
    if (live(painPrev) && scale && painPrev.scale?.total !== Number(painRaw)) {
      conflicts.push({ id: painPrev.id, text: 'Боль: ' + monText(painPrev.value) + ' → ' + painScoreText(scale.id, Number(painRaw), scale.totalMax) });
    }
    const signature = conflicts.map(x => x.id).join(',');
    const messages: string[] = [];
    if (conflicts.length && input.replaceConfirmed !== signature) messages.push('В этом часу уже записано: ' + conflicts.map(x => x.text).join('; ') + '.');
    if (ban && !input.feedOverride) messages.push(feedBanLabel(ban, c.key) + '.');
    if (messages.length) throw new NeedsConfirm(messages.join(' '), signature);
    if (!writes.length && !painRaw) return c.day!;

    const day = await ensureDay(c);
    for (const [id, v] of writes) {
      const cur = cellOf(c.all, day.id, id, slot);
      const prev = latestCell(own, 'mon', id, slot);
      const note = [...new Set([ban && id === FEED_MON_ROW ? FEED_OVERRIDE_NOTE : '', live(cur) ? cur.note ?? '' : ''].filter(Boolean))].join(' · ');
      const saved = await saveSingleMon({ day, rowId: id, slot, value: v, authorInitials: author, species: c.patient.species, time: at, note });
      await after(saved, prev);
    }
    if (painRaw && scale && !(live(painPrev) && painPrev.scale?.total === Number(painRaw))) {
      const total = Number(painRaw);
      const saved = await addEvent({ patientDayId: day.id, kind: 'scale', rowId: scale.id, slot, time: at.toISOString(), value: painScoreText(scale.id, total, scale.totalMax), status: 'done', authorInitials: author, scale: quickPainAssessment(scale, total) });
      await after(saved, painPrev);
    }
    return day;
  });
}
