// Запись разовых назначений. Каждое действие — новое событие (ничего не стирается); отмена и снятие отметки ещё и в журнале правок.
import { addEvent, db, deviceId, nowIso, uuid, type EditLog, type MarkEvent, type PatientDay } from './db';
import { orderTypeOf, timeNear, validateOrderOp, type OrderOp, type OrderView } from '../core/orders';
import { slotStart } from '../core/day';

const ENTITY = 'разовое назначение';

async function push(day: PatientDay, orderId: string, slot: number, op: OrderOp, o: { by: string; time: Date; status: MarkEvent['status']; reason?: string; type?: string; note?: string }): Promise<MarkEvent> {
  return addEvent({
    patientDayId: day.id, kind: 'order', rowId: orderId, slot, time: o.time.toISOString(), value: null, status: o.status,
    ...(o.reason ? { reason: o.reason } : {}), authorInitials: o.by,
    order: { op, ...(o.type ? { type: o.type } : {}), ...(o.note ? { note: o.note } : {}) },
  });
}
function log(day: PatientDay, orderId: string, field: string, oldValue: string, newValue: string, by: string, reason?: string): EditLog {
  return { id: uuid(), entity: ENTITY, entityId: orderId, patientDayId: day.id, field, oldValue, newValue, authorInitials: by, at: nowIso(), deviceId: deviceId(), ...(reason ? { reason } : {}) };
}
const hhmmOf = (d: Date) => `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;

/** Назначить: время внутри часа клетки (по умолчанию начало часа). */
export async function placeOrder(day: PatientDay, i: { slot: number; type: string; time?: string; note?: string; by: string }): Promise<MarkEvent> {
  const err = validateOrderOp({ op: 'place', authorInitials: i.by, type: i.type, time: i.time });
  if (err) throw new Error(err);
  const base = slotStart(day.date, i.slot);
  const at = i.time ? timeNear(base, i.time) : base;
  if (at.getTime() < base.getTime() || at.getTime() >= base.getTime() + 3600000) throw new Error('Время должно быть внутри часа клетки');
  return push(day, uuid(), i.slot, 'place', { by: i.by, time: at, status: 'done', type: orderTypeOf(i.type).id, note: i.note?.trim() || undefined });
}
export async function completeOrder(day: PatientDay, o: OrderView, i: { time: string; by: string }): Promise<MarkEvent> {
  if (o.status !== 'open') throw new Error('Назначение уже закрыто');
  const err = validateOrderOp({ op: 'done', authorInitials: i.by, time: i.time });
  if (err) throw new Error(err);
  return push(day, o.id, o.slot, 'done', { by: i.by, time: timeNear(o.plannedAt, i.time), status: 'done' });
}
/** «Не выполнено» — только с причиной. */
export async function skipOrder(day: PatientDay, o: OrderView, i: { reason: string; by: string }): Promise<MarkEvent> {
  if (o.status !== 'open') throw new Error('Назначение уже закрыто');
  const err = validateOrderOp({ op: 'notdone', authorInitials: i.by, reason: i.reason });
  if (err) throw new Error(err);
  return push(day, o.id, o.slot, 'notdone', { by: i.by, time: new Date(), status: 'skipped', reason: i.reason.trim() });
}
/** Отмена назначения (ошибка ввода): запись остаётся, в журнале правок — кто и когда. Закрытое сначала нужно вернуть («снять отметку»). */
export async function cancelOrder(day: PatientDay, o: OrderView, i: { by: string; reason?: string }): Promise<MarkEvent> {
  if (o.status !== 'open') throw new Error('Отменить можно только невыполненное назначение');
  const err = validateOrderOp({ op: 'cancel', authorInitials: i.by });
  if (err) throw new Error(err);
  const reason = i.reason?.trim() || undefined;
  const ev = await push(day, o.id, o.slot, 'cancel', { by: i.by, time: new Date(), status: 'void', reason });
  await db.edits.add(log(day, o.id, 'отмена', `${orderTypeOf(o.type).label} ${hhmmOf(o.plannedAt)} · назначил ${o.orderedBy}`, 'отменено', i.by, reason));
  return ev;
}
/** Снять отметку «выполнено» / «не выполнено»: назначение снова открыто. В журнале правок — что было. */
export async function reopenOrder(day: PatientDay, o: OrderView, i: { by: string }): Promise<MarkEvent> {
  if (o.status !== 'done' && o.status !== 'skipped') throw new Error('Отметки нет');
  const err = validateOrderOp({ op: 'reopen', authorInitials: i.by });
  if (err) throw new Error(err);
  const was = o.status === 'done' ? `выполнено ${hhmmOf(o.doneAt!)} · ${o.doneBy}` : `не выполнено, заметка: ${o.reason ?? ''}`;
  const ev = await push(day, o.id, o.slot, 'reopen', { by: i.by, time: new Date(), status: 'done' });
  await db.edits.add(log(day, o.id, 'отметка', was, 'снята', i.by));
  return ev;
}
