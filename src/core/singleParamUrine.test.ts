import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import { db, emptyDay, saveSingleMon, voidSingleMon, type MarkEvent } from '../db/db';
import { monSlots, rowFreqLabel } from './compute';
import { buildPrintSheet, formatMonPrint } from './print';
import { calcDiuresisMlKgH, formatUrineValue, parseUrine, prevUrineSlot, urineCellDisplay } from './urine';

const mkEv = (over: Partial<MarkEvent>): MarkEvent => ({
  id: over.id ?? Math.random().toString(16).slice(2),
  patientDayId: over.patientDayId ?? 'd1',
  kind: over.kind ?? 'mon',
  rowId: over.rowId ?? 'urine',
  slot: over.slot ?? 0,
  time: over.time ?? '2026-12-22T12:00:00.000Z',
  value: over.value ?? null,
  status: over.status ?? 'done',
  authorInitials: over.authorInitials ?? 'АК',
  createdAt: over.createdAt ?? '2026-12-22T12:00:00.000Z',
  deviceId: 'dev1',
  ...over,
});

describe('single-parameter entry and void', () => {
  beforeEach(async () => {
    await db.delete();
    await db.open();
  });

  it('saves only the target parameter with carried:false and leaves sibling parameters untouched', async () => {
    const day = emptyDay('p1', '2026-12-22');
    await db.days.add(day);

    // Prior hour measurement for temp & pulse (must NOT be carried forward into slot 2)
    await saveSingleMon({ day, rowId: 'temp', slot: 0, value: '38,4', authorInitials: 'АК', time: new Date('2026-12-22T12:05:00+03:00') });
    await saveSingleMon({ day, rowId: 'pulse', slot: 0, value: '110', authorInitials: 'АК', time: new Date('2026-12-22T12:05:00+03:00') });
    // Existing sibling measurement at slot 2
    await saveSingleMon({ day, rowId: 'rr', slot: 2, value: '24', authorInitials: 'АК', time: new Date('2026-12-22T14:05:00+03:00') });

    // Single-parameter entry for temp at slot 2
    const saved = await saveSingleMon({ day, rowId: 'temp', slot: 2, value: '38,9', authorInitials: 'ВР', time: new Date('2026-12-22T14:10:00+03:00') });
    expect(saved.carried).toBe(false);
    expect(saved.rowId).toBe('temp');
    expect(saved.slot).toBe(2);
    expect(saved.value).toBe('38,9');

    const atSlot2 = (await db.events.where('patientDayId').equals(day.id).toArray())
      .filter(e => e.slot === 2)
      .sort((a, b) => a.rowId.localeCompare(b.rowId));
    expect(atSlot2.map(e => [e.rowId, e.value])).toEqual([
      ['rr', '24'],
      ['temp', '38,9'],
    ]);
  });

  it('voidSingleMon voids only the target cell and hides it in print sheet', async () => {
    const day = emptyDay('p1', '2026-12-22');
    await db.days.add(day);

    const e1 = await saveSingleMon({ day, rowId: 'temp', slot: 2, value: '39,5', authorInitials: 'АК' });
    const e2 = await saveSingleMon({ day, rowId: 'rr', slot: 2, value: '28', authorInitials: 'АК' });
    // Ensure void has strictly newer createdAt
    await new Promise(r => setTimeout(r, 5));
    const v = await voidSingleMon(day.id, 'temp', 2, 'АК');
    expect(v.status).toBe('void');
    expect(e1.rowId).toBe('temp');
    expect(e2.rowId).toBe('rr');

    const all = await db.events.where('patientDayId').equals(day.id).toArray();
    const sheet = buildPrintSheet({
      day, patient: undefined, rxs: [], events: all, infEvents: [], outcome: null,
      now: new Date('2026-12-22T15:00:00+03:00'), generatedAt: new Date('2026-12-22T15:00:00+03:00'), defaultWindow: null,
    });
    // Voided temp row has no remaining entries so filterEmptyPrintRows omits it completely
    expect(sheet.gridRows.find(r => r.id === 'mon-temp')).toBeUndefined();
    const rrRow = sheet.gridRows.find(r => r.id === 'mon-rr')!;
    expect(rrRow.cells[2].text).toBe('28');
  });
});

describe('single-parameter scheduling', () => {
  it('supports independent interval and custom-hour schedules per parameter', () => {
    const day = {
      ...emptyDay('p1', '2026-12-22'),
      rowFreq: {
        temp: { everyH: 4, fromHour: 14 },
        urine: { everyH: null, fromHour: null, slots: [6, 12, 18] },
      },
    };
    expect(monSlots(day, 'temp')).toEqual([2, 6, 10, 14, 18, 22]);
    expect(monSlots(day, 'urine')).toEqual([6, 12, 18]);
    expect(monSlots(day, 'pulse')).toEqual([]);
    expect(rowFreqLabel(day.rowFreq.temp)).toEqual({ full: 'каждые 4 ч с 14:00', short: ' · 4 ч' });
    expect(rowFreqLabel(day.rowFreq.urine)).toEqual({ full: 'в 18, 0, 6', short: ' · 3×' });
  });
});

describe('urination and diuresis', () => {
  it('parses and formats −, +, legacy words, and volume in ml (with optional hours)', () => {
    expect(parseUrine('−')).toEqual({ kind: 'no' });
    expect(parseUrine('не было')).toEqual({ kind: 'no' });
    expect(parseUrine('+')).toEqual({ kind: 'yes' });
    expect(parseUrine('было')).toEqual({ kind: 'yes' });
    expect(parseUrine('45 мл')).toEqual({ kind: 'ml', ml: 45 });
    expect(parseUrine('12,5 мл / 2 ч')).toEqual({ kind: 'ml', ml: 12.5, hours: 2 });

    expect(formatUrineValue({ kind: 'no' })).toBe('−');
    expect(formatUrineValue({ kind: 'yes' })).toBe('+');
    expect(formatUrineValue({ kind: 'ml', ml: 45 })).toBe('45 мл');
    expect(formatUrineValue({ kind: 'ml', ml: 45, hours: 4 })).toBe('45 мл / 4 ч');
  });

  it('computes ml/kg/h cleanly and ignores non-urination (−) and voided slots for interval', () => {
    expect(calcDiuresisMlKgH(45, 7.5, 4)).toBeCloseTo(1.5, 5);
    expect(calcDiuresisMlKgH(45, null, 4)).toBeNull();
    expect(calcDiuresisMlKgH(45, 7.5, 0)).toBeNull();

    const events: MarkEvent[] = [
      mkEv({ slot: 2, value: '+', createdAt: '2026-12-22T14:00:00Z' }),
      mkEv({ slot: 4, value: '−', createdAt: '2026-12-22T16:00:00Z' }),
      mkEv({ slot: 5, value: '20 мл', createdAt: '2026-12-22T17:00:00Z' }),
      mkEv({ slot: 5, value: null, status: 'void', createdAt: '2026-12-22T17:01:00Z' }),
      mkEv({ slot: 6, value: '45 мл', createdAt: '2026-12-22T18:00:00Z' }),
    ];
    // Slot 4 is '−' and slot 5 is voided, so previous urination before slot 6 is slot 2 (4 hours earlier)
    expect(prevUrineSlot(events, 6)).toBe(2);

    expect(urineCellDisplay('−')).toEqual({ main: '−' });
    expect(urineCellDisplay('было')).toEqual({ main: '+' });
    expect(urineCellDisplay('45 мл', { slot: 6, weightKg: 7.5, events })).toEqual({ main: '45 мл', sub: '1,5 мл/кг/ч' });
    expect(urineCellDisplay('45 мл / 3 ч', { slot: 6, weightKg: 10, events: [] })).toEqual({ main: '45 мл', sub: '1,5 мл/кг/ч' });
    expect(urineCellDisplay('45 мл', { slot: 6, weightKg: null, events })).toEqual({ main: '45 мл', sub: undefined });
  });

  it('renders urination and diuresis consistently in PDF print formatter', () => {
    const events: MarkEvent[] = [
      mkEv({ kind: 'weight', rowId: 'weight', slot: 0, value: '7.5', createdAt: '2026-12-22T12:00:00Z' }),
      mkEv({ slot: 2, value: '+', createdAt: '2026-12-22T14:00:00Z' }),
      mkEv({ slot: 4, value: '−', createdAt: '2026-12-22T16:00:00Z' }),
      mkEv({ slot: 6, value: '45 мл', createdAt: '2026-12-22T18:00:00Z' }),
    ];
    expect(formatMonPrint('−', 'urine')).toEqual({ text: '−', sub: undefined, oor: false });
    expect(formatMonPrint('+', 'urine')).toEqual({ text: '+', sub: undefined, oor: false });
    expect(formatMonPrint('45 мл', 'urine', undefined, { slot: 6, weightKg: 7.5, events })).toEqual({ text: '45 мл', sub: '1,5 мл/кг/ч', oor: false });

    const sheet = buildPrintSheet({
      day: emptyDay('p1', '2026-12-22'), patient: undefined, rxs: [], events, infEvents: [], outcome: null,
      now: new Date('2026-12-22T19:00:00+03:00'), generatedAt: new Date('2026-12-22T19:00:00+03:00'), defaultWindow: null,
    });
    const row = sheet.gridRows.find(r => r.id === 'mon-urine')!;
    expect(row.cells[2].text).toBe('+');
    expect(row.cells[4].text).toBe('−');
    expect(row.cells[6].text).toBe('45 мл');
    expect(row.cells[6].sub).toBe('1,5 мл/кг/ч');
  });
});
