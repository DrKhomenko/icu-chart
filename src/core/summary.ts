import { blockedForBilling, futureTimeText } from './futureTime';
// Компактная сводка суток пациента. Кратность берётся только из справочника клиники.
import type { InfEvent, MarkEvent, PatientDay, Prescription } from '../db/db';
import approved from '../reference/approved-2026-12-22-v2.json';
import { isEmptyValue } from './carry';
import { dayTime, rxSlots, stateOf } from './compute';
import { dayKeyFor, dayStart, hhmm, slotStart } from './day';
import { NAME_VARIANTS, normalizeDrugName, TRADE_SYNONYMS } from './formulary';
import { formatProcMl, isProcedure, procTotalMl } from './procedures';
import { DEFAULT_FREQS, freqByLabel, freqMaxSlots, type Freq } from './freq';
import { buildInfusions, overlapsDay, rateText } from './infusion';
import { analyzerLabel } from './lab';
import { rxParts, showPm } from './lists';
import { hm, liveOrders, orderState, orderTypeOf, type OrderView } from './orders';
import { painBySlot, painScoreText } from './pain';
import type { Drug } from './reference';
import { MON_ROW_BY_ID } from './rows';
import type { CellState } from './state';
import { isFixedMlUnit, isTabletUnit } from './tablets';
import { doseUnitOf, rxVolume } from './volume';
import { urineCellDisplay } from './urine';

export function orderLabel(o: OrderView): string {
  const t = orderTypeOf(o.type);
  return o.note.trim() ? (o.type === 'labs' ? o.note.trim() : t.label + ' · ' + o.note.trim()) : t.rowLabel;
}

/** Невыполненные анализы и заборы крови текущих суток. */
export function pendingLabs(day: PatientDay, events: readonly MarkEvent[], now: Date, closed = false): OrderView[] {
  if (closed || day.closedAt || day.archivedAt || day.date !== dayKeyFor(now)) return [];
  return liveOrders(events.filter(e => e.patientDayId === day.id)).filter(o => o.type === 'labs' && o.status === 'open');
}

export function labsBadgeText(labs: readonly OrderView[]): string {
  return 'Анализы: ' + labs.map(o => (o.note.trim() || 'забор') + ' ' + hm(o.plannedAt)).join(', ');
}

type RefDrug = Drug & { reviewQuestion?: string };
const APPROVED = approved.drugs as RefDrug[];

function namesOf(d: Drug): string[] { return [d.name, ...(d.synonyms ?? [])].map(normalizeDrugName).filter(Boolean); }

function findDrugs(rx: Prescription, catalog: readonly Drug[]): Drug[] {
  const n = normalizeDrugName(rx.drug);
  if (!n) return [];
  const exact = catalog.filter(d => namesOf(d).includes(n));
  if (exact.length) return exact;
  const aliases = [n];
  if (NAME_VARIANTS[n]) aliases.push(normalizeDrugName(NAME_VARIANTS[n]));
  for (const [trade, official] of Object.entries(TRADE_SYNONYMS)) if (normalizeDrugName(trade) === n) aliases.push(normalizeDrugName(official));
  const sep = (s: string, i: number) => /^[\s,(\/—-]/.test(s.slice(i));
  const matches = catalog.filter(d => namesOf(d).some(o => aliases.some(a =>
    a === o || (a.startsWith(o) && sep(a, o.length)) || (a.length >= 4 && o.startsWith(a) && sep(o, a.length)))));
  const conc = rx.concentration.trim().replace(',', '.');
  const same = matches.filter(d => !conc || !d.concentration.trim() ||
    (d.concentration.trim().replace(',', '.') === conc && (!rx.concUnit || !d.concUnit || d.concUnit === rx.concUnit)));
  return same.length ? same : matches;
}

/** Максимальная кратность из записи справочника; null — в справочнике нет числовой кратности. */
function frequencyOf(text: string, freqs: readonly Freq[]): number | null {
  let max: number | null = null;
  for (const raw of text.split(/;|\s+или\s+/)) {
    const token = raw.trim().replace(/\s*\(.*\)\s*$/, '').trim();
    if (!token) continue;
    const f = freqByLabel(freqs, token) ?? freqByLabel(DEFAULT_FREQS, token);
    if (f?.kind === 'cri') continue;
    if (f?.kind === 'prn') return null;
    let n = f ? freqMaxSlots(f) : null;
    if (f && f.perDay == null && f.intervalH && f.intervalH > 24) n = 1;
    if (n == null) {
      const m = token.match(/^(\d+)\s*(?:раз(?:а)?|р)\s*(?:\/|в)\s*сут/i);
      if (m) n = Number(m[1]);
    }
    // Нераспознанную запись справочника не трактуем как норму.
    if (n == null || !Number.isFinite(n) || n <= 0) return null;
    max = Math.max(max ?? 0, n);
  }
  return max;
}

function drugFrequency(d: RefDrug, freqs: readonly Freq[]): number | null {
  const notes = [...(d.note ?? '').matchAll(/Кратность:\s*([^.]+)/g)];
  if (notes.length) {
    const values = notes.map(m => frequencyOf(m[1], freqs));
    if (values.some(v => v == null)) return null;
    return Math.max(...(values as number[]));
  }
  // Импорт справочника не сохраняет reviewQuestion: для Марфлоксина кратность осталась только во встроенном файле клиники.
  const q = d.reviewQuestion ?? APPROVED.find(a => normalizeDrugName(a.name) === normalizeDrugName(d.name))?.reviewQuestion ?? '';
  return /^(?:SID|BID|TID|QID|q\d+h|\d+\s*(?:раз(?:а)?|р)\s*(?:\/|в)\s*сут)/i.test(q.trim()) ? frequencyOf(q, freqs) : null;
}

export function rxDose(rx: Prescription, drugs: readonly Drug[] = [], weightKg: number | null = null): string {
  const drug = drugs.find(d => d.name.toLowerCase() === rx.drug.trim().toLowerCase());
  let dose = rxParts(rx)[0].text;
  if (!isTabletUnit(rx.concUnit) && !isFixedMlUnit(rx.concUnit) && rx.doseMgKg.trim()) {
    dose = (rx.doseMgKg.trim() + ' ' + doseUnitOf(rx, drug)).trim();
  }
  const vol = rxVolume(rx, weightKg, drug);
  return vol?.ok && !isFixedMlUnit(rx.concUnit) ? dose + ' (' + vol.text + ')' : dose;
}

export interface SummarySlot { slot: number; time: string; state: CellState; actual?: string; future?: string }
export interface SummaryRx {
  rx: Prescription; dose: string; frequency: string; slots: SummarySlot[];
  refPerDay: number | null; checkFrequency: boolean;
}
export interface SummaryLab { key: string; time: string; label: string; state: CellState; actual?: string; orderId?: string; slot: number }

function latestCells(events: readonly MarkEvent[], kind: MarkEvent['kind']): MarkEvent[] {
  const m = new Map<string, MarkEvent>();
  for (const e of events) if (e.kind === kind) {
    const k = e.rowId + '|' + e.slot;
    const b = m.get(k);
    if (!b || e.createdAt > b.createdAt) m.set(k, e);
  }
  return [...m.values()].filter(e => e.status !== 'void');
}

export function buildSummary(input: {
  day: PatientDay; rxs: Prescription[]; events: MarkEvent[]; infEvents: InfEvent[];
  drugs: readonly Drug[]; freqs?: readonly Freq[]; weightKg?: number | null; now: Date; win: number | null;
}) {
  const { day, rxs, now, win } = input;
  const events = input.events.filter(e => e.patientDayId === day.id);
  const catalog = input.drugs.length ? input.drugs : APPROVED;
  const freqs = input.freqs?.length ? input.freqs : DEFAULT_FREQS;
  const active = rxs.filter(r => !r.cancelledAt);

  const entries = active.map(rx => {
    const planned = [...new Set(rxSlots(rx, day.date, day.closedAt))];
    const extra = events.filter(e => e.kind === 'rx' && e.rowId === rx.id && !planned.includes(e.slot)).map(e => e.slot);
    const slots: SummarySlot[] = [];
    for (const slot of [...new Set([...planned, ...extra])].sort((a, b) => a - b)) {
      const state = stateOf({ kind: 'rx', rowId: rx.id, slot }, day, rxs, events, now, win);
      if (state === 'none') continue;
      const marks = events.filter(e => e.kind === 'rx' && e.rowId === rx.id && e.slot === slot).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
      if (state === 'done' && marks[0] && blockedForBilling(marks[0], events, now.getTime()))
        slots.push({ slot, time: hhmm(slotStart(day.date, slot)), state: 'none', future: futureTimeText(marks[0], now.getTime()).replace('время в будущем', 'время в будущем, не подтверждено') });
      else slots.push({ slot, time: hhmm(slotStart(day.date, slot)), state, ...(state === 'done' && marks[0] ? { actual: hhmm(marks[0].time) } : {}) });
    }
    const count = planned.length;
    const frequency = rx.freqKind === 'prn' ? 'по требованию' : rx.freqKind === 'cri' ? 'CRI'
      : count ? count + ' р/сут' : (rx.frequency || 'кратность не задана');
    return { rx, planned, slots, frequency, matched: isProcedure(rx) ? [] : findDrugs(rx, catalog) };
  });

  const meds: SummaryRx[] = entries.map(({ rx, slots, frequency, matched }) => {
    const limits = matched.map(d => drugFrequency(d, freqs));
    const refPerDay = limits.length && limits.every(v => v != null) ? Math.max(...(limits as number[])) : null;
    // Один и тот же препарат в нескольких назначениях суммируется.
    const same = entries.filter(e => e.rx.id === rx.id ||
      e.matched.some(d => matched.includes(d)) ||
      normalizeDrugName(e.rx.drug) === normalizeDrugName(rx.drug));
    const total = same.reduce((sum, e) => {
      const given = e.slots.filter(s => s.state === 'done' && !e.planned.includes(s.slot)).length;
      const f = freqByLabel(freqs, e.rx.frequency ?? '');
      const declared = e.rx.freqKind !== 'prn' && e.rx.freqKind !== 'cri' && f && (f.kind === 'timed' || f.kind === 'once') ? (freqMaxSlots(f) ?? 0) : 0;
      return sum + Math.max(e.planned.length, declared) + given;
    }, 0);
    const checkFrequency = !isProcedure(rx) && refPerDay != null && rx.freqKind !== 'cri' && total > refPerDay;
    const procMl = isProcedure(rx) && rx.trackVolume ? procTotalMl(rx.id, events) : 0;
    const dose = isProcedure(rx) ? [rx.route, procMl > 0 ? `всего ${formatProcMl(procMl)}` : ''].filter(Boolean).join(' · ') : rxDose(rx, input.drugs, input.weightKg);
    return { rx, dose, frequency, slots, refPerDay, checkFrequency };
  });

  const from = dayStart(day.date).getTime(), to = from + 24 * 3600000;
  // Состояние инфузии на конец просматриваемых суток, если открыт прошлый лист.
  const infusions = buildInfusions(input.infEvents.filter(e => new Date(e.time).getTime() < to))
    .filter(v => overlapsDay(v, from, to))
    .map(v => {
      const cur = v.current ?? v.lastRunning ?? v.segments[v.segments.length - 1];
      const status: 'stopped' | 'paused' | 'active' = v.stoppedMs != null ? 'stopped' : v.pausedMs != null ? 'paused' : 'active';
      const text = status === 'stopped' ? 'остановлена ' + hhmm(new Date(v.stoppedMs!))
        : status === 'paused' ? 'пауза с ' + hhmm(new Date(v.pausedMs!))
        : rateText(cur);
      return { id: v.infusionId, solution: cur.solution, additives: cur.additives, status, text, start: hhmm(new Date(v.firstMs)) };
    });
  const legacy = day.infusion;
  if (legacy && (legacy.solution || legacy.rate || legacy.additives)) {
    infusions.push({ id: '', solution: legacy.solution || '—', additives: legacy.additives, status: 'active', text: legacy.rate ? (legacy.rate + ' ' + (legacy.rateUnit ?? '')).trim() : 'скорость не указана', start: '' });
  }

  const labs: SummaryLab[] = liveOrders(events).filter(o => o.type === 'labs').map(o => ({
    key: 'o:' + o.id, time: hm(o.plannedAt), label: orderLabel(o), state: orderState(o, dayTime(day, now), win),
    ...(o.doneAt ? { actual: hm(o.doneAt) } : {}), orderId: o.id, slot: o.slot,
  }));
  for (const e of latestCells(events, 'lab')) {
    if (e.status !== 'done') continue;
    const panels = Array.isArray(e.labs) ? e.labs : [];
    const label = panels.length ? panels.map(p => analyzerLabel(p.analyzer)).join(', ') : String(e.value ?? '');
    if (!label.trim()) continue;
    labs.push({ key: 'l:' + e.id, time: hhmm(e.time), label: 'Результат: ' + label, state: 'done', slot: e.slot });
  }
  labs.sort((a, b) => a.slot - b.slot || a.time.localeCompare(b.time));

  const mon = latestCells(events, 'mon');
  const latest = (list: MarkEvent[]) => [...list].sort((a, b) => new Date(b.time).getTime() - new Date(a.time).getTime() || b.createdAt.localeCompare(a.createdAt))[0];
  const vitals: { id: string; label: string; value: string; time: string }[] = [];
  const addMon = (id: string, label: string) => {
    const row = MON_ROW_BY_ID[id];
    const candidates = mon.filter(e => e.rowId === id && e.status === 'done' && !isEmptyValue(e.value));
    // Перенесённое значение не выдаём за новый замер.
    const e = latest(candidates.filter(x => !x.carried)) ?? latest(candidates);
    if (!e) { vitals.push({ id, label, value: '—', time: '' }); return; }
    const v = e.value!;
    let value: string;
    if (typeof v !== 'string') value = (v.sys || '—') + '/' + (v.dia || '—') + (v.map ? ' (МАД ' + v.map + ')' : '');
    else if (id === 'urine') value = showPm(urineCellDisplay(v).main);
    else if (row.kind === 'pm') value = showPm(v);
    else value = v.replace('.', ',');
    vitals.push({ id, label, value: value + (row.unit ? ' ' + row.unit : '') + (e.carried ? ' (перенесено)' : ''), time: hhmm(e.time) });
  };
  addMon('temp', 'Т'); addMon('pulse', 'ЧСС'); addMon('rr', 'ЧДД'); addMon('bp', 'АД');
  const pain = latest([...painBySlot(events).values()]);
  vitals.push(pain?.scale
    ? { id: 'pain', label: 'Боль', value: painScoreText(pain.scale.scaleId, pain.scale.total, pain.scale.totalMax), time: hhmm(pain.time) }
    : { id: 'pain', label: 'Боль', value: '—', time: '' });
  addMon('urine', 'Моча'); addMon('stool', 'Стул'); addMon('appetite', 'Аппетит'); addMon('vomit', 'Рвота');
  addMon('glucose', 'Глюкоза'); addMon('catheter', 'Катетер'); addMon('qsofa', 'qSOFA');

  return { meds, infusions, labs, vitals };
}
