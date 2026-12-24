import { describe, expect, it } from 'vitest';
import type { MarkEvent } from '../db/db';
import { slotStart } from './day';
import { feedBanAt, feedBanInSlot, feedBanLabel, hasLegacyFeeding, legacyFeedingOther, withLegacyFeeding } from './feeding';
import { MON_ROWS } from './rows';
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

  it('запрет ставится в строке «Аппетит», строки «Кормление» больше нет', () => {
    expect(MON_ROWS.some(r => r.id === 'feeding')).toBe(false);
    expect(MON_ROWS.some(r => r.id === 'appetite')).toBe(true);
  });
});

describe('отметки убранной строки «Кормление»', () => {
  const mon = (rowId: string, slot: number, value: string, min: number, status = 'done'): MarkEvent => ({
    id: `${rowId}-${slot}-${min}`, patientDayId: 'd1', kind: 'mon', rowId, slot, time: at(slot).toISOString(),
    value, status: status as MarkEvent['status'], authorInitials: 'АХ', createdAt: new Date(at(slot).getTime() + min * 60000).toISOString(), deviceId: 'x',
  });
  const appetite = (evs: MarkEvent[], slot: number) => withLegacyFeeding(evs).filter(e => e.kind === 'mon' && e.rowId === 'appetite' && e.slot === slot)
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt)).at(-1);

  it('видны в «Аппетите», если там пусто', () => {
    const a = appetite([mon('feeding', 3, '+', 1)], 3);
    expect(a?.status).toBe('done');
    expect(a?.value).toBe('+');
    expect(hasLegacyFeeding([mon('feeding', 3, '+', 1)], 3)).toBe(true);
  });
  it('не перекрывают свою отметку «Аппетита», а при другом значении показываются рядом', () => {
    const same = [mon('feeding', 3, '+', 1), mon('appetite', 3, '+', 2)];
    expect(appetite(same, 3)?.id).toBe('appetite-3-2');
    expect(legacyFeedingOther(same, 'd1', 3)).toBeNull();
    const diff = [mon('appetite', 3, '+', 1), mon('feeding', 3, '−', 2)];
    expect(appetite(diff, 3)?.value).toBe('+');
    expect(legacyFeedingOther(diff, 'd1', 3)).toBe('−');
  });
  it('удалённая отметка «Кормления» не появляется', () => {
    expect(appetite([mon('feeding', 3, '+', 1), mon('feeding', 3, '', 2, 'void')], 3)).toBeUndefined();
  });
});
