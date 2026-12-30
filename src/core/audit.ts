// Проверка данных и выбор суток: ничего не удаляет и не переписывает. Счётчики — чтобы сразу было видно, где лежат отметки.
import type { InfEvent, MarkEvent, Patient, PatientDay, Photo, Prescription } from '../db/db';
import { buildInfusions, overlapsDay } from './infusion';
import { dayStart, SLOTS } from './day';
import { plural } from './compute';
import { liveOrders } from './orders';

export interface DayCounts { events: number; rxs: number; infusions: number; total: number }
export function emptyCounts(): DayCounts { return { events: 0, rxs: 0, infusions: 0, total: 0 }; }

/** Отметки этого листа: не отменённые. Инфузии — те, что пересекают эти сутки (у инфузии свой отсчёт по времени). */
export function countDay(day: PatientDay, events: readonly MarkEvent[], rxs: readonly Prescription[], infs: readonly InfEvent[]): DayCounts {
  const dayEv = events.filter(e => e.patientDayId === day.id);
  // Разовые назначения считаем по одному (не по числу шагов цепочки); отменённые не считаются.
  const ev = dayEv.filter(e => e.kind !== 'order' && e.kind !== 'anesthesia' && e.kind !== 'change_ack' && e.kind !== 'time_ack' && e.status !== 'void').length + liveOrders(dayEv).length;
  const rx = rxs.filter(r => r.patientDayId === day.id).length;
  const from = dayStart(day.date).getTime(), to = from + 24 * 3600000;
  const infusions = buildInfusions(infs.filter(e => e.patientId === day.patientId)).filter(v => overlapsDay(v, from, to)).length;
  return { events: ev, rxs: rx, infusions, total: ev + rx + infusions };
}
export function countsByDay(days: readonly PatientDay[], events: readonly MarkEvent[], rxs: readonly Prescription[], infs: readonly InfEvent[]): Record<string, DayCounts> {
  return Object.fromEntries(days.map(d => [d.id, countDay(d, events, rxs, infs)]));
}
/** «3 отметки · 2 назначения · 1 инфузия»; если пусто — «пусто». */
export function countsText(c: DayCounts): string {
  const parts = [
    c.events ? `${c.events} ${plural(c.events, 'отметка', 'отметки', 'отметок')}` : '',
    c.rxs ? `${c.rxs} ${plural(c.rxs, 'назначение', 'назначения', 'назначений')}` : '',
    c.infusions ? `${c.infusions} ${plural(c.infusions, 'инфузия', 'инфузии', 'инфузий')}` : '',
  ].filter(Boolean);
  return parts.join(' · ') || 'пусто';
}

/** Сначала более поздняя дата; на одну дату — лист, где больше данных (пустой дубль не перекрывает заполненный); при равенстве — раньше созданный. */
export function compareDaysNewest(a: PatientDay, b: PatientDay, counts: Record<string, DayCounts> = {}): number {
  const d = b.date.localeCompare(a.date); if (d) return d;
  const ca = counts[a.id]?.total ?? 0, cb = counts[b.id]?.total ?? 0;
  if (cb !== ca) return cb - ca;
  return a.createdAt.localeCompare(b.createdAt);
}
export function sortDaysNewest(days: readonly PatientDay[], counts: Record<string, DayCounts> = {}): PatientDay[] {
  return [...days].sort((a, b) => compareDaysNewest(a, b, counts));
}
/** Для стрелок: от старых к новым; на одну дату сначала лист с данными, потом пустой дубль. */
export function compareDaysChrono(a: PatientDay, b: PatientDay, counts: Record<string, DayCounts> = {}): number {
  const d = a.date.localeCompare(b.date); if (d) return d;
  const ca = counts[a.id]?.total ?? 0, cb = counts[b.id]?.total ?? 0;
  if (cb !== ca) return cb - ca;
  return a.createdAt.localeCompare(b.createdAt);
}
export function sortDaysChrono(days: readonly PatientDay[], counts: Record<string, DayCounts> = {}): PatientDay[] {
  return [...days].sort((a, b) => compareDaysChrono(a, b, counts));
}
export function neighbors(days: readonly PatientDay[], id: string, counts: Record<string, DayCounts> = {}): { prev: PatientDay | null; next: PatientDay | null } {
  const list = sortDaysChrono(days, counts);
  const i = list.findIndex(d => d.id === id);
  if (i < 0) return { prev: null, next: null };
  return { prev: list[i - 1] ?? null, next: list[i + 1] ?? null };
}
export function siblingsSameDate(days: readonly PatientDay[], day: PatientDay): PatientDay[] {
  return days.filter(d => d.id !== day.id && d.patientId === day.patientId && d.date === day.date);
}

export interface AuditReport {
  patients: number; days: number; events: number; prescriptions: number; infEvents: number; photos: number;
  orphanEvents: MarkEvent[]; orphanRxs: Prescription[]; orphanInfs: InfEvent[]; orphanPhotos: Photo[];
  duplicateDays: { patientId: string; date: string; days: PatientDay[] }[];
  duplicateNames: { name: string; patients: Patient[] }[];
  outOfSlot: MarkEvent[];
  timeOutsideDay: { event: MarkEvent; date: string }[];
}
/** Сводка по базе. Ничего не меняет. Сирота — запись, чей лист (patientDayId, для инфузии ещё и пациент) не найден. */
export function auditReport(p: {
  patients: Patient[]; days: PatientDay[]; events: MarkEvent[]; rxs: Prescription[]; infs: InfEvent[]; photos: Photo[];
}): AuditReport {
  const dayById = new Map(p.days.map(d => [d.id, d]));
  const pat = new Set(p.patients.map(x => x.id));
  const orphanEvents = p.events.filter(e => !dayById.has(e.patientDayId));
  const orphanRxs = p.rxs.filter(r => !dayById.has(r.patientDayId));
  const orphanInfs = p.infs.filter(e => !pat.has(e.patientId) || (e.patientDayId && !dayById.has(e.patientDayId)));
  const orphanPhotos = p.photos.filter(ph => !pat.has(ph.patientId) || (ph.patientDayId && !dayById.has(ph.patientDayId)));
  const byKey = new Map<string, PatientDay[]>();
  for (const d of p.days) {
    const k = `${d.patientId}|${d.date}`;
    const l = byKey.get(k) ?? []; l.push(d); byKey.set(k, l);
  }
  const duplicateDays = [...byKey.values()].filter(l => l.length > 1).map(days => ({ patientId: days[0].patientId, date: days[0].date, days }));
  const byName = new Map<string, Patient[]>();
  for (const x of p.patients) {
    const n = x.name.trim().toLowerCase(); if (!n) continue;
    const l = byName.get(n) ?? []; l.push(x); byName.set(n, l);
  }
  const duplicateNames = [...byName.values()].filter(l => l.length > 1).map(patients => ({ name: patients[0].name, patients }));
  const outOfSlot = p.events.filter(e => e.slot < 0 || e.slot >= SLOTS);
  const timeOutsideDay: { event: MarkEvent; date: string }[] = [];
  for (const e of p.events) {
    const d = dayById.get(e.patientDayId); if (!d || !e.time) continue;
    const t = new Date(e.time).getTime(), from = dayStart(d.date).getTime(), to = from + 24 * 3600000;
    if (!isFinite(t) || t < from || t >= to) timeOutsideDay.push({ event: e, date: d.date });
  }
  return {
    patients: p.patients.length, days: p.days.length, events: p.events.length, prescriptions: p.rxs.length,
    infEvents: p.infs.length, photos: p.photos.length,
    orphanEvents, orphanRxs, orphanInfs, orphanPhotos, duplicateDays, duplicateNames, outOfSlot, timeOutsideDay,
  };
}
/** Показ в сетке: лист совпадает, отметка не отменена, номер часа в 0…23. Время (до 12:00 или после конца суток) само по себе отметку не прячет. */
export function eventVisibleOnDay(e: MarkEvent, day: PatientDay): boolean {
  return e.patientDayId === day.id && e.status !== 'void' && e.slot >= 0 && e.slot < SLOTS;
}
export const auditHasFlags = (r: AuditReport): boolean =>
  r.orphanEvents.length + r.orphanRxs.length + r.orphanInfs.length + r.orphanPhotos.length + r.duplicateDays.length + r.duplicateNames.length + r.outOfSlot.length + r.timeOutsideDay.length > 0;
