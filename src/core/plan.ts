// «План по часам»: незакрытые назначения, замеры и разовые назначения всех активных пациентов на текущих сутках.
import type { MarkEvent, PatientDay, Prescription } from '../db/db';
import { monSlots, rxSlots, stateOf } from './compute';
import { hm, isInfRateOrder, infRateMarkerText, liveOrders, orderState, orderTypeOf } from './orders';
import { hhmm, hourLabel, slotStart } from './day';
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
    for (const slot of rxSlots(rx, day.date)) {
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
