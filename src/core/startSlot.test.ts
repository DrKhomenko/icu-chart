import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import { admitStart, dayDisplayStart, dayKeyFor, ruDate, visibleSlots, hourRowOffset } from './day';
import { createNextDay, createPatientDay, db } from '../db/db';

const at = (d: number, h: number, m: number) => new Date(Date.UTC(2026, 11, d, h, m) - 3 * 3600000);

describe('День 1 с часа создания карты', () => {
  it('09:30 28.12 → сутки 27.12, startSlot 21, на экране настоящая дата 28.12, клетки 9, 10, 11', () => {
    const a = admitStart(at(28, 9, 30));
    expect(a).toEqual({ date: '2026-12-27', startSlot: 21 });
    const st = dayDisplayStart(a.date, a.startSlot)!;
    expect(ruDate(st.date)).toBe('28.12.26');
    expect(st.hour).toBe(9);
    expect(visibleSlots(a.startSlot!, false, 0)).toEqual([21, 22, 23]);
    expect(visibleSlots(a.startSlot!, true, 19)).toEqual([21, 22, 23]);
  });
  it('16:20 28.12 → startSlot 4, дата 28.12; окно 6 ч не раньше начала', () => {
    const a = admitStart(at(28, 16, 20));
    expect(a).toEqual({ date: '2026-12-28', startSlot: 4 });
    expect(dayDisplayStart(a.date, a.startSlot)).toEqual({ date: '2026-12-28', hour: 16 });
    expect(visibleSlots(4, false, 0)).toEqual(Array.from({ length: 20 }, (_, i) => i + 4));
    expect(visibleSlots(4, true, 2)).toEqual([4, 5, 6, 7, 8, 9]);
    expect(visibleSlots(4, true, 18)).toEqual([18, 19, 20, 21, 22, 23]);
  });
  it('ровно 12:00 и старые листы без startSlot — полная сетка', () => {
    expect(admitStart(at(28, 12, 0))).toEqual({ date: '2026-12-28' });
    expect(dayDisplayStart('2026-12-28', undefined)).toBeNull();
    expect(dayDisplayStart('2026-12-28', 0)).toBeNull();
    expect(visibleSlots(0, false, 0)).toHaveLength(24);
    expect(visibleSlots(0, true, 0)).toEqual([0, 1, 2, 3, 4, 5]);
  });
  it('День 2 не наследует startSlot Дня 1', async () => {
    const a = admitStart(at(28, 9, 30));
    const d1 = await createPatientDay({ code: '', name: 'Тест', species: 'собака' }, a.date, { startSlot: a.startSlot });
    expect((await db.days.get(d1.id))!.startSlot).toBe(21);
    const d2 = await createNextDay(d1, '2026-12-28');
    expect(d2.startSlot).toBeUndefined();
    expect((await db.days.get(d2.id))!.startSlot).toBeUndefined();
    expect(dayKeyFor(at(28, 12, 0))).toBe(d2.date);
  });
});

it('строка часов остаётся под шапкой при прокрутке страницы', () => {
  expect(hourRowOffset(60, 300)).toBe(0);
  expect(hourRowOffset(60, -240)).toBe(300);
});
