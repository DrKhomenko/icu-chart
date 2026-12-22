import { clockNow } from '../core/clock';
// Запись связи с наркозной картой. Каждое действие — новое событие (ничего не стирается); запрос, правка, снятие и возврат полосы — ещё и в журнале правок.
import { addEvent, db, deviceId, nowIso, uuid, type EditLog, type MarkEvent, type PatientDay, type Patient } from './db';
import { ageText } from '../core/age';
import { dayStart, hhmm } from '../core/day';
import { timeNear } from '../core/orders';
import { anesSpanText, validateAnesFix, type AnesMeta, type AnesPatient, type AnesView } from '../core/anesthesia';
import type { ReturnImport } from '../core/anesLink';

const ENTITY = 'анестезия';
const clean = (o: AnesPatient): AnesPatient => Object.fromEntries(Object.entries(o).filter(([, v]) => typeof v === 'string' && v.trim() !== '').map(([k, v]) => [k, (v as string).trim()])) as AnesPatient;

/** Снимок пациента для наркозной карты: только то, что уже есть в листе. Владелец передаётся, если записан в листе ОРИТ. */
export function patientSnapshot(patient: Patient | undefined, day: PatientDay, events: readonly MarkEvent[]): AnesPatient {
  const w = events.filter(e => e.kind === 'weight' && e.status !== 'void' && e.value != null && String(e.value).trim() !== '').sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
  return clean({
    name: patient?.name, species: patient?.species, code: patient?.code,
    weightKg: w ? String(w.value).replace(',', '.') : undefined,
    age: ageText(patient, day.date), allergies: day.allergies, owner: patient?.ownerName,
  });
}

function log(day: PatientDay, linkId: string, field: string, oldValue: string, newValue: string, by: string, reason?: string): EditLog {
  return { id: uuid(), entity: ENTITY, entityId: linkId, patientDayId: day.id, field, oldValue, newValue, authorInitials: by, at: nowIso(), deviceId: deviceId(), ...(reason ? { reason } : {}) };
}
function push(dayId: string, linkId: string, time: Date, by: string, meta: AnesMeta, reason?: string): Promise<MarkEvent> {
  return addEvent({
    patientDayId: dayId, kind: 'anesthesia', rowId: linkId, slot: 0, time: time.toISOString(), value: null, status: 'done',
    ...(reason ? { reason } : {}), authorInitials: by, anesthesia: meta,
  });
}

/** «Анестезия»: врач ОРИТ явно начинает связь. Возвращает событие и linkId для ссылки. */
export async function planAnesthesia(day: PatientDay, patient: Patient | undefined, events: readonly MarkEvent[], by: string, now = clockNow()): Promise<{ ev: MarkEvent; linkId: string; snapshot: AnesPatient }> {
  if (!by.trim()) throw new Error('Выберите инициалы');
  const linkId = uuid();
  const snapshot = patientSnapshot(patient, day, events);
  const ev = await push(day.id, linkId, now, by, { v: 1, op: 'plan', patient: snapshot, patientId: day.patientId, dayDate: day.date, src: 'icu' });
  await db.edits.add(log(day, linkId, 'наркозная карта', '', `запрос из листа ОРИТ ${hhmm(now)}`, by));
  return { ev, linkId, snapshot };
}

const atNear = (hh: string, ref: Date) => timeNear(ref, hh);
/** Исправить время в ОРИТ (с причиной). Конец раньше начала — ошибка. */
export async function fixAnesthesia(v: AnesView, i: { start: string; end: string; reason: string; by: string }, now = clockNow()): Promise<MarkEvent> {
  const err = validateAnesFix({ by: i.by, start: i.start, end: i.end, reason: i.reason });
  if (err) throw new Error(err);
  const ref = v.startAt ?? v.planAt ?? (v.dayId ? dayStart((await db.days.get(v.dayId))?.date ?? '1970-01-01') : now);
  const start = atNear(i.start, ref);
  let endAt: Date | null = null;
  if (i.end.trim()) { endAt = atNear(i.end, start); if (endAt.getTime() <= start.getTime()) endAt = new Date(endAt.getTime() + 86400000); }
  const was = anesSpanText(v);
  const day = await db.days.get(v.dayId);
  if (!day) throw new Error('Лист не найден');
  const ev = await push(v.dayId, v.id, start, i.by, { v: 1, op: 'fix', startAt: start.toISOString(), endAt: endAt ? endAt.toISOString() : null, src: 'icu' }, i.reason.trim());
  await db.edits.add(log(day, v.id, 'время анестезии', was, `${hhmm(start)}${endAt ? '–' + hhmm(endAt) : ' · идёт'}`, i.by, i.reason.trim()));
  return ev;
}
/** Убрать полосу из листа (ошибочная связь). Причина обязательна. Наркозная карта не меняется. */
export async function cancelAnesthesia(v: AnesView, i: { reason: string; by: string }): Promise<MarkEvent> {
  if (!i.by.trim()) throw new Error('Выберите инициалы');
  if (!i.reason.trim()) throw new Error('Напишите причину');
  const day = await db.days.get(v.dayId); if (!day) throw new Error('Лист не найден');
  const ev = await push(v.dayId, v.id, clockNow(), i.by, { v: 1, op: 'cancel', src: 'icu' }, i.reason.trim());
  await db.edits.add(log(day, v.id, 'полоса анестезии', anesSpanText(v), 'убрана', i.by, i.reason.trim()));
  return ev;
}
export async function restoreAnesthesia(v: AnesView, i: { by: string }): Promise<MarkEvent> {
  if (!i.by.trim()) throw new Error('Выберите инициалы');
  const day = await db.days.get(v.dayId); if (!day) throw new Error('Лист не найден');
  const ev = await push(v.dayId, v.id, clockNow(), i.by, { v: 1, op: 'restore', src: 'icu' });
  await db.edits.add(log(day, v.id, 'полоса анестезии', 'убрана', 'возвращена', i.by));
  return ev;
}
/** Явная передача времени из наркозной карты по ссылке (когда сервер недоступен). Вызывается только после подтверждения врача. */
export async function applyReturn(r: ReturnImport, by: string): Promise<MarkEvent> {
  if (!by.trim()) throw new Error('Выберите инициалы');
  const day = await db.days.get(r.day); if (!day) throw new Error('Лист этого пациента не найден на этом устройстве. Подождите синхронизацию и откройте ссылку ещё раз.');
  const meta: AnesMeta = { v: 1, op: 'sync', caseId: r.caseId || undefined, caseNumber: r.caseNumber || undefined, procedure: r.procedure, startAt: r.startAt, endAt: r.endAt, src: 'anesthesia-link' };
  const ev = await push(r.day, r.link, r.startAt ? new Date(r.startAt) : new Date(r.endAt!), by, meta);
  await db.edits.add(log(day, r.link, 'время анестезии', '', `${r.startAt ? hhmm(r.startAt) : '—'}${r.endAt ? '–' + hhmm(r.endAt) : ' · идёт'} (из наркозной карты, подтверждено)`, by));
  return ev;
}
