import { expect, it } from 'vitest';
import { dayKeyFor, dayStart, hhmm, nextDayKey, slotStart, ymd } from './day';
import { timeNear } from './orders';
import { timeNearSlot } from '../ui/sheets';
import { formatGeneratedAt } from './print';

it('сутки и отображение времени — по Europe/Simferopol в любом поясе браузера', () => {
  expect(dayStart('2026-12-30').toISOString()).toBe('2026-12-30T09:00:00.000Z');
  expect(slotStart('2026-12-30', 12).toISOString()).toBe('2026-12-30T21:00:00.000Z');
  expect(nextDayKey('2026-12-31')).toBe('2027-01-01');
  const night = new Date('2026-12-30T21:02:00.000Z');
  expect(dayKeyFor(night)).toBe('2026-12-30');
  expect(ymd(night)).toBe('2026-12-31');
  expect(hhmm(night)).toBe('00:02');
  expect(dayKeyFor(new Date('2026-12-31T09:00:00.000Z'))).toBe('2026-12-31');
  expect(formatGeneratedAt(night)).toBe('31.12.2026 00:02');
  expect(timeNear(night, '23:58').toISOString()).toBe('2026-12-30T20:58:00.000Z');
  expect(timeNearSlot('2026-12-30', 11, '23:58').toISOString()).toBe('2026-12-30T20:58:00.000Z');
});
