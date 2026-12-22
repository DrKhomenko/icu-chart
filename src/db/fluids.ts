import { clockNow } from '../core/clock';
// Запись шагов мастера жидкостной терапии: каждое «Сохранить» — новое событие kind:'fluid' (ничего не стирается).
import { addEvent, addInfEvent, db, uuid, type MarkEvent, type PatientDay } from './db';
import type { ControlData, FluidData, FluidMeta, FluidOp, ReassessData } from '../core/fluids';
import { liveOrders } from '../core/orders';
import { hhmm, slotIndexOf } from '../core/day';
import { cancelOrder, completeOrder, placeOrder } from './orders';
import { FLUID_SOURCE } from '../core/fluids';

export async function addFluidStep(day: PatientDay, planId: string, op: FluidOp, data: FluidData, by: string, time = clockNow()): Promise<MarkEvent> {
  const fluid: FluidMeta = { v: 1, op, data, src: FLUID_SOURCE };
  const ev = await addEvent({ patientDayId: day.id, kind: 'fluid', rowId: planId, slot: 0, time: time.toISOString(), value: null, status: 'done', authorInitials: by, fluid });
  if (op === 'control' || op === 'reassess') await syncReassessOrder(day, op, op === 'control' ? (data as ControlData).dueAt : (data as ReassessData).nextDueAt, by, time);
  return ev;
}

export const FLUID_REASSESS_NOTE = 'жидкостный статус';
/** Срок переоценки из мастера = разовое назначение «Переоценка» в сетке: его видят сервер (push) и лента просрочек. Выполнена — закрываем, перенесена — отменяем старое. */
async function syncReassessOrder(day: PatientDay, op: 'control' | 'reassess', dueIso: string | null, by: string, now: Date): Promise<void> {
  const evs = await db.events.where('[patientDayId+kind]').equals([day.id, 'order']).toArray();
  for (const o of liveOrders(evs)) {
    if (o.status !== 'open' || o.type !== 'reassess' || o.note !== FLUID_REASSESS_NOTE) continue;
    if (op === 'reassess' && o.plannedAt.getTime() <= now.getTime() + 3600000) await completeOrder(day, o, { time: hhmm(now), by });
    else await cancelOrder(day, o, { by, reason: 'новый срок переоценки' });
  }
  const due = dueIso ? new Date(dueIso) : null;
  // shortcut: срок за пределами текущих суток не переносится в следующие сутки — понадобится, если ставят переоценку через полдень.
  const slot = due ? slotIndexOf(day.date, due) : null;
  if (due && slot != null) await placeOrder(day, { slot, type: 'reassess', time: hhmm(due), note: FLUID_REASSESS_NOTE, by });
}

/** «Назначить инфузию»: обычная инфузия листа (событие start) + запись шага мастера. */
export async function assignFluidInfusion(day: PatientDay, planId: string, x: { solution: string; rateMlH: number; calcMlH: number | null; startAt: Date }, by: string): Promise<string> {
  const infusionId = uuid();
  await addInfEvent({ patientId: day.patientId, patientDayId: day.id, infusionId, kind: 'start', time: x.startAt.toISOString(), authorInitials: by,
    solution: x.solution.trim(), additives: '', rate: String(Math.round(x.rateMlH * 10) / 10), rateUnit: 'мл/ч' });
  await addFluidStep(day, planId, 'infusion', { infusionId, solution: x.solution.trim(), rateMlH: x.rateMlH, calcMlH: x.calcMlH, startAt: x.startAt.toISOString(), by }, by);
  return infusionId;
}
