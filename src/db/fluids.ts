// Запись шагов мастера жидкостной терапии: каждое «Сохранить» — новое событие kind:'fluid' (ничего не стирается).
import { addEvent, addInfEvent, uuid, type MarkEvent, type PatientDay } from './db';
import type { FluidData, FluidMeta, FluidOp } from '../core/fluids';
import { FLUID_SOURCE } from '../core/fluids';

export async function addFluidStep(day: PatientDay, planId: string, op: FluidOp, data: FluidData, by: string, time = new Date()): Promise<MarkEvent> {
  const fluid: FluidMeta = { v: 1, op, data, src: FLUID_SOURCE };
  return addEvent({ patientDayId: day.id, kind: 'fluid', rowId: planId, slot: 0, time: time.toISOString(), value: null, status: 'done', authorInitials: by, fluid });
}

/** «Назначить инфузию»: обычная инфузия листа (событие start) + запись шага мастера. */
export async function assignFluidInfusion(day: PatientDay, planId: string, x: { solution: string; rateMlH: number; calcMlH: number | null; startAt: Date }, by: string): Promise<string> {
  const infusionId = uuid();
  await addInfEvent({ patientId: day.patientId, patientDayId: day.id, infusionId, kind: 'start', time: x.startAt.toISOString(), authorInitials: by,
    solution: x.solution.trim(), additives: '', rate: String(Math.round(x.rateMlH * 10) / 10), rateUnit: 'мл/ч' });
  await addFluidStep(day, planId, 'infusion', { infusionId, solution: x.solution.trim(), rateMlH: x.rateMlH, calcMlH: x.calcMlH, startAt: x.startAt.toISOString(), by }, by);
  return infusionId;
}
