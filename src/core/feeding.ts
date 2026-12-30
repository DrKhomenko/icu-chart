// Запрет на кормление (подготовка к анестезии и т.п.). Хранится событиями kind:'note', rowId:'feed' — только добавление, схема сервера не меняется.
// value 'ban' — запрет с момента time (причина в note), value 'lift' — снятие. Действует, пока не снимут, в том числе через 12:00.
import { addEvent, db, type MarkEvent } from '../db/db';
import { clinicClock, hhmm, slotIndexOf, slotStart } from './day';

export const FEED_ROW = 'feed';
export const FEED_MON_ROW = 'appetite';
export const FEED_LEGACY_ROW = 'feeding'; // убранная строка «Кормление» (bd39094): её отметки показываем в «Аппетите»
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
  const key = `${clinicClock(d).getFullYear()}-${String(clinicClock(d).getMonth() + 1).padStart(2, '0')}-${String(clinicClock(d).getDate()).padStart(2, '0')}`;
  const date = key === dayKey ? '' : `${key.slice(8, 10)}.${key.slice(5, 7)} `;
  return `Не кормить с ${date}${hhmm(d)}`;
}

const live = (e: MarkEvent | undefined) => !!e && e.status !== 'void';

/** Отметки старой строки «Кормление» видны в «Аппетите»: если в клетке «Аппетита» пусто — как её значение. Если там другое значение, обе отметки показывает legacyFeedingOther. Записи в базе не меняются. */
export function withLegacyFeeding(events: readonly MarkEvent[]): MarkEvent[] {
  const extra: MarkEvent[] = [];
  for (const { f, a } of legacyPairs(events).values())
    if (live(f) && !live(a)) extra.push({ ...f!, id: `${f!.id}:appetite`, rowId: FEED_MON_ROW });
  return extra.length ? [...events, ...extra] : events as MarkEvent[];
}

/** Значение старой отметки «Кормление» в клетке slot, если «Аппетит» там заполнен другим значением; иначе null. */
export function legacyFeedingOther(events: readonly MarkEvent[], dayId: string, slot: number): string | null {
  const p = legacyPairs(events).get(`${dayId}|${slot}`);
  if (!p || !live(p.f) || !live(p.a) || JSON.stringify(p.a!.value) === JSON.stringify(p.f!.value)) return null;
  return String(p.f!.value ?? '');
}

/** Есть ли в клетке «Аппетита» живая отметка старой строки «Кормление» (её тоже нужно убрать при удалении). */
export function hasLegacyFeeding(events: readonly MarkEvent[], slot: number): boolean {
  for (const p of legacyPairs(events).values()) if (p.f!.slot === slot && live(p.f)) return true;
  return false;
}

function legacyPairs(events: readonly MarkEvent[]): Map<string, { f?: MarkEvent; a?: MarkEvent }> {
  const last = new Map<string, MarkEvent>();
  for (const e of events) if (e.kind === 'mon' && (e.rowId === FEED_MON_ROW || e.rowId === FEED_LEGACY_ROW)) {
    const k = `${e.patientDayId}|${e.rowId}|${e.slot}`; const b = last.get(k);
    if (!b || e.createdAt > b.createdAt) last.set(k, e);
  }
  const out = new Map<string, { f?: MarkEvent; a?: MarkEvent }>();
  for (const [k, e] of last) {
    const [d, row, slot] = k.split('|');
    const key = `${d}|${slot}`; const p = out.get(key) ?? {};
    if (row === FEED_LEGACY_ROW) p.f = e; else p.a = e;
    out.set(key, p);
  }
  return out;
}

async function feedEvent(dayId: string, at: Date, by: string, value: 'ban' | 'lift', reason = ''): Promise<MarkEvent> {
  const day = await db.days.get(dayId);
  return addEvent({ patientDayId: dayId, kind: 'note', rowId: FEED_ROW, slot: (day && slotIndexOf(day.date, at)) ?? 0, time: at.toISOString(), value, status: 'done', authorInitials: by, ...(reason.trim() ? { note: reason.trim() } : {}) });
}
export const setFeedBan = (dayId: string, at: Date, by: string, reason: string) => feedEvent(dayId, at, by, 'ban', reason);
export const liftFeedBan = (dayId: string, at: Date, by: string) => feedEvent(dayId, at, by, 'lift');
