import { describe, expect, it } from 'vitest';
import type { MarkEvent } from '../db/db';
import { slotStart } from './day';
import { feedBanAt, feedBanInSlot, feedBanLabel } from './feeding';
import { statusNotes } from './statusNotes';

const D = '2026-12-24';
const ev = (value: 'ban' | 'lift', time: Date, extra: Partial<MarkEvent> = {}): MarkEvent => ({
  id: `${value}-${time.toISOString()}`, patientDayId: 'd1', kind: 'note', rowId: 'feed', slot: 0, time: time.toISOString(),
  value, status: 'done', authorInitials: 'АХ', createdAt: time.toISOString(), deviceId: 'x', ...extra,
});
const at = (slot: number, day = D) => slotStart(day, slot);

describe('запрет на кормление', () => {
  it('действует с часа начала до снятия и переходит через 12:00', () => {
    const evs = [ev('ban', at(8), { note: 'подготовка к анестезии' })]; // 20:00
    expect(feedBanInSlot(evs, D, 7)).toBeNull();
    expect(feedBanInSlot(evs, D, 8)).toBeTruthy();
    expect(feedBanLabel(feedBanAt(evs, at(10))!, D)).toBe('Не кормить с 20:00');
    const next = '2026-12-25';
    expect(feedBanInSlot(evs, next, 0)).toBeTruthy();
    expect(feedBanLabel(feedBanAt(evs, at(2, next))!, next)).toBe('Не кормить с 24.12 20:00');
    const lifted = [...evs, ev('lift', at(3, next))];
    expect(feedBanAt(lifted, at(4, next))).toBeNull();
    expect(feedBanInSlot(lifted, next, 2)).toBeTruthy();
    expect(feedBanInSlot(lifted, next, 4)).toBeNull();
  });
  it('запрет не попадает в ленту заметок по состоянию', () => {
    expect(statusNotes([ev('ban', at(8), { note: 'подготовка к анестезии' })])).toEqual([]);
  });
});
