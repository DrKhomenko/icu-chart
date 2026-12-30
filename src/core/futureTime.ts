import type { MarkEvent } from '../db/db';
import { clinicClock, hhmm } from './day';
import { clockNowMs } from './clock';
import { futureMark } from './validate';

export const TIME_ACK = 'time_ack';

/** Отмена подтверждения — отдельное событие со списком отменённых подтверждений. */
export function timeAckCancelledIds(events: readonly MarkEvent[]): Set<string> {
  const out = new Set<string>();
  for (const a of events) {
    if (a.kind !== TIME_ACK || a.status !== 'void' || typeof a.value !== 'string') continue;
    try {
      const ids: unknown = JSON.parse(a.value);
      if (Array.isArray(ids)) for (const id of ids) if (typeof id === 'string') out.add(id);
    } catch { /* оставляем запись как есть */ }
  }
  return out;
}

/** Активные подтверждения, включая ранее созданные на разных устройствах дубли. */
export function activeTimeAcks(e: MarkEvent, events: readonly MarkEvent[]): MarkEvent[] {
  const matches = events.filter(a => a.kind === TIME_ACK && a.status !== 'void' && a.rowId === e.id && a.note === e.time);
  if (!matches.length) return [];
  const cancelled = timeAckCancelledIds(events);
  return matches.filter(a => !cancelled.has(a.id));
}

/** Отдельное подтверждение не меняет исходную отметку введения. */
export function futureTimeConfirmed(e: MarkEvent, events: readonly MarkEvent[]): MarkEvent | undefined {
  return activeTimeAcks(e, events)[0];
}

export function isFutureTime(e: MarkEvent, now = clockNowMs()): boolean {
  return e.kind === 'rx' && e.status === 'done' && futureMark(Date.parse(e.time), now);
}

export function futureTimeText(e: MarkEvent | null | undefined, now = clockNowMs()): string {
  if (!e || !isFutureTime(e, now)) return '';
  const c = clinicClock(new Date(e.time));
  const p = (n: number) => String(n).padStart(2, '0');
  return 'время в будущем · ' + p(c.getDate()) + '.' + p(c.getMonth() + 1) + '.' + c.getFullYear() + ' ' + hhmm(e.time);
}

export function blockedForBilling(e: MarkEvent, events: readonly MarkEvent[], now = clockNowMs()): boolean {
  return isFutureTime(e, now) && !futureTimeConfirmed(e, events);
}

/** Действующая последняя отметка клетки. */
export function isLatestFuture(e: MarkEvent, events: readonly MarkEvent[]): boolean {
  const last = events.filter(x => x.kind === 'rx' && x.patientDayId === e.patientDayId && x.rowId === e.rowId && x.slot === e.slot)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
  return last?.id === e.id;
}

/** Клетка печати или сводки считается выполненной, если введение не ждёт подтверждения будущего времени. */
export function isDoneCell(c: { kind: string; futureUnconfirmed?: boolean }): boolean {
  return (c.kind === 'done' || c.kind === 'ord-done') && !c.futureUnconfirmed;
}

export const FUTURE_WARNING = '⚠ время в будущем, не подтверждено';

export function futureWarningLine(items: readonly string[]): string {
  return items.length ? FUTURE_WARNING + ': ' + items.join('; ') : '';
}

export function futureWarningFor(rxs: readonly { id: string; drug: string }[], events: readonly MarkEvent[], now = clockNowMs()): string {
  const byId = new Map(rxs.map(r => [r.id, r.drug]));
  const items = events.filter(e => byId.has(e.rowId) && blockedForBilling(e, events, now) && isLatestFuture(e, events))
    .map(e => byId.get(e.rowId) + ' — ' + futureTimeText(e, now).split(' · ')[1] + ' ' + e.authorInitials);
  return futureWarningLine(items);
}

/** Какие именно неподтверждённые отметки разрешил списать пользователь. */
export function futureBillingApproval(rxId: string, events: readonly MarkEvent[], now = clockNowMs()): string {
  return events.filter(e => e.rowId === rxId && blockedForBilling(e, events, now) && isLatestFuture(e, events))
    .map(e => e.id + '@' + e.time).sort().join('|');
}
