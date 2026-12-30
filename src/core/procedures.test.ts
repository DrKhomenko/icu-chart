import { describe, expect, it } from 'vitest';
import type { MarkEvent, PatientDay, Prescription } from '../db/db';
import {
  formatProcMarkValue, formatProcMl, isProcedure, parseProcVolumeMl,
  PROCEDURE_PRESETS, procTotalMl,
} from './procedures';
import { givenMarks } from './halfDayBilling';
import { buildSummary } from './summary';
import { buildPrintSheet, filterEmptyPrintRows } from './print';
import { buildEnoteBillingSummary, buildEnoteDaySummary } from './enoteExport';
import { buildEnoteShiftSummary } from './enoteShift';

const DAY: PatientDay = {
  id: 'd1', patientId: 'p1', date: '2026-12-28',
  hospitalDay: '1', status: 'стабильный', doctor: 'АХ', problems: 'Пиоторакс', chronic: '', allergies: '', attention: '', infusion: { solution: '', rate: '', additives: '' },
  catheter: { type: '', size: '', placement: '', placedOn: '', placedBy: '' },
  diet: { diet: '', dailyVolume: '', feedings: '', portion: '', percentRer: '', water: '' },
  rowFreq: {}, createdAt: '2026-12-28T09:00:00Z', deviceId: 'dev1',
};

const mkRx = (over: Partial<Prescription>): Prescription => ({
  id: 'rx1', patientDayId: 'd1', drug: 'Синулокс', concentration: '50', concUnit: 'мг/мл',
  doseMgKg: '12.5', route: 'п/к', frequency: '2 р/сут', freqKind: 'timed', slots: [0, 12],
  windowMin: null, prescribedBy: 'АХ', createdAt: '2026-12-28T09:00:00Z', deviceId: 'dev1',
  cancelledAt: null, cancelledBy: null, ...over,
});

const mkEv = (over: Partial<MarkEvent>): MarkEvent => ({
  id: 'e1', patientDayId: 'd1', kind: 'rx', rowId: 'p-drain', slot: 0,
  time: '2026-12-28T12:15:00+03:00', value: '12 мл · серозн.', status: 'done',
  authorInitials: 'АХ', createdAt: '2026-12-28T12:15:00Z', deviceId: 'dev1', ...over,
});

describe('procedures', () => {
  it('lists all 9 approved presets with drain tracking volume by default', () => {
    expect(PROCEDURE_PRESETS).toHaveLength(9);
    expect(PROCEDURE_PRESETS).toContainEqual({ label: 'УЗИ', trackVolume: false });
    expect(PROCEDURE_PRESETS).toContainEqual({ label: 'ЭхоКГ', trackVolume: false });
    expect(PROCEDURE_PRESETS[0]).toEqual({ label: 'Отбор из дренажа', trackVolume: true });
    expect(PROCEDURE_PRESETS.map(p => p.label)).toContain('Небулайзер / ингаляция');
    expect(PROCEDURE_PRESETS.map(p => p.label)).toContain('Фото / видео владельцам');
  });

  it('parses and formats procedure volumes and sums latest non-void marks', () => {
    expect(parseProcVolumeMl('12 мл · серозн.')).toBe(12);
    expect(parseProcVolumeMl('8,5 мл')).toBe(8.5);
    expect(parseProcVolumeMl('0 мл')).toBe(0);
    expect(parseProcVolumeMl('✓')).toBeNull();
    expect(formatProcMarkValue('12.5', 'геморр.')).toBe('12,5 мл · геморр.');
    expect(formatProcMarkValue('', '')).toBe('✓');
    expect(formatProcMl(20.5)).toBe('20,5 мл');

    const evs: MarkEvent[] = [
      mkEv({ id: 'e1', slot: 0, value: '12 мл · серозн.', createdAt: '2026-12-28T12:15:00Z' }),
      mkEv({ id: 'e2', slot: 3, value: '8,5 мл', createdAt: '2026-12-28T15:10:00Z' }),
      // voided slot should not count
      mkEv({ id: 'e3', slot: 6, value: '50 мл', createdAt: '2026-12-28T18:05:00Z' }),
      mkEv({ id: 'e4', slot: 6, value: null, status: 'void', createdAt: '2026-12-28T18:06:00Z' }),
    ];
    expect(procTotalMl('p-drain', evs)).toBe(20.5);
  });

  it('excludes procedures from half-day billing and E-note billing summary', () => {
    const drug = mkRx({ id: 'r-drug', drug: 'Синулокс' });
    const proc = mkRx({ id: 'p-drain', drug: 'Отбор из дренажа', entryKind: 'proc', trackVolume: true, route: 'грудной левый', concentration: '', concUnit: '', doseMgKg: '' });
    expect(isProcedure(drug)).toBe(false);
    expect(isProcedure(proc)).toBe(true);

    const evs: MarkEvent[] = [
      mkEv({ id: 'e1', rowId: 'r-drug', slot: 0, time: '2026-12-28T12:10:00+03:00', value: '1 мл' }),
      mkEv({ id: 'e2', rowId: 'p-drain', slot: 0, time: '2026-12-28T12:15:00+03:00', value: '12 мл' }),
    ];
    const from = new Date('2026-12-28T09:00:00+03:00');
    const to = new Date('2026-12-28T19:00:00+03:00');
    const billed = givenMarks([drug, proc], evs, from, to);
    expect(billed.map(b => b.rx.id)).toEqual(['r-drug']);

    const billText = buildEnoteBillingSummary([drug, proc], { infusions: [] }, evs);
    expect(billText).toContain('Синулокс');
    expect(billText).not.toContain('Отбор из дренажа');
  });

  it('keeps Манипуляции out of print when empty and renders separate section + ml totals when present', () => {
    const now = new Date('2026-12-28T16:00:00+03:00');
    const drug = mkRx({ id: 'r-drug', drug: 'Синулокс' });
    const emptyModel = buildPrintSheet({
      day: DAY, patient: { id: 'p1', name: 'Барсик', species: 'кот', ageYears: '3', ownerName: 'Иванов', code: '1', createdAt: DAY.createdAt, deviceId: 'dev1' },
      rxs: [drug], events: [], infEvents: [], outcome: null, drugs: [], now, defaultWindow: 30, generatedAt: now,
    });
    expect(emptyModel.gridRows.some(r => r.id === 'sec-proc' || r.kind === 'proc')).toBe(false);

    const proc = mkRx({ id: 'p-drain', drug: 'Отбор из дренажа', entryKind: 'proc', trackVolume: true, route: 'грудной левый', frequency: '4 р/сут', slots: [0, 3, 12, 18], concentration: '', concUnit: '', doseMgKg: '' });
    const evs: MarkEvent[] = [
      mkEv({ id: 'e1', rowId: 'p-drain', slot: 0, time: '2026-12-28T12:15:00+03:00', value: '12 мл · серозн.' }),
      mkEv({ id: 'e2', rowId: 'p-drain', slot: 3, time: '2026-12-28T15:10:00+03:00', value: '8 мл' }),
    ];
    const withProc = buildPrintSheet({
      day: DAY, patient: { id: 'p1', name: 'Барсик', species: 'кот', ageYears: '3', ownerName: 'Иванов', code: '1', createdAt: DAY.createdAt, deviceId: 'dev1' },
      rxs: [drug, proc], events: evs, infEvents: [], outcome: null, drugs: [], now, defaultWindow: 30, generatedAt: now,
    });
    const kept = filterEmptyPrintRows(withProc.gridRows);
    expect(kept.some(r => r.id === 'sec-proc')).toBe(true);
    const procRow = kept.find(r => r.kind === 'proc')!;
    expect(procRow.sub).toContain('всего 20 мл');

    const daySum = buildEnoteDaySummary(withProc, '2026-12-28');
    expect(daySum).toContain('Манипуляции:');
    expect(daySum).toContain('всего 20 мл');

    const shiftSum = buildEnoteShiftSummary(withProc, null, '2026-12-28', 0);
    expect(shiftSum).toContain('Манипуляции:');
    expect(shiftSum).toContain('всего 20 мл');

    const sum = buildSummary({ day: DAY, rxs: [drug, proc], events: evs, infEvents: [], drugs: [], weightKg: 4, now, win: 30 });
    const pMed = sum.meds.find(m => m.rx.id === 'p-drain')!;
    expect(pMed.checkFrequency).toBe(false);
    expect(pMed.dose).toContain('всего 20 мл');
  });
});
