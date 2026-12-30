// «План по часам»: незакрытые назначения, замеры и разовые назначения всех активных пациентов на текущих сутках.
import type { MarkEvent, Outcome, Patient, PatientDay, Prescription } from '../db/db';
import { rxsOnDay } from '../db/courseApply';
import { withLegacyFeeding } from './feeding';
import { currentOutcome } from './outcome';
import { isPlannedPatient } from './patientMeta';
import type { Drug } from './reference';
import { orderLabel, rxDose } from './summary';
import { NO_WARD_TEXT, wardLabel, wardOf, type BoardWardFilter, type WardId } from './ward';
import { monSlots, rxSlots, stateOf } from './compute';
import { hm, isInfRateOrder, infRateMarkerText, liveOrders, orderState, orderTypeOf } from './orders';
import { dayKeyFor, hhmm, hourLabel, slotIndexOf, slotStart } from './day';
import { MON_ROWS } from './rows';

export interface PlanItem {
  key: string;
  kind: 'rx' | 'mon' | 'order';
  dayId: string;
  rowId: string;
  slot: number;
  label: string;
  patient: string;
  time: string;
  overdue: boolean;
  /** Перенесено «ждать врача»: выполнять нельзя до подтверждения. */
  wait: boolean;
}

export function planItems(day: PatientDay, patient: string, rxs: Prescription[], events: MarkEvent[], now: Date, win: number | null): PlanItem[] {
  const out: PlanItem[] = [];
  const open = (st: string) => st === 'planned' || st === 'due' || st === 'overdue';
  const base = { dayId: day.id, patient };
  for (const rx of rxs) {
    if (rx.cancelledAt) continue;
    for (const slot of rxSlots(rx, day.date, day.closedAt)) {
      const st = stateOf({ kind: 'rx', rowId: rx.id, slot }, day, rxs, events, now, win);
      if (open(st)) out.push({ ...base, key: `rx:${day.id}:${rx.id}:${slot}`, kind: 'rx', rowId: rx.id, slot, label: [rx.drug, rx.doseMgKg && `${rx.doseMgKg} мг/кг`].filter(Boolean).join(' '), time: hhmm(slotStart(day.date, slot)), overdue: st === 'overdue', wait: !!rx.awaitingDoctorConfirm });
    }
  }
  for (const row of MON_ROWS) {
    for (const slot of monSlots(day, row.id)) {
      const st = stateOf({ kind: 'mon', rowId: row.id, slot }, day, rxs, events, now, win);
      if (open(st)) out.push({ ...base, key: `mon:${day.id}:${row.id}:${slot}`, kind: 'mon', rowId: row.id, slot, label: row.label, time: hhmm(slotStart(day.date, slot)), overdue: st === 'overdue', wait: false });
    }
  }
  for (const o of liveOrders(events)) {
    if (o.status !== 'open') continue;
    const st = orderState(o, now, win);
    if (!open(st)) continue;
    const label = isInfRateOrder(o) ? `ИПС ${infRateMarkerText(o)}` : orderTypeOf(o.type).label;
    out.push({ ...base, key: `ord:${day.id}:${o.id}`, kind: 'order', rowId: o.id, slot: o.slot, label, time: hm(o.plannedAt), overdue: st === 'overdue', wait: false });
  }
  return out;
}

/** Просрочено сверху, остальное — по часам суток (слот 0 = 12:00 … 23 = 11:00). */
export function groupPlan(items: PlanItem[]): { overdue: PlanItem[]; hours: { slot: number; time: string; items: PlanItem[] }[] } {
  const sorted = [...items].sort((a, b) => a.slot - b.slot || a.time.localeCompare(b.time) || a.patient.localeCompare(b.patient));
  const hours: { slot: number; time: string; items: PlanItem[] }[] = [];
  for (const it of sorted) {
    if (it.overdue) continue;
    let h = hours.at(-1);
    if (!h || h.slot !== it.slot) hours.push(h = { slot: it.slot, time: hourLabel(it.slot).padStart(2, '0') + ':00', items: [] });
    h.items.push(it);
  }
  return { overdue: sorted.filter(i => i.overdue), hours };
}

export type PlanType = 'all' | 'drugs' | 'labs' | 'reassess';
export interface ShiftPlanItem extends PlanItem {
  type: Exclude<PlanType, 'all'> | 'other';
  ward: WardId | '';
  location: string;
  infusionId?: string;
}

/** Незакрытые задачи всех активных пациентов текущих суток. */
export function shiftPlanItems(
  data: { patients: Patient[]; days: PatientDay[]; rxs: Prescription[]; events: MarkEvent[]; outcomes: Outcome[] },
  now: Date, win: number | null, drugs: readonly Drug[] = [],
): { items: ShiftPlanItem[]; contexts: Map<string, { day: PatientDay; rxs: Prescription[]; events: MarkEvent[]; species: string; weightKg: number | null }> } {
  const today = dayKeyFor(now);
  const items: ShiftPlanItem[] = [];
  const contexts = new Map<string, { day: PatientDay; rxs: Prescription[]; events: MarkEvent[]; species: string; weightKg: number | null }>();
  const byDay = new Map<string, MarkEvent[]>();
  for (const e of data.events) { const l = byDay.get(e.patientDayId); if (l) l.push(e); else byDay.set(e.patientDayId, [e]); }
  for (const p of data.patients) {
    if (p.archivedAt || isPlannedPatient(p) || currentOutcome(data.outcomes.filter(o => o.patientId === p.id), data.days.filter(d => d.patientId === p.id))) continue;
    const day = data.days.filter(d => d.patientId === p.id && d.date === today && !d.closedAt && !d.archivedAt).sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
    if (!day) continue;
    const events = withLegacyFeeding(byDay.get(day.id) ?? []);
    const rxs = rxsOnDay(day, data.rxs, data.days);
    const w = events.filter(e => e.kind === 'weight' && e.status !== 'void').sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
    const weightKg = w ? Number(w.value) : null;
    contexts.set(day.id, { day, rxs, events, species: p.species, weightKg });
    const ward = wardOf(p);
    const location = [wardLabel(ward) || NO_WARD_TEXT, p.code].filter(Boolean).join(' · ');
    const orders = new Map(liveOrders(events).map(o => [o.id, o]));
    for (const it of planItems(day, p.name || 'Без клички', rxs, events, now, win)) {
      let type: ShiftPlanItem['type'] = 'other';
      let label = it.label;
      let infusionId: string | undefined;
      if (it.kind === 'rx') {
        const rx = rxs.find(r => r.id === it.rowId)!;
        type = 'drugs';
        // «Свой» препарат владельца тоже вводит персонал: флаг относится только к списанию.
        label = [rx.drug, rxDose(rx, drugs, weightKg), rx.route, rx.ownerSupply ? 'Свой' : ''].filter(Boolean).join(' · ');
      } else if (it.kind === 'mon') type = 'reassess';
      else {
        const o = orders.get(it.rowId);
        if (o) {
          type = o.type === 'labs' ? 'labs' : o.type === 'reassess' ? 'reassess' : 'other';
          if (!isInfRateOrder(o)) label = orderLabel(o);
          if (isInfRateOrder(o)) infusionId = o.infusionId;
        }
      }
      items.push({ ...it, type, label, ward, location, ...(infusionId ? { infusionId } : {}) });
    }
  }
  return { items, contexts };
}

/** Текущий час первым, затем незакрытые прошлые часы, затем следующие. */
export function shiftPlan(items: readonly ShiftPlanItem[], ward: BoardWardFilter, type: PlanType, today: string, now: Date) {
  const current = slotIndexOf(today, now) ?? 0;
  // Пациенты без палаты видны при любом фильтре, как на доске отделения.
  const filtered = items.filter(i => (ward === 'all' || i.ward === ward || i.ward === '') && (type === 'all' || i.type === type));
  const sorted = [...filtered].sort((a, b) => a.slot - b.slot || a.time.localeCompare(b.time) || a.patient.localeCompare(b.patient, 'ru'));
  const groups = new Map<number, ShiftPlanItem[]>();
  if (sorted.length) groups.set(current, []);
  for (const i of sorted) { const l = groups.get(i.slot); if (l) l.push(i); else groups.set(i.slot, [i]); }
  const rank = (s: number) => s === current ? 0 : s < current ? 1 : 2;
  return [...groups.entries()]
    .sort(([a], [b]) => rank(a) - rank(b) || a - b)
    .map(([slot, list]) => ({ slot, time: hourLabel(slot).padStart(2, '0') + ':00', current: slot === current, items: list }));
}
