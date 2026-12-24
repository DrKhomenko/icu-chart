import { clockNow } from '../core/clock';
// Запись разовых назначений. Каждое действие — новое событие (ничего не стирается); отмена и снятие отметки ещё и в журнале правок.
import { addEvent, addInfEvent, db, deviceId, nowIso, uuid, type EditLog, type MarkEvent, type PatientDay } from './db';
import { INF_RATE_ORDER_TYPE, liveOrders, orderTypeOf, timeNear, validateOrderOp, type OrderOp, type OrderView } from '../core/orders';
import { parseRate, type InfusionView } from '../core/infusion';
import { hhmm, SLOTS, slotStart } from '../core/day';

const ENTITY = 'разовое назначение';

async function push(day: PatientDay, orderId: string, slot: number, op: OrderOp, o: { by: string; time: Date; status: MarkEvent['status']; reason?: string; type?: string; note?: string; infusionId?: string; rate?: string; rateUnit?: string }): Promise<MarkEvent> {
  return addEvent({
    patientDayId: day.id, kind: 'order', rowId: orderId, slot, time: o.time.toISOString(), value: null, status: o.status,
    ...(o.reason ? { reason: o.reason } : {}), authorInitials: o.by,
    order: {
      op,
      ...(o.type ? { type: o.type } : {}),
      ...(o.note ? { note: o.note } : {}),
      ...(o.infusionId ? { infusionId: o.infusionId } : {}),
      ...(o.rate ? { rate: o.rate } : {}),
      ...(o.rateUnit ? { rateUnit: o.rateUnit } : {}),
    },
  });
}
function log(day: PatientDay, orderId: string, field: string, oldValue: string, newValue: string, by: string, reason?: string): EditLog {
  return { id: uuid(), entity: ENTITY, entityId: orderId, patientDayId: day.id, field, oldValue, newValue, authorInitials: by, at: nowIso(), deviceId: deviceId(), ...(reason ? { reason } : {}) };
}
const hhmmOf = (d: Date) => `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;

/** Назначить: время внутри часа клетки (по умолчанию начало часа). */
export async function placeOrder(day: PatientDay, i: { slot: number; type: string; time?: string; note?: string; by: string; infusionId?: string; rate?: string; rateUnit?: string }): Promise<MarkEvent> {
  const err = validateOrderOp({ op: 'place', authorInitials: i.by, type: i.type, time: i.time });
  if (err) throw new Error(err);
  const base = slotStart(day.date, i.slot);
  const at = i.time ? timeNear(base, i.time) : base;
  if (at.getTime() < base.getTime() || at.getTime() >= base.getTime() + 3600000) throw new Error('Время должно быть внутри часа клетки');
  return push(day, uuid(), i.slot, 'place', {
    by: i.by, time: at, status: 'done', type: orderTypeOf(i.type).id, note: i.note?.trim() || undefined,
    infusionId: i.infusionId, rate: i.rate, rateUnit: i.rateUnit,
  });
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
  return push(day, o.id, o.slot, 'notdone', { by: i.by, time: clockNow(), status: 'skipped', reason: i.reason.trim() });
}
/** Отмена назначения (ошибка ввода): запись остаётся, в журнале правок — кто и когда. Закрытое сначала нужно вернуть («снять отметку»). */
export async function cancelOrder(day: PatientDay, o: OrderView, i: { by: string; reason?: string }): Promise<MarkEvent> {
  if (o.status !== 'open') throw new Error('Отменить можно только невыполненное назначение');
  const err = validateOrderOp({ op: 'cancel', authorInitials: i.by });
  if (err) throw new Error(err);
  const reason = i.reason?.trim() || undefined;
  const ev = await push(day, o.id, o.slot, 'cancel', { by: i.by, time: clockNow(), status: 'void', reason });
  await db.edits.add(log(day, o.id, 'отмена', `${orderTypeOf(o.type).label} ${hhmmOf(o.plannedAt)} · назначил ${o.orderedBy}`, 'отменено', i.by, reason));
  return ev;
}
/** Снять отметку «выполнено» / «не выполнено»: назначение снова открыто. В журнале правок — что было. */
export async function reopenOrder(day: PatientDay, o: OrderView, i: { by: string }): Promise<MarkEvent> {
  if (o.status !== 'done' && o.status !== 'skipped') throw new Error('Отметки нет');
  const err = validateOrderOp({ op: 'reopen', authorInitials: i.by });
  if (err) throw new Error(err);
  const was = o.status === 'done' ? `выполнено ${hhmmOf(o.doneAt!)} · ${o.doneBy}` : `не выполнено, заметка: ${o.reason ?? ''}`;
  const ev = await push(day, o.id, o.slot, 'reopen', { by: i.by, time: clockNow(), status: 'done' });
  await db.edits.add(log(day, o.id, 'отметка', was, 'снята', i.by));
  return ev;
}

/** Запланировать смену скорости ИПС на выбранный час суток: пишется как разовое назначение (push и просрочки работают сразу). Идемпотентно на один час. */
export async function scheduleInfusionRate(day: PatientDay, i: { infusionId: string; solution: string; slot: number; rate: string; rateUnit?: string; by: string }): Promise<MarkEvent | null> {
  if (!Number.isInteger(i.slot) || i.slot < 0 || i.slot >= SLOTS) throw new Error('Выберите час суток');
  const n = parseRate(i.rate);
  if (n == null) throw new Error('Скорость — число больше нуля');
  if (!i.by.trim()) throw new Error('Выберите инициалы');
  const rate = String(n);
  const rateUnit = (i.rateUnit ?? '').trim();
  if (!rateUnit) throw new Error('Укажите единицу скорости (например мл/ч)');
  const evs = await db.events.where('[patientDayId+kind]').equals([day.id, 'order']).toArray();
  const same = liveOrders(evs).filter(o => o.status === 'open' && o.type === INF_RATE_ORDER_TYPE && o.infusionId === i.infusionId && o.slot === i.slot);
  if (same.some(o => parseRate(o.rate ?? '') === n && (o.rateUnit || 'мл/ч') === rateUnit)) return null;
  for (const o of same) await cancelOrder(day, o, { by: i.by, reason: 'новая плановая скорость' });
  return placeOrder(day, {
    slot: i.slot, type: INF_RATE_ORDER_TYPE, time: hhmm(slotStart(day.date, i.slot)),
    note: `${i.solution.trim()} → ${rate} ${rateUnit}`.trim(), by: i.by,
    infusionId: i.infusionId, rate, rateUnit,
  });
}

/** Применить плановую смену скорости: записывает change в infEvents и закрывает назначение (push останавливается). Идемпотентно. */
export async function applyScheduledInfusionRate(day: PatientDay, o: OrderView, view: InfusionView, i: { time?: Date; by: string }): Promise<boolean> {
  if (o.status !== 'open' || !o.rate) return false;
  if (!i.by.trim()) throw new Error('Выберите инициалы');
  if (view.stoppedMs != null) throw new Error('Инфузия уже остановлена');
  const base = view.current ?? view.lastRunning ?? view.segments[view.segments.length - 1];
  if (!base) throw new Error('Нет данных инфузии');
  const t = new Date(Math.max((i.time ?? clockNow()).getTime(), view.lastEventMs));
  await addInfEvent({
    patientId: day.patientId, patientDayId: day.id, infusionId: view.infusionId, kind: 'change',
    time: t.toISOString(), authorInitials: i.by,
    solution: base.solution, additives: base.additives,
    rate: o.rate.trim().replace(',', '.'), rateUnit: (o.rateUnit || base.rateUnit || '').trim(),
  });
  await completeOrder(day, o, { time: hhmm(t), by: i.by });
  return true;
}

/** Отменить все открытые плановые смены скорости для инфузии (например, при её остановке). */
export async function cancelInfusionRatePlans(day: PatientDay, infusionId: string, by: string, reason = 'инфузия остановлена'): Promise<void> {
  const evs = await db.events.where('[patientDayId+kind]').equals([day.id, 'order']).toArray();
  for (const o of liveOrders(evs)) {
    if (o.status === 'open' && o.type === INF_RATE_ORDER_TYPE && o.infusionId === infusionId) {
      await cancelOrder(day, o, { by, reason });
    }
  }
}
