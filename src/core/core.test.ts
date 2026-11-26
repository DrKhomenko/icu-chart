import { describe, expect, it } from 'vitest';
import { calcMap, makeBp } from './vitals';
import { cellState, latestMark } from './state';
import { applyCarryForward, previousValues } from './carry';
import { catheterDay, dayKeyFor, dayStart, HOURS, hourLabel, isNightSlot, minutesIntoDay, slotIndexOf, slotStart, slotsEvery } from './day';
import { parseWeight, validateMark, canCalcDose } from './validate';
import { nextRxInHour, overdueCount } from './compute';
import { emptyDay, type MarkEvent, type Prescription } from '../db/db';

describe('МАД', () => {
  it('round((САД+2×ДАД)/3)', () => {
    expect(calcMap(120, 80)).toBe(93);
    expect(calcMap('100', '61')).toBe(74);
    expect(calcMap('', 80)).toBeNull();
    expect(calcMap(0, 80)).toBeNull();
  });
  it('ручной МАД не перезаписывается', () => {
    expect(makeBp('120', '80', '')).toEqual({ sys: '120', dia: '80', map: '93', mapManual: false });
    expect(makeBp('120', '80', '90')).toEqual({ sys: '120', dia: '80', map: '90', mapManual: true });
  });
});

describe('сутки 12:00 → 11:00', () => {
  it('до полудня — вчерашний лист', () => {
    expect(dayKeyFor(new Date(2026, 10, 26, 11, 59))).toBe('2026-11-25');
    expect(dayKeyFor(new Date(2026, 10, 26, 12, 0))).toBe('2026-11-26');
    expect(dayKeyFor(new Date(2026, 11, 1, 3, 0))).toBe('2026-11-30');
  });
  it('клетки и границы', () => {
    expect(HOURS[0]).toBe(12); expect(HOURS[12]).toBe(0); expect(HOURS[23]).toBe(11);
    expect(slotStart('2026-11-25', 23).getTime()).toBe(new Date(2026, 10, 26, 11, 0).getTime());
    expect(slotIndexOf('2026-11-25', new Date(2026, 10, 26, 11, 59))).toBe(23);
    expect(slotIndexOf('2026-11-25', new Date(2026, 10, 26, 12, 0))).toBeNull();
    expect(slotIndexOf('2026-11-25', new Date(2026, 10, 25, 11, 59))).toBeNull();
    expect(minutesIntoDay('2026-11-25', new Date(2026, 10, 25, 13, 30))).toBe(90);
    expect(dayStart('2026-12-31').getHours()).toBe(12);
    expect(hourLabel(12)).toBe('24');
  });
  it('ночь 18–06 затенена', () => {
    expect(isNightSlot(HOURS.indexOf(18))).toBe(true);
    expect(isNightSlot(HOURS.indexOf(6))).toBe(true);
    expect(isNightSlot(HOURS.indexOf(7))).toBe(false);
    expect(isNightSlot(HOURS.indexOf(17))).toBe(false);
  });
  it('кратность задаёт врач, без неё слотов нет', () => {
    expect(slotsEvery(null, 12)).toEqual([]);
    expect(slotsEvery(6, 12)).toEqual([0, 6, 12, 18]);
    expect(slotsEvery(8, 2)).toEqual([14, 22]);
  });
  it('день катетера', () => {
    expect(catheterDay('2026-11-25', '2026-11-25')).toBe(1);
    expect(catheterDay('2026-11-25', '2026-11-27')).toBe(3);
    expect(catheterDay('', '2026-11-27')).toBeNull();
  });
});

describe('состояние кружка', () => {
  const s = new Date(2026, 10, 25, 16, 0);
  const at = (h: number, m = 0) => new Date(2026, 10, 25, h, m);
  it('без окна — весь час клетки', () => {
    expect(cellState({ planned: true, slotStart: s, now: at(15, 59), marks: [] })).toBe('planned');
    expect(cellState({ planned: true, slotStart: s, now: at(16, 0), marks: [] })).toBe('due');
    expect(cellState({ planned: true, slotStart: s, now: at(16, 59), marks: [] })).toBe('due');
    expect(cellState({ planned: true, slotStart: s, now: at(17, 0), marks: [] })).toBe('overdue');
  });
  it('окно ±N минут', () => {
    expect(cellState({ planned: true, slotStart: s, windowMin: 30, now: at(15, 30), marks: [] })).toBe('due');
    expect(cellState({ planned: true, slotStart: s, windowMin: 30, now: at(16, 30), marks: [] })).toBe('overdue');
  });
  it('отметки и отмена отметки', () => {
    const done = { status: 'done' as const, createdAt: '2026-11-25T13:05:00Z' };
    const skip = { status: 'skipped' as const, createdAt: '2026-11-25T13:06:00Z' };
    const voided = { status: 'void' as const, createdAt: '2026-11-25T13:07:00Z' };
    expect(cellState({ planned: true, slotStart: s, now: at(20), marks: [done] })).toBe('done');
    expect(cellState({ planned: true, slotStart: s, now: at(20), marks: [done, skip] })).toBe('skipped');
    expect(cellState({ planned: true, slotStart: s, now: at(20), marks: [done, voided] })).toBe('overdue');
    expect(latestMark([voided, done])).toBeNull();
    expect(cellState({ planned: false, slotStart: s, now: at(20), marks: [] })).toBe('none');
  });
});

describe('перенос прошлых значений', () => {
  const ev = (rowId: string, slot: number, value: string, createdAt = '2026-11-25T10:00:00Z') => ({ rowId, slot, value, status: 'done', createdAt });
  it('берётся последнее до часа', () => {
    const prev = previousValues([ev('pulse', 2, '120'), ev('pulse', 4, '130'), ev('pulse', 6, '999'), ev('temp', 1, '38.5')], 5);
    expect(prev).toEqual({ pulse: '130', temp: '38.5' });
  });
  it('пустое поле получает прошлое значение, введённое — своё, очищенное — ничего', () => {
    const r = applyCarryForward(['pulse', 'temp', 'rr', 'stool'], { pulse: '', temp: '39.0' }, { pulse: '130', temp: '38.5', stool: '+' }, new Set(['stool']));
    expect(r).toEqual([{ rowId: 'pulse', value: '130', carried: true }, { rowId: 'temp', value: '39.0', carried: false }]);
  });
});

describe('проверки', () => {
  it('вес обязателен и больше 0', () => {
    expect(parseWeight('')).toEqual({ ok: false, error: 'Введите вес' });
    expect(parseWeight('0').ok).toBe(false);
    expect(parseWeight('-1').ok).toBe(false);
    expect(parseWeight('9,7')).toEqual({ ok: true, kg: 9.7 });
    expect(canCalcDose(0)).toBe(false); expect(canCalcDose(null)).toBe(false); expect(canCalcDose(9.7)).toBe(true);
  });
  it('«пропущено» требует причину, отметка — инициалы', () => {
    expect(validateMark({ status: 'skipped', reason: ' ', authorInitials: 'АК' })).toMatch(/причина/);
    expect(validateMark({ status: 'skipped', reason: 'спит', authorInitials: 'АК' })).toBeNull();
    expect(validateMark({ status: 'done', authorInitials: '' })).toMatch(/инициалы/);
  });
  it('«сделано» требует фактическую дозу или объём, мониторинг это не затрагивает', () => {
    expect(validateMark({ status: 'done', authorInitials: 'АК' })).toMatch(/доз/);
    expect(validateMark({ status: 'done', authorInitials: 'АК', dose: ' ' })).toMatch(/доз/);
    expect(validateMark({ status: 'done', authorInitials: 'АК', dose: '0,47 мл' })).toBeNull();
    expect(validateMark({ status: 'skipped', reason: 'спит', authorInitials: 'АК' })).toBeNull();
  });
});

describe('проход по часу и просрочки', () => {
  const day = { ...emptyDay('p', '2026-11-25'), rowFreq: { temp: { everyH: 6, fromHour: 12 } } };
  const rx = (id: string, slots: number[]): Prescription => ({ id, patientDayId: day.id, drug: id, concentration: '', concUnit: '', doseMgKg: '', route: '', frequency: '', slots, windowMin: null, prescribedBy: 'ВР', createdAt: '', deviceId: 'd', cancelledAt: null, cancelledBy: null });
  const rxs = [rx('a', [4]), rx('b', [4]), rx('c', [4, 10])];
  const mark = (rowId: string, slot: number): MarkEvent => ({ id: rowId + slot, patientDayId: day.id, kind: 'rx', rowId, slot, time: '', value: null, status: 'done', authorInitials: 'АК', createdAt: '2026-11-25T14:00:00Z', deviceId: 'd' });
  const now = new Date(2026, 10, 25, 16, 30);
  it('после отметки — следующее открытое назначение того же часа', () => {
    expect(nextRxInHour({ kind: 'rx', rowId: 'a', slot: 4 }, day, rxs, [mark('a', 4)], now, null)?.rowId).toBe('b');
    expect(nextRxInHour({ kind: 'rx', rowId: 'b', slot: 4 }, day, rxs, [mark('a', 4), mark('b', 4)], now, null)?.rowId).toBe('c');
    expect(nextRxInHour({ kind: 'rx', rowId: 'c', slot: 4 }, day, rxs, [mark('a', 4), mark('b', 4), mark('c', 4)], now, null)).toBeNull();
  });
  it('счётчик просрочек: назначения и измерения', () => {
    const later = new Date(2026, 10, 25, 17, 30); // клетки 12:00 (темп) и 16:00 (a,b,c) прошли
    expect(overdueCount(day, rxs, [mark('a', 4)], later, null)).toBe(3); // b, c, температура 12:00
    const cancelled = [{ ...rxs[2], cancelledAt: new Date(2026, 10, 25, 15, 0).toISOString() }, rxs[0], rxs[1]];
    expect(overdueCount(day, cancelled, [mark('a', 4)], later, null)).toBe(2);
  });
});
