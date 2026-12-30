import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import { auditReport, compareDaysNewest, countDay, countsText, eventVisibleOnDay, neighbors, sortDaysNewest, sortDaysChrono } from './audit';
import { SLOTS } from './day';
import { addEvent, createNextDay, createPatientDay, db, type MarkEvent, type PatientDay } from '../db/db';

// Минимальный лист для сравнения без записи в базу.
const day = (id: string, date: string, createdAt = date + 'T12:00:00+03:00', patientId = 'p'): PatientDay => ({
  id, patientId, date, hospitalDay: '1', doctor: '', problems: '', status: '', attention: '',
  catheter: { type: '', size: '', placedOn: '' }, rowFreq: {}, infusion: { solution: '', rate: '', additives: '' },
  diet: { diet: '', dailyVolume: '', feedings: '', portion: '', percentRer: '', water: '' }, createdAt, deviceId: 't',
});
const ev = (id: string, patientDayId: string, extra: Partial<MarkEvent> = {}): MarkEvent => ({
  id, patientDayId, kind: 'mon', rowId: 'temp', slot: 0, time: '2026-11-26T15:00:00+03:00', value: '38', status: 'done',
  authorInitials: 'АК', createdAt: '2026-11-26T15:00:00+03:00', deviceId: 't', ...extra,
});

describe('выбор суток, если на одну дату два листа', () => {
  it('список открывает лист с данными, а не пустой дубль той же даты', () => {
    const empty = day('empty', '2026-11-26', '2026-11-26T16:20:00+03:00'); // создан позже
    const full = day('full', '2026-11-26', '2026-11-26T12:00:00+03:00');
    const older = day('old', '2026-11-25', '2026-11-25T12:00:00+03:00');
    const events = [ev('e1', 'full'), ev('e2', 'full', { slot: 1 })];
    const counts = {
      empty: countDay(empty, events, [], []),
      full: countDay(full, events, [], []),
      old: countDay(older, events, [], []),
    };
    expect(counts.full.events).toBe(2); expect(counts.empty.events).toBe(0); expect(counts.empty.total).toBe(0);
    const sorted = sortDaysNewest([empty, full, older], counts);
    expect(sorted.map(d => d.id)).toEqual(['full', 'empty', 'old']);
    expect(sorted[0].id).toBe('full'); // «последние сутки» в списке пациентов
  });
  it('на одну дату сначала заполненный, стрелки ведут и к пустому дублю, не теряя его', () => {
    const a = day('a', '2026-11-25');
    const full = day('full', '2026-11-26', 'a');
    const empty = day('empty', '2026-11-26', 'b');
    const counts = { a: countDay(a, [], [], []), full: countDay(full, [ev('e', 'full')], [], []), empty: countDay(empty, [], [], []) };
    expect(sortDaysChrono([empty, a, full], counts).map(d => d.id)).toEqual(['a', 'full', 'empty']);
    expect(neighbors([empty, a, full], 'full', counts)).toEqual({ prev: expect.objectContaining({ id: 'a' }), next: expect.objectContaining({ id: 'empty' }) });
  });
  it('текст счётчиков: пусто, если нет данных', () => {
    expect(countsText({ events: 3, rxs: 2, infusions: 1, total: 6 })).toBe('3 отметки · 2 назначения · 1 инфузия');
    expect(countsText({ events: 1, rxs: 0, infusions: 0, total: 1 })).toBe('1 отметка');
    expect(countsText({ events: 0, rxs: 0, infusions: 0, total: 0 })).toBe('пусто');
  });
});

describe('отметки не прячутся из-за времени до 12:00; сироты не видны на листе', () => {
  it('ключ показа — patientDayId и номер часа, а не поле time', () => {
    const d = day('d1', '2026-11-26');
    const beforeNoon = ev('e1', 'd1', { time: '2026-11-26T10:00:00+03:00', slot: 5 }); // 10:00 26.11 — ещё предыдущие сутки по границе 12:00
    const afterEnd = ev('e2', 'd1', { time: '2026-11-27T12:30:00+03:00', slot: 0 });
    const ok = ev('e3', 'd1', { time: '2026-11-26T15:00:00+03:00', slot: 3 });
    const otherDay = ev('e4', 'other', { slot: 3, time: '2026-11-26T15:00:00+03:00' });
    const badSlot = ev('e5', 'd1', { slot: SLOTS + 2, time: '2026-11-26T15:00:00+03:00' });
    const voided = ev('e6', 'd1', { status: 'void', slot: 4 });
    expect(eventVisibleOnDay(beforeNoon, d)).toBe(true);
    expect(eventVisibleOnDay(afterEnd, d)).toBe(true);
    expect(eventVisibleOnDay(ok, d)).toBe(true);
    expect(eventVisibleOnDay(otherDay, d)).toBe(false);
    expect(eventVisibleOnDay(badSlot, d)).toBe(false);
    expect(eventVisibleOnDay(voided, d)).toBe(false);
  });
});

describe('проверка данных: дубли, сироты, клички', () => {
  const p1 = { id: 'p1', code: 'К-1', name: 'Мурка', species: 'кошка', createdAt: '', deviceId: 't' };
  const p2 = { id: 'p2', code: 'К-2', name: 'Мурка', species: 'кошка', createdAt: '', deviceId: 't' };
  const p3 = { id: 'p3', code: 'С-1', name: 'Бакс', species: 'собака', createdAt: '', deviceId: 't' };
  it('находит двойные листы одной даты, двойные клички и сирот, ничего не выдумывая', () => {
    const d1 = day('d1', '2026-11-26', undefined, 'p1');
    const d2 = day('d2', '2026-11-26', 'later', 'p1');
    const d3 = day('d3', '2026-11-25', undefined, 'p3');
    const events = [ev('ok', 'd1'), ev('orphan', 'missing'), ev('slot', 'd3', { slot: 40 })];
    const rxs = [{ id: 'r1', patientDayId: 'gone', drug: 'Х', concentration: '', concUnit: '', doseMgKg: '', route: '', frequency: '', slots: [], windowMin: null, prescribedBy: '', createdAt: '', deviceId: '', cancelledAt: null, cancelledBy: null }];
    const infs = [{ id: 'i1', patientId: 'no-pat', patientDayId: 'd1', infusionId: 'x', kind: 'start' as const, time: '2026-11-26T13:00:00+03:00', solution: 'NaCl', additives: '', rate: '10', rateUnit: 'мл/ч', authorInitials: 'АК', createdAt: '', deviceId: 't' }];
    const r = auditReport({ patients: [p1, p2, p3], days: [d1, d2, d3], events, rxs, infs, photos: [] });
    expect(r.patients).toBe(3); expect(r.days).toBe(3); expect(r.events).toBe(3);
    expect(r.orphanEvents.map(e => e.id)).toEqual(['orphan']);
    expect(r.orphanRxs.map(x => x.id)).toEqual(['r1']);
    expect(r.orphanInfs.map(x => x.id)).toEqual(['i1']);
    expect(r.duplicateDays).toHaveLength(1);
    expect(r.duplicateDays[0].date).toBe('2026-11-26');
    expect(r.duplicateDays[0].days.map(d => d.id).sort()).toEqual(['d1', 'd2']);
    expect(r.duplicateNames).toHaveLength(1);
    expect(r.duplicateNames[0].name).toBe('Мурка');
    expect(r.duplicateNames[0].patients.map(p => p.id).sort()).toEqual(['p1', 'p2']);
    expect(r.outOfSlot.map(e => e.id)).toEqual(['slot']);
    expect(r.timeOutsideDay.some(x => x.event.id === 'ok')).toBe(false);
  });
  it('отметка с временем до 12:00 попадает в «время вне суток», но лист её не теряет', () => {
    const d = day('d1', '2026-11-26', undefined, 'p1');
    const e = ev('early', 'd1', { time: '2026-11-26T10:00:00+03:00', slot: 0 });
    const r = auditReport({ patients: [p1], days: [d], events: [e], rxs: [], infs: [], photos: [] });
    expect(r.timeOutsideDay).toHaveLength(1);
    expect(eventVisibleOnDay(e, d)).toBe(true);
  });
});

describe('createNextDay не создаёт второй лист на ту же дату', () => {
  it('повторный вызов возвращает уже созданный лист, в базе по-прежнему один', async () => {
    const d = await createPatientDay({ code: 'X', name: 'Рекс', species: 'собака' }, '2026-11-25', {});
    const a = await createNextDay(d, '2026-11-26');
    const b = await createNextDay(d, '2026-11-26');
    expect(b.id).toBe(a.id);
    const all = await db.days.where('patientId').equals(d.patientId).toArray();
    expect(all.filter(x => x.date === '2026-11-26')).toHaveLength(1);
    // отметки предыдущих суток остаются на своём листе
    await addEvent({ patientDayId: d.id, kind: 'mon', rowId: 'temp', slot: 0, time: '2026-11-25T15:00:00.000Z', value: '38,5', status: 'done', authorInitials: 'АК' });
    expect((await db.events.where('patientDayId').equals(a.id).toArray())).toHaveLength(0);
    expect((await db.events.where('patientDayId').equals(d.id).toArray())).toHaveLength(1);
  });
});

describe('сравнение дат', () => {
  it('более новая дата всегда выше, даже если на ней нет отметок', () => {
    const a = day('a', '2026-11-25');
    const b = day('b', '2026-11-26');
    const counts = { a: countDay(a, [ev('e', 'a')], [], []), b: countDay(b, [], [], []) };
    expect(compareDaysNewest(a, b, counts)).toBeGreaterThan(0); // b first
    expect(sortDaysNewest([a, b], counts)[0].id).toBe('b');
  });
});
