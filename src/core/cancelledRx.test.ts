import 'fake-indexeddb/auto';
import { expect, it } from 'vitest';
import { emptyDay, type MarkEvent, type Prescription } from '../db/db';
import { allTasks, nextRxInHour, overdueCount, overdueSplit, rxSlots, stateOf } from './compute';
import { planItems } from './plan';
import { buildPrintSheet } from './print';
import { buildSummary } from './summary';

const at = (hm: string) => new Date('2026-12-30T' + hm + ':00' + '+03:00').toISOString();
const day = { ...emptyDay('p1', '2026-12-30'), id: 'd1' };
const now = new Date(at('20:30'));
const rx = (o: Partial<Prescription> = {}): Prescription => ({
  id: 'rx1', patientDayId: day.id, drug: 'Тестовый препарат', concentration: '', concUnit: 'мг/мл', doseMgKg: '1',
  route: 'п/к', frequency: 'SID', slots: [7], windowMin: null, prescribedBy: 'ТТ',
  createdAt: at('19:08'), deviceId: 't', cancelledAt: at('19:17'), cancelledBy: 'ТТ', ...o,
});
const mark = (status: 'done' | 'skipped'): MarkEvent => ({
  id: 'm1', patientDayId: day.id, kind: 'rx', rowId: 'rx1', slot: 7, time: at('19:00'),
  value: null, status, ...(status === 'skipped' ? { note: 'Тестовая причина пропуска' } : {}),
  authorInitials: 'ТТ', createdAt: at('19:10'), deviceId: 't',
});
const print = (r: Prescription, events: MarkEvent[]) =>
  buildPrintSheet({ day, patient: undefined, rxs: [r], events, infEvents: [], outcome: null, now, generatedAt: now, defaultWindow: null })
    .gridRows.find(row => row.id === 'rx-' + r.id || row.id === 'proc-' + r.id)!;

it.each([undefined, 'proc' as const])('отменённое в 19:17 назначение на 19:00 без отметки не просрочено (%s)', entryKind => {
  const r = rx({ entryKind });
  expect(rxSlots(r, day.date)).toEqual([]);
  expect(stateOf({ kind: 'rx', rowId: r.id, slot: 7 }, day, [r], [], now, null)).toBe('none');
  expect(allTasks(day, [r]).filter(t => t.kind === 'rx')).toEqual([]);
  const empty = overdueCount(day, [], [], now, null);
  expect(overdueCount(day, [r], [], now, null)).toBe(empty);
  expect(overdueSplit(day, [r], [], now, null).rx).toBe(0);
  expect(nextRxInHour({ kind: 'rx', rowId: 'other', slot: 7 }, day, [r], [], now, null)).toBeNull();
  expect(planItems(day, 'Тест', [r], [], now, null).filter(t => t.kind === 'rx')).toEqual([]);
  expect(buildSummary({ day, rxs: [r], events: [], infEvents: [], drugs: [], now, win: null }).meds).toEqual([]);
  expect(print(r, []).cells[7].kind).toBe('empty');

  const active = rx({ entryKind, cancelledAt: null, cancelledBy: null });
  expect(stateOf({ kind: 'rx', rowId: active.id, slot: 7 }, day, [active], [], now, null)).toBe('overdue');
  expect(overdueSplit(day, [active], [], now, null).rx).toBe(1);
});

it.each([undefined, 'proc' as const])('отметки отменённого назначения остаются видны в том числе в печати (%s)', entryKind => {
  const r = rx({ entryKind });
  for (const status of ['done', 'skipped'] as const) {
    const events = [mark(status)];
    expect(stateOf({ kind: 'rx', rowId: r.id, slot: 7 }, day, [r], events, now, null)).toBe(status);
    expect(overdueSplit(day, [r], events, now, null).rx).toBe(0);
    expect(print(r, events).cells[7].kind).toBe(status);
  }
});

it('назначение, отменённое исходом, сохраняет просрочку до закрытия карты', () => {
  const closed = { ...day, closedAt: at('19:17') };
  const r = rx({ cancelledAt: at('19:17') });
  expect(rxSlots(r, closed.date, closed.closedAt)).toEqual([7]);
  // При закрытии в 19:17 доза 19:00 ещё не была просрочена.
  expect(stateOf({ kind: 'rx', rowId: r.id, slot: 7 }, closed, [r], [], now, null)).toBe('due');
  const later = { ...day, closedAt: at('20:10') };
  const lr = rx({ cancelledAt: at('20:10') });
  expect(stateOf({ kind: 'rx', rowId: lr.id, slot: 7 }, later, [lr], [], now, null)).toBe('overdue');
  // Ручная отмена до исхода по-прежнему без слотов.
  const manual = rx({ cancelledAt: at('19:10') });
  expect(rxSlots(manual, closed.date, closed.closedAt)).toEqual([]);
});
