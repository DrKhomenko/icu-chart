// Запрет на кормление (подготовка к анестезии и т.п.). Хранится событиями kind:'note', rowId:'feed' — только добавление, схема сервера не меняется.
// value 'ban' — запрет с момента time (причина в note), value 'lift' — снятие. Действует, пока не снимут, в том числе через 12:00.
import { addEvent, db, type MarkEvent } from '../db/db';
import { hhmm, slotIndexOf, slotStart } from './day';

export const FEED_ROW = 'feed';
export const FEED_MON_ROW = 'feeding';
export const FEED_OVERRIDE_NOTE = 'отмечено при запрете на кормление';

const isFeed = (e: MarkEvent) => e.kind === 'note' && e.rowId === FEED_ROW && e.status === 'done' && (e.value === 'ban' || e.value === 'lift');
const byTime = (a: MarkEvent, b: MarkEvent) => a.time.localeCompare(b.time) || a.createdAt.localeCompare(b.createdAt);

/** Запрет, действующий в момент at: последний запрет/снятие не позже at. events — все сутки пациента. */
export function feedBanAt(events: readonly MarkEvent[], at: Date): MarkEvent | null {
  const t = at.toISOString();
  const last = events.filter(e => isFeed(e) && e.time <= t).sort(byTime).at(-1);
  return last && last.value === 'ban' ? last : null;
}

/** Клетка часа запрещена, если запрет действовал в какой-то момент этого часа. */
export function feedBanInSlot(events: readonly MarkEvent[], dayKey: string, slot: number): MarkEvent | null {
  const start = slotStart(dayKey, slot), end = new Date(start.getTime() + 3600_000);
  const atStart = feedBanAt(events, start);
  if (atStart) return atStart;
  const s = start.toISOString(), e2 = end.toISOString();
  return events.filter(e => isFeed(e) && e.value === 'ban' && e.time >= s && e.time < e2).sort(byTime)[0] ?? null;
}

/** «Не кормить с 20:00»; если запрет начат в другие сутки — с датой «23.12 20:00». */
export function feedBanLabel(ban: MarkEvent, dayKey: string): string {
  const d = new Date(ban.time);
  const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const date = key === dayKey ? '' : `${key.slice(8, 10)}.${key.slice(5, 7)} `;
  return `Не кормить с ${date}${hhmm(d)}`;
}

async function feedEvent(dayId: string, at: Date, by: string, value: 'ban' | 'lift', reason = ''): Promise<MarkEvent> {
  const day = await db.days.get(dayId);
  return addEvent({ patientDayId: dayId, kind: 'note', rowId: FEED_ROW, slot: (day && slotIndexOf(day.date, at)) ?? 0, time: at.toISOString(), value, status: 'done', authorInitials: by, ...(reason.trim() ? { note: reason.trim() } : {}) });
}
export const setFeedBan = (dayId: string, at: Date, by: string, reason: string) => feedEvent(dayId, at, by, 'ban', reason);
export const liftFeedBan = (dayId: string, at: Date, by: string) => feedEvent(dayId, at, by, 'lift');
