import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { addEvent, db, emptyDay, voidMonSlot, voidSingleMon, type MarkEvent } from './db';
import { buildPrintSheet } from '../core/print';
import { buildSummary } from '../core/summary';

const bp = { sys: '150', dia: '90', map: '110', mapManual: false };
let day = emptyDay('p1', '2026-12-22');

beforeEach(async () => {
  await db.delete();
  await db.open();
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-22T12:00:00Z'));
  day = emptyDay('p1', '2026-12-22');
  await db.days.add(day);
});
afterEach(() => { vi.useRealTimers(); });

const put = (rowId: string, slot: number, value: MarkEvent['value'], over: Partial<MarkEvent> = {}) =>
  addEvent({ patientDayId: day.id, kind: 'mon', rowId, slot, time: '2026-12-22T12:00:00Z', value, status: 'done', authorInitials: 'ТТ', ...over });

async function view() {
  const events = await db.events.where('patientDayId').equals(day.id).toArray();
  const now = new Date('2026-12-22T12:00:00Z');
  const print = buildPrintSheet({ day, patient: undefined, rxs: [], events, infEvents: [], outcome: null, now, generatedAt: now, defaultWindow: null });
  const summary = buildSummary({ day, rxs: [], events, infEvents: [], drugs: [], now, win: null });
  const cell = (row: string, slot: number) => print.gridRows.find(r => r.id === 'mon-' + row)?.cells[slot].text ?? '';
  return { events, print, summary, cell };
}

describe('удаление ошибочной переоценки', () => {
  it('снимает перенесённое давление, оставляет пустую ячейку и след в истории', async () => {
    const original = await put('bp', 2, bp, { carried: true, note: 'перенесённое давление' });
    expect((await view()).summary.vitals.find(v => v.id === 'bp')?.value).toContain('150/90');

    const v = await voidSingleMon(day.id, 'bp', 2, 'ВР');
    const s = await view();
    expect(s.cell('bp', 2)).toBe('');
    expect(s.summary.vitals.find(x => x.id === 'bp')?.value).toBe('—');
    expect(s.print.notes.some(n => n.text?.includes('перенесённое давление'))).toBe(false);
    expect(v).toMatchObject({ status: 'void', value: null, authorInitials: 'ВР', rowId: 'bp', slot: 2 });
    expect(s.events.find(e => e.id === original.id)?.value).toEqual(bp);
    await expect(voidSingleMon(day.id, 'bp', 2, ' ')).rejects.toThrow();
  });
  it('очищает все показатели и заметки часа, не затрагивая другие часы, назначения и запреты', async () => {
    await put('temp', 1, '38,4', { note: 'другой час' });
    await put('bp', 2, bp, { carried: true, note: 'ошибочная переоценка' });
    await put('pulse', 2, '120');
    await put('feeding', 2, 'было');
    await put('note', 2, 'отдельная заметка', { note: 'отдельная заметка' });
    await put('rr', 3, '24');
    await put('rx1', 2, '1', { kind: 'rx' });
    await put('feed', 2, 'ban', { kind: 'note' });
    await put('labs', 2, 'анализ', { kind: 'lab' });
    const other = emptyDay('p2', '2026-12-22');
    await db.days.add(other);
    await put('bp', 2, bp, { patientDayId: other.id });

    const before = await db.events.toArray();
    await voidMonSlot(day.id, 2, 'ВР');
    const s = await view();
    for (const row of ['bp', 'pulse', 'appetite', 'feeding']) expect(s.cell(row, 2)).toBe('');
    expect(s.cell('temp', 1)).toBe('38,4');
    expect(s.cell('rr', 3)).toBe('24');
    expect(s.summary.vitals.find(v => v.id === 'bp')?.value).toBe('—');
    expect(s.summary.vitals.find(v => v.id === 'pulse')?.value).toBe('—');
    expect(s.print.notes.map(n => n.text)).toContain('другой час');
    expect(s.print.notes.map(n => n.text)).not.toContain('ошибочная переоценка');
    expect(s.print.notes.map(n => n.text)).not.toContain('отдельная заметка');

    const voids = s.events.filter(e => e.status === 'void');
    expect(voids.map(e => e.rowId).sort()).toEqual(['bp', 'feeding', 'note', 'pulse']);
    expect(voids.every(e => e.slot === 2 && e.authorInitials === 'ВР' && e.kind === 'mon')).toBe(true);
    const after = await db.events.toArray();
    expect(after.length).toBe(before.length + 4);
    for (const e of before) expect(after.find(x => x.id === e.id)).toEqual(e);

    await voidMonSlot(day.id, 2, 'ВР');
    expect(await db.events.count()).toBe(after.length);

    await put('bp', 2, { ...bp, sys: '140' });
    expect((await view()).cell('bp', 2)).toContain('140/90');
  });
});
