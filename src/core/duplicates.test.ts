import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import {
  addEvent,
  addInfEvent,
  addPhoto,
  archiveDuplicateDay,
  archiveDuplicatePatient,
  createNextDay,
  createPatientDay,
  createPlannedDays,
  dayOnDate,
  db,
  type Outcome,
  type Patient,
} from '../db/db';
import {
  countDayRecords,
  countPatientRecords,
  deterministicDayId,
  findDuplicatePatients,
} from './duplicates';

function mkPatient(p: Partial<Patient> & { id: string; name: string }): Patient {
  return {
    code: '',
    species: 'собака',
    createdAt: '2026-12-20T09:00:00Z',
    deviceId: 'dev-1',
    ...p,
  };
}

function mkOutcome(o: Partial<Outcome> & { id: string; patientId: string }): Outcome {
  return {
    patientDayId: 'd1',
    kind: 'discharged',
    time: '2026-12-20T12:00:00Z',
    doctor: 'Врач',
    ownerConsent: false,
    authorInitials: 'АК',
    createdAt: '2026-12-20T12:00:00Z',
    deviceId: 'dev-1',
    cancelledRxIds: [],
    stopEventIds: [],
    ...o,
  };
}

describe('findDuplicatePatients', () => {
  const active1 = mkPatient({ id: 'p1', code: 'EN-1042', name: 'Ёжик', ownerName: 'Тестов А.А.', species: 'собака' });
  const active2 = mkPatient({ id: 'p2', code: '', name: 'Мурка', ownerName: '', species: 'кошка' });
  const archived = mkPatient({ id: 'p3', code: 'EN-9999', name: 'Архивный', ownerName: 'Тестов Б.Б.', archivedAt: '2026-12-20T10:00:00Z' });
  const closed = mkPatient({ id: 'p4', code: 'EN-4444', name: 'Закрытый', ownerName: 'Тестов В.В.' });
  const outcomes = [mkOutcome({ id: 'o1', patientId: 'p4' })];
  const list = [active1, active2, archived, closed];

  it('находит дубль по коду (без учёта регистра и пробелов)', () => {
    const res = findDuplicatePatients(list, outcomes, { code: '  en-1042 ' });
    expect(res.map(p => p.id)).toEqual(['p1']);
  });

  it('находит дубль по связке кличка + владелец с нормализацией ё→е', () => {
    const res = findDuplicatePatients(list, outcomes, { name: ' ежик ', ownerName: 'тестов   а.а.' });
    expect(res.map(p => p.id)).toEqual(['p1']);
  });

  it('при пустом владельце сопоставляет по кличке + виду', () => {
    expect(findDuplicatePatients(list, outcomes, { name: 'мурка', species: 'кошка' }).map(p => p.id)).toEqual(['p2']);
    expect(findDuplicatePatients(list, outcomes, { name: 'мурка', species: 'собака' })).toEqual([]);
  });

  it('игнорирует архивных, но показывает закрытых исходом (для повторного поступления)', () => {
    expect(findDuplicatePatients(list, outcomes, { code: 'EN-9999' })).toEqual([]);
    expect(findDuplicatePatients(list, outcomes, { code: 'EN-4444' }).map(p => p.id)).toEqual(['p4']);
  });
});

describe('createNextDay — детерминированный ID и защита от дублей суток', () => {
  it('создаёт новые сутки с id day:<patientId>:<date> и не дублирует при повторном вызове', async () => {
    const d1 = await createPatientDay({ code: 'T-101', name: 'Альфа', species: 'собака' }, '2026-12-20', { hospitalDay: '1' });
    const d2a = await createNextDay(d1, '2026-12-21');
    expect(d2a.id).toBe(deterministicDayId(d1.patientId, '2026-12-21'));
    const d2b = await createNextDay(d1, '2026-12-21');
    expect(d2b.id).toBe(d2a.id);
    const all = await db.days.where('patientId').equals(d1.patientId).toArray();
    expect(all.filter(d => d.date === '2026-12-21')).toHaveLength(1);
  });

  it('dayOnDate и createPlannedDays игнорируют архивные листы и архивных пациентов', async () => {
    const d1 = await createPatientDay({ code: 'T-102', name: 'Бета', species: 'кошка' }, '2026-12-18', { hospitalDay: '1' });
    await archiveDuplicatePatient(d1.patientId, 'АК', 'пустой дубль');
    expect(await dayOnDate(d1.patientId, '2026-12-18')).toBeUndefined();
    const created = await createPlannedDays('2026-12-18', '2026-12-19');
    expect(created).toBe(0);
  });
});

describe('подсчёт записей и архивация дублей с аудитом', () => {
  it('countDayRecords и countPatientRecords отличают 0 записей от >0 и игнорируют void/cancelled', async () => {
    const day = await createPatientDay({ code: 'T-103', name: 'Гамма', species: 'собака' }, '2026-12-22', {});
    const load = async () => ({
      events: await db.events.where('patientDayId').equals(day.id).toArray(),
      prescriptions: await db.prescriptions.where('patientDayId').equals(day.id).toArray(),
      infEvents: await db.infEvents.where('patientId').equals(day.patientId).toArray(),
      photos: await db.photos.where('patientId').equals(day.patientId).toArray(),
    });

    expect(countDayRecords(day.id, await load())).toBe(0);
    expect(countPatientRecords(day.patientId, [day.id], await load())).toBe(0);

    await addEvent({ patientDayId: day.id, kind: 'mon', rowId: 'temp', slot: 0, time: '2026-12-22T12:00:00Z', value: '38.5', status: 'void', authorInitials: 'АК' });
    expect(countDayRecords(day.id, await load())).toBe(0);

    await addEvent({ patientDayId: day.id, kind: 'mon', rowId: 'temp', slot: 0, time: '2026-12-22T12:05:00Z', value: '38.6', status: 'done', authorInitials: 'АК' });
    await db.prescriptions.add({ id: 'rx-1', patientDayId: day.id, drug: 'Тест-препарат', concentration: '10', concUnit: 'мг/мл', doseMgKg: '1', route: 'в/в', frequency: '1р/д', slots: [0], windowMin: 60, prescribedBy: 'АК', createdAt: '2026-12-22T12:06:00Z', deviceId: 'dev-1', cancelledAt: null, cancelledBy: null });
    await db.prescriptions.add({ id: 'rx-2', patientDayId: day.id, drug: 'Отменённый', concentration: '10', concUnit: 'мг/мл', doseMgKg: '1', route: 'в/в', frequency: '1р/д', slots: [0], windowMin: 60, prescribedBy: 'АК', createdAt: '2026-12-22T12:07:00Z', deviceId: 'dev-1', cancelledAt: '2026-12-22T12:20:00Z', cancelledBy: 'АК' });
    await addInfEvent({ patientId: day.patientId, patientDayId: day.id, infusionId: 'inf-1', kind: 'start', time: '2026-12-22T12:10:00Z', solution: 'NaCl 0.9%', additives: '', rate: '10', rateUnit: 'мл/ч', authorInitials: 'АК' });
    await addPhoto({ patientId: day.patientId, patientDayId: day.id, scope: 'patient', caption: '', slot: 0, time: '2026-12-22T12:15:00Z', authorInitials: 'АК', thumb: 'data:image/png;base64,AA', full: 'data:image/png;base64,AA' });

    expect(countDayRecords(day.id, await load())).toBe(4);
    expect(countPatientRecords(day.patientId, [day.id], await load())).toBe(4);
  });

  it('archiveDuplicatePatient и archiveDuplicateDay требуют инициалы, скрывают запись и пишут аудит', async () => {
    const d1 = await createPatientDay({ code: 'T-104', name: 'Дельта', species: 'кошка' }, '2026-12-22', {});
    const d2 = await createNextDay(d1, '2026-12-23');

    await expect(archiveDuplicateDay(d2.id, '   ')).rejects.toThrow(/инициалы/i);
    await archiveDuplicateDay(d2.id, 'ИП', 'лишний лист');
    const archivedDay = await db.days.get(d2.id);
    expect(archivedDay?.archivedAt).toBeTruthy();
    expect(archivedDay?.archivedBy).toBe('ИП');
    expect(archivedDay?.archivedReason).toBe('лишний лист');
    expect(await dayOnDate(d1.patientId, '2026-12-23')).toBeUndefined();
    const dayLog = (await db.edits.where('patientDayId').equals(d2.id).toArray()).find(e => e.field === 'archivedAt');
    expect(dayLog).toMatchObject({ entity: 'сутки', entityId: d2.id, authorInitials: 'ИП', reason: 'лишний лист' });

    await expect(archiveDuplicatePatient(d1.patientId, '')).rejects.toThrow(/инициалы/i);
    await archiveDuplicatePatient(d1.patientId, 'АК', 'пустой дубль');
    const archivedPatient = await db.patients.get(d1.patientId);
    expect(archivedPatient?.archivedAt).toBeTruthy();
    expect(archivedPatient?.archivedBy).toBe('АК');
    expect((await db.days.get(d1.id))?.archivedAt).toBeTruthy();
    // Аудит пациента привязан к первым суткам в порядке ID, а первый лист имеет случайный UUID.
    const patLogs = (await db.edits.where('entityId').equals(d1.patientId).toArray()).filter(e => e.entity === 'пациент' && e.field === 'archivedAt');
    expect(patLogs).toHaveLength(1);
    const patLog = patLogs[0];
    expect([d1.id, d2.id]).toContain(patLog.patientDayId);
    expect(patLog).toMatchObject({ entityId: d1.patientId, authorInitials: 'АК', reason: 'пустой дубль' });
  });
});
