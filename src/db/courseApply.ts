// Перенос курса на новые сутки, правка «со следующего введения», отмена вперёд.
// Копии имеют детерминированный id: два устройства, открывшие одни сутки, пишут одну и ту же запись.
import {
  courseCopyId, courseCovers, courseSlotsOnDay, freqOf, isMultiDayCourse,
  originIdOf, slotsToClockHours, startDateOf,
} from '../core/course';
import { DEFAULT_FREQS, freqMaxSlots, type Freq } from '../core/freq';
import { currentOutcome } from '../core/outcome';
import { futureBillingApproval, futureWarningFor } from '../core/futureTime';
import { db, deviceId, nowIso, uuid, type CancelReason, type EditLog, type PatientDay, type Prescription } from './db';

function log(entityId: string, dayId: string, field: string, oldValue: string, newValue: string, author: string): EditLog {
  return { id: uuid(), entity: 'назначение', entityId, patientDayId: dayId, field, oldValue, newValue, authorInitials: author, at: nowIso(), deviceId: deviceId() };
}

function slotsFor(src: Prescription, dayDate: string, freqs: readonly Freq[], startOverride?: string): number[] {
  const start = startOverride ?? startDateOf(src, dayDate);
  return courseSlotsOnDay({
    freq: freqOf(src, freqs),
    startDate: start,
    dayDate,
    firstHour: src.courseFirstHour ?? (src.slots.length ? slotsToClockHours(src.slots)[0] ?? null : null),
    customHours: src.courseCustomHours,
    originSlots: dayDate === start ? src.slots : undefined,
  });
}

function sanitizeCustomHours(src: Prescription, freqs: readonly Freq[]): number[] | undefined {
  if (!src.courseCustomHours?.length) return undefined;
  const max = freqMaxSlots(freqOf(src, freqs));
  if (max != null && src.courseCustomHours.length > max) return undefined;
  return src.courseCustomHours;
}

function copyOnDay(src: Prescription, day: PatientDay, freqs: readonly Freq[], start: string): Prescription {
  const origin = originIdOf(src);
  return {
    id: day.date === start ? origin : courseCopyId(origin, day.date),
    patientDayId: day.id,
    drug: src.drug, concentration: src.concentration, concUnit: src.concUnit,
    doseMgKg: src.doseMgKg, doseMg: src.doseMg, tabQty: src.tabQty, doseUnit: src.doseUnit,
    route: src.route, frequency: src.frequency, freqKind: src.freqKind,
    slots: slotsFor(src, day.date, freqs, start),
    windowMin: src.windowMin, prescribedBy: src.prescribedBy,
    createdAt: nowIso(), deviceId: deviceId(), cancelledAt: null, cancelledBy: null,
    courseLen: src.courseLen, courseUntilCancel: src.courseUntilCancel,
    courseOriginId: origin, courseStartDate: start, courseDate: day.date,
    courseFirstHour: src.courseFirstHour ?? (src.slots.length ? slotsToClockHours(src.slots)[0] ?? null : null),
    courseCustomHours: sanitizeCustomHours(src, freqs), weightKgAtStart: src.weightKgAtStart,
    ownerSupply: src.ownerSupply ? true : undefined,
    entryKind: src.entryKind,
    trackVolume: src.trackVolume ? true : undefined,
    courseRequireDoctorConfirm: src.courseRequireDoctorConfirm ? true : undefined,
    awaitingDoctorConfirm: day.date !== start && src.courseRequireDoctorConfirm ? true : undefined,
  };
}

/** Назначения, видимые на этих сутках (снимок курса учитывается и у листа-двойника той же даты того же пациента). */
export function rxsOnDay(day: PatientDay, rxs: readonly Prescription[], days: readonly PatientDay[] = []): Prescription[] {
  const byId = new Map(days.map(d => [d.id, d]));
  const out: Prescription[] = [];
  const seen = new Set<string>();
  for (const r of rxs) {
    if (seen.has(r.id)) continue;
    if (r.patientDayId === day.id) { seen.add(r.id); out.push(r); continue; }
    if (r.courseDate !== day.date) continue;
    const home = byId.get(r.patientDayId);
    if (home?.patientId === day.patientId) { seen.add(r.id); out.push(r); }
  }
  return out;
}

function dateOf(r: Prescription, dayById: Map<string, PatientDay>, fallback: string): string {
  return r.courseDate || dayById.get(r.patientDayId)?.date || startDateOf(r, fallback);
}

function originStartOf(origin: Prescription, dayById: Map<string, PatientDay>, fallback: string): string {
  return origin.courseStartDate || origin.courseDate || dayById.get(origin.patientDayId)?.date || fallback;
}

async function rxsOfPatient(patientId: string, days: PatientDay[]): Promise<{ days: PatientDay[]; rxs: Prescription[]; dayById: Map<string, PatientDay> }> {
  const dayById = new Map(days.map(d => [d.id, d]));
  const ids = new Set(days.map(d => d.id));
  const rxs = (await db.prescriptions.toArray()).filter(r => ids.has(r.patientDayId));
  return { days, rxs, dayById };
}

/** Источник для переноса на targetDate: последний снимок курса строго раньше этих суток, если он активен и покрывает targetDate. */
function sourceForDate(list: Prescription[], targetDate: string, dayById: Map<string, PatientDay>): { src: Prescription; start: string } | null {
  if (!list.length) return null;
  const origin = list.find(r => r.id === originIdOf(r)) ?? list[0];
  const start = originStartOf(origin, dayById, targetDate);
  const dated = (r: Prescription) => dateOf(r, dayById, start);
  const prev = list
    .filter(r => dated(r) < targetDate)
    .sort((a, b) => dated(b).localeCompare(dated(a)) || b.createdAt.localeCompare(a.createdAt))[0];
  if (!prev) return null;
  // Опираемся на последний снимок (prev): если врач продлил или укоротил курс на 2-е сутки, решает актуальная длина.
  if (!isMultiDayCourse(prev)) return null;
  if (!courseCovers(prev, targetDate, start)) return null;
  if (prev.cancelledAt) return null;
  return { src: prev, start };
}

/** Создать недостающие снимки курса на этих сутках. Существующие записи с тем же id не переписывает. */
export async function ensureCoursesOnDay(day: PatientDay, freqs: readonly Freq[] = DEFAULT_FREQS): Promise<Prescription[]> {
  const created: Prescription[] = [];
  if (day.closedAt) return created;
  await db.transaction('rw', db.days, db.prescriptions, db.edits, db.outcomes, async () => {
    const fresh = await db.days.get(day.id);
    if (!fresh || fresh.closedAt || fresh.archivedAt) return;
    const outcomes = await db.outcomes.where('patientId').equals(fresh.patientId).toArray();
    if (currentOutcome(outcomes, await db.days.where('patientId').equals(fresh.patientId).toArray())) return;
    const days = await db.days.where('patientId').equals(fresh.patientId).toArray();
    const { rxs, dayById } = await rxsOfPatient(fresh.patientId, days);
    const byOrigin = new Map<string, Prescription[]>();
    for (const r of rxs) {
      const o = originIdOf(r);
      if (!byOrigin.has(o)) byOrigin.set(o, []);
      byOrigin.get(o)!.push(r);
    }
    const logs: EditLog[] = [];
    for (const [, list] of byOrigin) {
      const found = sourceForDate(list, fresh.date, dayById);
      if (!found) continue;
      const { src, start } = found;
      if (fresh.date === start) continue; // исходная запись уже на первых сутках
      const rec = copyOnDay(src, fresh, freqs, start);
      if (await db.prescriptions.get(rec.id)) continue;
      await db.prescriptions.add(rec);
      created.push(rec);
      logs.push(log(rec.id, fresh.id, 'создано', '', `${rec.drug} · перенос курса`, 'перенос курса'));
    }
    if (logs.length) await db.edits.bulkAdd(logs);
  });
  return created;
}

export type RxClinicalPatch = Partial<Pick<Prescription,
  'drug' | 'concentration' | 'concUnit' | 'doseMgKg' | 'doseMg' | 'tabQty' | 'doseUnit' | 'route' |
  'frequency' | 'freqKind' | 'slots' | 'windowMin' | 'prescribedBy' |
  'courseLen' | 'courseUntilCancel' | 'courseOriginId' | 'courseStartDate' | 'courseDate' |
  'courseFirstHour' | 'courseCustomHours' |
  'ownerSupply' | 'courseRequireDoctorConfirm' |
  'cancelledAt' | 'cancelledBy'
>> & { cancelReason?: CancelReason };

function str(v: unknown): string { return v == null ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v); }

/**
 * Правка действует со следующего введения: меняем эту запись и будущие снимки того же курса.
 * Прошлые сутки не трогаем. Уже существующие отметки не меняются (они отдельные записи).
 * Если курс укоротили — будущие снимки, которые больше не покрыты, отменяются (записи не удаляем).
 */
export async function applyCourseEdit(rx: Prescription, day: PatientDay, patch: RxClinicalPatch, author: string, freqs: readonly Freq[] = DEFAULT_FREQS): Promise<void> {
  if (patch.cancelReason !== undefined) {
    if ((patch.cancelReason !== 'entered_in_error' && patch.cancelReason !== 'discontinued') || !patch.cancelledAt) throw new Error('Неизвестная причина отмены');
  }
  const origin = originIdOf(rx);
  await db.transaction('rw', db.days, db.prescriptions, db.edits, async () => {
    const cur = await db.prescriptions.get(rx.id);
    if (!cur) return;
    const logs: EditLog[] = [];
    const apply = async (rec: Prescription, p: RxClinicalPatch, dayId: string) => {
      const { cancelReason, ...fields } = p;
      const next: RxClinicalPatch = { ...fields };
      // Причина — отдельная запись журнала: старый клиент синхронизирует назначение целиком и мог бы стереть неизвестное ему поле.
      if (cancelReason && !rec.cancelledAt) logs.push(log(rec.id, dayId, 'cancelReason', '', cancelReason, author));
      const merged = { ...rec, ...next } as Prescription;
      // На будущих сутках слоты считаем заново, если менялась кратность/час/курс, и врач не задал slots явно для ЭТОЙ записи.
      if (rec.id !== rx.id && (p.frequency != null || p.freqKind != null || p.courseFirstHour != null || p.courseCustomHours !== undefined || p.slots != null || p.courseLen != null || p.courseUntilCancel !== undefined)) {
        const date = merged.courseDate || day.date;
        next.slots = slotsFor({ ...merged, slots: rec.slots }, date, freqs);
      }
      const changes: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(next)) {
        if (v === undefined) continue;
        const old = (rec as unknown as Record<string, unknown>)[k];
        if (str(old) === str(v)) continue;
        changes[k] = v;
        logs.push(log(rec.id, dayId, k, str(old), str(v), author));
      }
      // «Свой» и «Списан» взаимоисключающие: при включении «Свой» снимаем отметку списания.
      if (next.ownerSupply === true && rec.billed) {
        changes.billed = false; changes.billedAt = null; changes.billedBy = null;
        logs.push(log(rec.id, dayId, 'списан', 'да', 'нет', author));
      }
      if (rec.id !== rx.id) {
        if (next.courseRequireDoctorConfirm === true && !rec.confirmedAt && !rec.awaitingDoctorConfirm) {
          changes.awaitingDoctorConfirm = true;
        } else if (next.courseRequireDoctorConfirm === false && rec.awaitingDoctorConfirm) {
          changes.awaitingDoctorConfirm = false;
        }
      }
      if (Object.keys(changes).length) await db.prescriptions.update(rec.id, changes as never);
    };

    await apply(cur, patch, day.id);

    const days = await db.days.where('patientId').equals(day.patientId).toArray();
    const { rxs, dayById } = await rxsOfPatient(day.patientId, days);
    const family = rxs.filter(r => originIdOf(r) === origin);
    const after = (r: Prescription) => dateOf(r, dayById, day.date) > day.date;
    const mergedHead = { ...cur, ...patch } as Prescription;
    const start = startDateOf(mergedHead, day.date);

    for (const fut of family.filter(after)) {
      const futDate = dateOf(fut, dayById, day.date);
      const still = courseCovers(mergedHead, futDate, start);
      if (patch.cancelledAt) {
        if (!fut.cancelledAt) await apply(fut, { cancelledAt: patch.cancelledAt, cancelledBy: patch.cancelledBy ?? author, ...(patch.cancelReason ? { cancelReason: patch.cancelReason } : {}) }, fut.patientDayId);
        continue;
      }
      if (!still) {
        if (!fut.cancelledAt) await apply(fut, { cancelledAt: nowIso(), cancelledBy: author }, fut.patientDayId);
        continue;
      }
      if (fut.cancelledAt && !patch.cancelledAt && still && courseCovers(cur, futDate, startDateOf(cur, day.date)) === false) {
        // был вне курса, стал внутри — не снимаем чужую отмену автоматически
      }
      const { cancelledAt: _c, cancelledBy: _b, cancelReason: _r, slots: _s, courseDate: _d, ...rest } = patch;
      await apply(fut, rest, fut.patientDayId);
    }
    if (logs.length) await db.edits.bulkAdd(logs);
  });
}

/** Отмена с этих суток: эта запись и все будущие снимки. Прошлые сутки и их отметки не трогаем. */
export async function cancelCourseFrom(rx: Prescription, day: PatientDay, author: string, at = nowIso(), reason?: CancelReason): Promise<void> {
  await applyCourseEdit(rx, day, { cancelledAt: at, cancelledBy: author, ...(reason !== undefined ? { cancelReason: reason } : {}) }, author);
}

/** Отметить или снять списание препарата клиники только за эти сутки (на следующие сутки не переносится). */
export async function setRxBilled(rx: Prescription, dayId: string, billed: boolean, author: string, approvedFuture = ''): Promise<void> {
  if (!author.trim()) throw new Error('Выберите инициалы');
  await db.transaction('rw', db.prescriptions, db.edits, db.events, async () => {
    const cur = await db.prescriptions.get(rx.id);
    if (!cur) return;
    if (billed && cur.ownerSupply) throw new Error('Свой препарат не списывается');
    if (billed && cur.cancelledAt) throw new Error('Отменённое назначение не списывается');
    if (!!cur.billed === billed) return;
    if (billed) {
      const events = await db.events.where('patientDayId').anyOf([...new Set([dayId, cur.patientDayId])]).toArray();
      const approval = futureBillingApproval(cur.id, events);
      if (approval && approval !== approvedFuture)
        throw new Error(futureWarningFor([cur], events) + '. Списание требует подтверждения.');
    }
    const at = billed ? nowIso() : null;
    await db.prescriptions.update(cur.id, { billed, billedAt: at, billedBy: billed ? author : null });
    await db.edits.add(log(cur.id, dayId, 'списан', cur.billed ? 'да' : 'нет', billed ? 'да' : 'нет', author));
  });
}

/** Спросить пользователя до ручного списания. null — пользователь отказался. */
export async function askManualBilling(rx: Prescription, dayId: string): Promise<string | null> {
  const current = (await db.prescriptions.get(rx.id)) ?? rx;
  const events = await db.events.where('patientDayId').anyOf([...new Set([dayId, current.patientDayId])]).toArray();
  const approval = futureBillingApproval(current.id, events);
  if (!approval) return '';
  const warning = futureWarningFor([current], events);
  return window.confirm(warning + '\nВсё равно списать препарат за эти сутки?') ? approval : null;
}

/** Подтвердить врачом перенесённое назначение (снимает янтарную рамку и разблокирует выполнение). */
export async function confirmRxByDoctor(rx: Prescription, dayId: string, author: string): Promise<void> {
  if (!author.trim()) throw new Error('Выберите инициалы');
  await db.transaction('rw', db.prescriptions, db.edits, async () => {
    const cur = await db.prescriptions.get(rx.id);
    if (!cur || !cur.awaitingDoctorConfirm) return;
    await db.prescriptions.update(cur.id, { awaitingDoctorConfirm: false, confirmedAt: nowIso(), confirmedBy: author });
    await db.edits.add(log(cur.id, dayId, 'подтверждено врачом', 'ждёт врача', author, author));
  });
}

/** Дописать снимки курса на уже существующих последующих сутках (создали курс на 5 дней, а листы уже заведены). */
export async function ensureCoursesForPatient(patientId: string, freqs: readonly Freq[] = DEFAULT_FREQS): Promise<void> {
  const days = (await db.days.where('patientId').equals(patientId).toArray()).filter(d => !d.archivedAt).slice().sort((a, b) => a.date.localeCompare(b.date) || a.createdAt.localeCompare(b.createdAt));
  for (const d of days) await ensureCoursesOnDay(d, freqs);
}

/** После получения данных по синхронизации: досоздать недостающие переносы курсов на последних открытых сутках активных пациентов. */
export async function ensureCoursesForActiveDays(freqs: readonly Freq[] = DEFAULT_FREQS): Promise<void> {
  const [days, outcomes] = await Promise.all([db.days.toArray(), db.outcomes.toArray()]);
  const outcomesByPatient = new Map<string, typeof outcomes>();
  for (const o of outcomes) {
    const arr = outcomesByPatient.get(o.patientId) ?? [];
    arr.push(o);
    outcomesByPatient.set(o.patientId, arr);
  }
  const latestByPatient = new Map<string, PatientDay>();
  for (const d of days) {
    if (d.closedAt) continue;
    if (currentOutcome(outcomesByPatient.get(d.patientId) ?? [], days.filter(x => x.patientId === d.patientId))) continue;
    const prev = latestByPatient.get(d.patientId);
    if (!prev || d.date > prev.date || (d.date === prev.date && d.createdAt > prev.createdAt)) latestByPatient.set(d.patientId, d);
  }
  for (const d of latestByPatient.values()) await ensureCoursesOnDay(d, freqs);
}
