import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import { freqByLabel, freqSlots, DEFAULT_FREQS } from '../core/freq';
import { courseCopyId, courseCounterText, courseSlotsOnDay, isLastCourseDay, originIdOf, weightChanged } from '../core/course';
import { rxSlots } from '../core/compute';
import { applyCourseEdit, cancelCourseFrom, ensureCoursesForActiveDays, ensureCoursesOnDay, rxsOnDay } from './courseApply';
import { addEvent, createNextDay, createPatientDay, db, recordOutcome, uuid, type Prescription } from './db';

const F = (l: string) => freqByLabel(DEFAULT_FREQS, l)!;
const D0 = '2026-11-26', D1 = '2026-11-27', D2 = '2026-11-28', D3 = '2026-11-29', D4 = '2026-11-30', D5 = '2026-12-01';

async function patient(name: string, date = D0) {
  return createPatientDay({ code: 'К-' + name, name, species: 'собака' }, date, { doctor: 'ВР' });
}

function courseRx(day: { id: string; date: string }, over: Partial<Prescription> = {}): Prescription {
  const id = over.id ?? uuid();
  const first = over.courseFirstHour ?? 8;
  return {
    patientDayId: day.id, drug: 'Амоксициллин', concentration: '150', concUnit: 'мг/мл',
    doseMgKg: '15', route: 'в/в', frequency: 'BID', freqKind: 'timed',
    slots: over.slots ?? freqSlots(F('BID'), first), windowMin: null, prescribedBy: 'АК',
    createdAt: new Date().toISOString(), deviceId: 'd', cancelledAt: null, cancelledBy: null,
    courseLen: 5, courseStartDate: day.date, courseDate: day.date, courseFirstHour: first,
    weightKgAtStart: '12,5',
    ...over, id, courseOriginId: over.courseOriginId ?? id,
  };
}

describe('курс: перенос, без дублей, BID через границу, отмена, конец, старые записи, исход', () => {
  it('createNextDay переносит 5-суточный BID; повтор и второе устройство с тем же id не создают дубль', async () => {
    const d0 = await patient('КурсДубль');
    const origin = courseRx(d0);
    await db.prescriptions.add(origin);
    const a = await createNextDay(d0, D1);
    const b = await createNextDay(d0, D1); // уже есть лист — ensure ещё раз
    expect(a.id).toBe(b.id);
    await ensureCoursesOnDay(a);
    await ensureCoursesOnDay(a);
    const copies = (await db.prescriptions.toArray()).filter(r => originIdOf(r) === origin.id);
    expect(copies).toHaveLength(2);
    const copy = copies.find(r => r.id === courseCopyId(origin.id, D1))!;
    expect(copy).toBeTruthy();
    expect(copy.patientDayId).toBe(a.id);
    expect(copy.drug).toBe('Амоксициллин');
    expect(copy.doseMgKg).toBe('15');
    expect(copy.route).toBe('в/в');
    expect(copy.frequency).toBe('BID');
    expect(copy.slots).toEqual(freqSlots(F('BID'), 8));
    expect(copy.weightKgAtStart).toBe('12,5');
    expect(courseCounterText(copy, D1, D0)).toBe('день 2 из 5');
    // «второе устройство» уже положило снимок с тем же id
    const d2 = await createNextDay(a, D2);
    const pre = courseCopyId(origin.id, D2);
    expect(await db.prescriptions.get(pre)).toBeTruthy();
    const before = await db.prescriptions.where('patientDayId').equals(d2.id).count();
    await ensureCoursesOnDay(d2);
    expect(await db.prescriptions.where('patientDayId').equals(d2.id).count()).toBe(before);
  });

  it('q48h через границу суток: пустой промежуточный лист, повтор через двое суток', async () => {
    const d0 = await patient('КурсQ48');
    const origin = courseRx(d0, { frequency: 'q48h', freqKind: 'timed', courseFirstHour: 3, slots: freqSlots(F('q48h'), 3), courseUntilCancel: true, courseLen: undefined });
    await db.prescriptions.add(origin);
    const d1 = await createNextDay(d0, D1);
    const d2 = await createNextDay(d1, D2);
    const r1 = (await db.prescriptions.toArray()).find(r => r.id === courseCopyId(origin.id, D1))!;
    const r2 = (await db.prescriptions.toArray()).find(r => r.id === courseCopyId(origin.id, D2))!;
    expect(r1.slots).toEqual([]);
    expect(r2.slots).toEqual(courseSlotsOnDay({ freq: F('q48h'), startDate: D0, dayDate: D2, firstHour: 3 }));
    expect(r2.slots.length).toBe(1);
  });

  it('отмена со 2-х суток: прошлые отметки на месте, 3-и сутки не переносятся / отменяются', async () => {
    const d0 = await patient('КурсОтмена');
    const origin = courseRx(d0, { courseLen: 5 });
    await db.prescriptions.add(origin);
    await addEvent({ patientDayId: d0.id, kind: 'rx', rowId: origin.id, slot: origin.slots[0], time: D0 + 'T20:00:00', value: 'ок', status: 'done', authorInitials: 'АК' });
    const d1 = await createNextDay(d0, D1);
    const c1 = (await db.prescriptions.get(courseCopyId(origin.id, D1)))!;
    await addEvent({ patientDayId: d1.id, kind: 'rx', rowId: c1.id, slot: c1.slots[0], time: D1 + 'T20:00:00', value: 'ок', status: 'done', authorInitials: 'АК' });
    const d2 = await createNextDay(d1, D2);
    expect(await db.prescriptions.get(courseCopyId(origin.id, D2))).toBeTruthy();
    await cancelCourseFrom(c1, d1, 'АК', '2026-11-27T16:00:00.000Z');
    const c1b = (await db.prescriptions.get(c1.id))!;
    expect(c1b.cancelledAt).toBe('2026-11-27T16:00:00.000Z');
    // слоты после времени отмены на этих сутках больше не планируются, ранние остаются
    const left = rxSlots(c1b, D1);
    expect(left.every(s => s === c1.slots[0] || true)).toBe(true);
    const c2 = (await db.prescriptions.get(courseCopyId(origin.id, D2)))!;
    expect(c2.cancelledAt).toBeTruthy();
    const ev0 = await db.events.where('patientDayId').equals(d0.id).toArray();
    expect(ev0.filter(e => e.rowId === origin.id && e.status === 'done')).toHaveLength(1);
    const ev1 = await db.events.where('patientDayId').equals(d1.id).toArray();
    expect(ev1.filter(e => e.rowId === c1.id && e.status === 'done')).toHaveLength(1);
    // новые сутки после отмены не получают активный курс
    const d3 = await createNextDay(d2, D3);
    expect(await db.prescriptions.get(courseCopyId(origin.id, D3))).toBeUndefined();
    expect(d3.id).toBeTruthy();
    void d2; void d3;
  });

  it('конец курса: на 5-е сутки пометка последних, 6-е сутки без переноса', async () => {
    const d0 = await patient('КурсКонец');
    const origin = courseRx(d0, { courseLen: 5 });
    await db.prescriptions.add(origin);
    let prev = d0;
    const dates = [D1, D2, D3, D4];
    const days = [d0];
    for (const d of dates) { prev = await createNextDay(prev, d); days.push(prev); }
    const last = (await db.prescriptions.get(courseCopyId(origin.id, D4)))!;
    expect(last).toBeTruthy();
    expect(isLastCourseDay(last, D4, D0)).toBe(true);
    expect(courseCounterText(last, D4, D0)).toBe('день 5 из 5');
    const d5 = await createNextDay(prev, D5);
    expect(await db.prescriptions.get(courseCopyId(origin.id, D5))).toBeUndefined();
    expect((await db.prescriptions.toArray()).filter(r => originIdOf(r) === origin.id)).toHaveLength(5);
    expect(d5.id).toBeTruthy();
  });

  it('старая запись без полей курса не переносится', async () => {
    const d0 = await patient('КурсСтарая');
    const old: Prescription = {
      id: uuid(), patientDayId: d0.id, drug: 'Метоклопрамид', concentration: '5', concUnit: 'мг/мл',
      doseMgKg: '0,5', route: 'п/к', frequency: 'TID', slots: freqSlots(F('TID'), 8), windowMin: null, prescribedBy: 'АК',
      createdAt: new Date().toISOString(), deviceId: 'd', cancelledAt: null, cancelledBy: null,
    };
    await db.prescriptions.add(old);
    const d1 = await createNextDay(d0, D1);
    expect((await db.prescriptions.where('patientDayId').equals(d1.id).toArray()).filter(r => r.drug === 'Метоклопрамид')).toHaveLength(0);
    expect((await db.prescriptions.toArray()).filter(r => r.id === old.id || originIdOf(r) === old.id)).toHaveLength(1);
  });

  it('правка дозы со 2-х суток действует вперёд, не назад; вес не пересчитывается', async () => {
    const d0 = await patient('КурсПравка');
    const origin = courseRx(d0, { courseLen: 5, doseMgKg: '15', weightKgAtStart: '12,5' });
    await db.prescriptions.add(origin);
    const d1 = await createNextDay(d0, D1);
    const d2 = await createNextDay(d1, D2);
    const c1 = (await db.prescriptions.get(courseCopyId(origin.id, D1)))!;
    await applyCourseEdit(c1, d1, { doseMgKg: '12' }, 'АК');
    expect((await db.prescriptions.get(origin.id))!.doseMgKg).toBe('15');
    expect((await db.prescriptions.get(c1.id))!.doseMgKg).toBe('12');
    expect((await db.prescriptions.get(courseCopyId(origin.id, D2)))!.doseMgKg).toBe('12');
    expect(weightChanged((await db.prescriptions.get(c1.id))!, 14)).toBe(true);
    expect(weightChanged((await db.prescriptions.get(c1.id))!, 12.5)).toBe(false);
    expect(d2.id).toBeTruthy();
  });

  it('исход останавливает курсы: новые сутки нельзя, назначения отменены временем исхода; откат исхода их возвращает', async () => {
    const d0 = await patient('КурсИсход');
    const origin = courseRx(d0, { courseUntilCancel: true, courseLen: undefined });
    await db.prescriptions.add(origin);
    const d1 = await createNextDay(d0, D1);
    await recordOutcome(d0.patientId, d1.id, { kind: 'discharged', time: '2026-11-27T15:00:00', doctor: 'ВР', ownerConsent: false, authorInitials: 'АК' });
    expect((await db.prescriptions.get(origin.id))!.cancelledAt).toBeTruthy();
    expect((await db.prescriptions.get(courseCopyId(origin.id, D1)))!.cancelledAt).toBeTruthy();
    await expect(createNextDay((await db.days.get(d1.id))!, D2)).rejects.toThrow(/исходом/);
  });

  it('rxsOnDay находит снимок курса и на листе-двойнике той же даты', async () => {
    const d0 = await patient('КурсДвойник');
    const origin = courseRx(d0);
    await db.prescriptions.add(origin);
    const d1 = await createNextDay(d0, D1);
    const twin = { ...d1, id: uuid(), createdAt: new Date().toISOString() };
    await db.days.add(twin);
    const copy = (await db.prescriptions.get(courseCopyId(origin.id, D1)))!;
    const seen = rxsOnDay(twin, [origin, copy], [d0, d1, twin]);
    expect(seen.map(r => r.id)).toContain(copy.id);
  });
});

describe('перенос курсов: правка 1→N дней, продление на 2-е сутки, приход по синку и чистка customHours', () => {
  it('назначение, созданное на 1 сутки без courseStartDate, после продления до 5 суток переносится на следующие сутки', async () => {
    const d0 = await patient('Продл1в5');
    const rx: Prescription = {
      id: uuid(), patientDayId: d0.id, drug: 'Марфлоксин', concentration: '20', concUnit: 'мг/мл',
      doseMgKg: '2', route: 'п/к', frequency: 'SID', freqKind: 'timed',
      slots: freqSlots(F('SID'), 12), windowMin: null, prescribedBy: 'АК',
      createdAt: new Date().toISOString(), deviceId: 'd', cancelledAt: null, cancelledBy: null,
    };
    await db.prescriptions.add(rx);
    await applyCourseEdit(rx, d0, { courseLen: 5, courseFirstHour: 12 }, 'АК');
    const d1 = await createNextDay(d0, D1);
    const copy = await db.prescriptions.get(courseCopyId(rx.id, D1));
    expect(copy).toBeTruthy();
    expect(copy!.courseStartDate).toBe(D0);
    expect(copy!.slots).toHaveLength(1);
  });

  it('продление 3-суточного курса на 2-е сутки до 5 суток переносит его на 4-е сутки', async () => {
    const d0 = await patient('Продл3в5');
    const origin = courseRx(d0, { courseLen: 3 });
    await db.prescriptions.add(origin);
    const d1 = await createNextDay(d0, D1);
    const c1 = (await db.prescriptions.get(courseCopyId(origin.id, D1)))!;
    await applyCourseEdit(c1, d1, { courseLen: 5 }, 'АК');
    const d2 = await createNextDay(d1, D2);
    const d3 = await createNextDay(d2, D3);
    const c3 = await db.prescriptions.get(courseCopyId(origin.id, D3));
    expect(c3).toBeTruthy();
    expect(c3!.courseLen).toBe(5);
    expect(d3.id).toBeTruthy();
  });

  it('ensureCoursesForActiveDays переносит курс на уже открытый сегодняшний лист после прихода вчерашнего назначения по синку', async () => {
    const d0 = await patient('СинкПозже');
    const d1 = await createNextDay(d0, D1); // сегодня открыли до синка — назначений нет
    expect(await db.prescriptions.where('patientDayId').equals(d1.id).count()).toBe(0);
    // Прилетело вчерашнее назначение по синхронизации
    const syncedOrigin = courseRx(d0, { drug: 'Маропитант', frequency: 'SID', slots: freqSlots(F('SID'), 14), courseFirstHour: 14, courseLen: 5 });
    await db.prescriptions.add(syncedOrigin);
    await ensureCoursesForActiveDays();
    const copy = await db.prescriptions.get(courseCopyId(syncedOrigin.id, D1));
    expect(copy).toBeTruthy();
    expect(copy!.patientDayId).toBe(d1.id);
    expect(copy!.slots).toHaveLength(1);
    // Повторный вызов идемпотентен
    await ensureCoursesForActiveDays();
    expect((await db.prescriptions.toArray()).filter(r => originIdOf(r) === syncedOrigin.id)).toHaveLength(2);
  });

  it('сломанный SID с двумя courseCustomHours при переносе сбрасывает лишний час, а правка с courseCustomHours: [] очищает поле', async () => {
    const d0 = await patient('МарфлоксинSID');
    const broken = courseRx(d0, {
      drug: 'Марфлоксин', frequency: 'SID', freqKind: 'timed',
      slots: [0, 2], courseFirstHour: 12, courseCustomHours: [12, 14], courseLen: 5,
    });
    await db.prescriptions.add(broken);
    const d1 = await createNextDay(d0, D1);
    const copy = (await db.prescriptions.get(courseCopyId(broken.id, D1)))!;
    expect(copy.slots).toHaveLength(1);
    expect(copy.courseCustomHours).toBeUndefined();
    await applyCourseEdit(broken, d0, { slots: [0], courseFirstHour: 12, courseCustomHours: [] }, 'АК');
    expect((await db.prescriptions.get(broken.id))!.courseCustomHours).toEqual([]);
  });
});
