import { describe, expect, it } from 'vitest';
import type { InfEvent, MarkEvent, Outcome, Patient, PatientDay, Prescription } from '../db/db';
import { buildPrintSheet } from './print';
import { buildEnoteBillingSummary, buildEnoteDaySummary } from './enoteExport';

const ISO = '2026-11-27T15:00:00';
const NOW = new Date('2026-11-28T10:30:00');
const day: PatientDay = {
  id: 'd1', patientId: 'p1', date: '2026-11-27', hospitalDay: '2', doctor: 'Тест',
  problems: '', status: '', attention: '', normGroup: 'dog',
  catheter: { type: '', size: '', placedOn: '' }, rowFreq: {},
  infusion: { solution: '', rate: '', additives: '' },
  diet: { diet: '', dailyVolume: '', feedings: '', portion: '', percentRer: '', water: '' },
  createdAt: ISO, deviceId: 't', chronic: '', allergies: '',
} as PatientDay;
const patient: Patient = { id: 'p1', code: 'Т-1', name: 'Тестик', species: 'собака', createdAt: ISO, deviceId: 't' };
const rx = (o: Partial<Prescription>): Prescription => ({
  id: 'rx1', patientDayId: 'd1', drug: 'Маропитант', concentration: '10', concUnit: 'мг/мл', doseMgKg: '1', route: 'в/в',
  frequency: 'SID', freqKind: 'timed', slots: [2], windowMin: null, prescribedBy: 'АК', createdAt: ISO, deviceId: 't',
  cancelledAt: null, cancelledBy: null, ...o,
});
const ev = (o: Partial<MarkEvent> & Pick<MarkEvent, 'kind' | 'rowId' | 'slot'>): MarkEvent => ({
  id: o.id ?? 'e-' + o.kind + '-' + o.rowId + '-' + o.slot, patientDayId: 'd1', time: '2026-11-27T14:05:00', value: null,
  status: 'done', authorInitials: 'АК', createdAt: ISO, deviceId: 't', ...o,
});
const inf = (id: string, kind: InfEvent['kind'], time: string): InfEvent => ({
  id, patientId: 'p1', patientDayId: 'd1', infusionId: 'inf1', kind, time, solution: 'NaCl 0,9%', additives: '',
  rate: '10', rateUnit: 'мл/ч', authorInitials: 'АК', createdAt: ISO, deviceId: 't',
});
const sheet = (o: { rxs?: Prescription[]; events?: MarkEvent[]; infEvents?: InfEvent[]; outcome?: Outcome | null }) =>
  buildPrintSheet({ day, patient, rxs: o.rxs ?? [], events: o.events ?? [], infEvents: o.infEvents ?? [], outcome: o.outcome ?? null, now: NOW, generatedAt: NOW, defaultWindow: null });

describe('выписка суток для E-note', () => {
  it('пустые сутки: только шапка, без пустых заголовков', () => {
    const s = buildEnoteDaySummary(sheet({}), day.date);
    expect(s.startsWith('ОРИТ — сутки 27.11.2026 (12:00–11:00)')).toBe(true);
    expect(s).toContain('Тестик');
    for (const h of ['Мониторинг:', 'Выполненные назначения:', 'Инфузии (ИПС):', 'Исход:', 'Катетеры:', 'Состояние и заметки:']) expect(s).not.toContain(h);
  });

  it('полные сутки: вес, заметка, витальные, диурез, назначения со «свой», инфузия с паузой, исход', () => {
    const rxs = [rx({ id: 'a', drug: 'Маропитант' }), rx({ id: 'b', drug: 'Омепразол', ownerSupply: true }), rx({ id: 'c', drug: 'Метронидазол', slots: [6] })];
    const events = [
      ev({ kind: 'weight', rowId: 'weight', slot: 0, value: '10' }),
      ev({ kind: 'mon', rowId: 'temp', slot: 0, value: '38,5' }),
      ev({ kind: 'mon', rowId: 'temp', slot: 4, value: '39,4' }),
      ev({ kind: 'mon', rowId: 'urine', slot: 2, value: '50 мл' }),
      ev({ kind: 'mon', rowId: 'urine', slot: 6, value: '70 мл' }),
      ev({ kind: 'note', rowId: 'status', slot: 0, time: '2026-11-27T13:10:00', note: 'спокоен, ест' }),
      ev({ id: 'x1', kind: 'rx', rowId: 'a', slot: 2, time: '2026-11-27T14:05:00' }),
      ev({ id: 'x2', kind: 'rx', rowId: 'b', slot: 2, time: '2026-11-27T14:10:00' }),
    ];
    const infEvents = [inf('i1', 'start', '2026-11-27T12:00:00'), inf('i2', 'pause', '2026-11-27T14:00:00'), inf('i3', 'resume', '2026-11-27T15:00:00')];
    const outcome: Outcome = { id: 'o', patientId: 'p1', patientDayId: 'd1', kind: 'discharged', time: '2026-11-28T10:00:00', doctor: 'Тест', ownerConsent: false, authorInitials: 'АК', createdAt: ISO, deviceId: 't', cancelledRxIds: [], stopEventIds: [] };
    const s = buildEnoteDaySummary(sheet({ rxs, events, infEvents, outcome }), day.date);
    expect(s).toMatch(/вес 10/);
    expect(s).toMatch(/13:10 — .*спокоен, ест · АК/);
    expect(s).toMatch(/38,5–39,4 \(посл\. 16:00 — 39,4/);
    expect(s).toContain('Диурез: всего 120 мл');
    expect(s).toMatch(/Маропитант.* — 14:05 АК/);
    expect(s).toMatch(/Омепразол \(свой\)/);
    expect(s).not.toContain('Метронидазол'); // не выполнено — не попадает
    expect(s).toMatch(/Инфузии \(ИПС\):\n— NaCl 0,9%.*за сутки \d+/);
    expect(s).toContain('Итого жидкости за сутки:');
    expect(s).toContain('Исход:');
  });

  it('к списанию: без «Свой» и отменённых, с отметкой «списан»', () => {
    const rxs = [rx({ id: 'a', drug: 'Маропитант', billed: true }), rx({ id: 'b', drug: 'Омепразол', ownerSupply: true }), rx({ id: 'c', drug: 'Цефазолин', cancelledAt: ISO })];
    const s = buildEnoteBillingSummary(rxs, { infusions: [{ solution: 'NaCl 0,9%', detail: '', mlText: '240 мл' }] });
    expect(s).toContain('Маропитант (в/в, SID) — списан');
    expect(s).not.toContain('Омепразол');
    expect(s).not.toContain('Цефазолин');
    expect(s).toContain('NaCl 0,9% — 240 мл');
    expect(buildEnoteBillingSummary([], { infusions: [] })).toBe('');
  });

  it('рядом со списанием — препарат, доза, путь и время введения', () => {
    const rxs = [rx({ id: 'a', drug: 'Маропитант', billed: true })];
    const events = [ev({ id: 'x1', kind: 'rx', rowId: 'a', slot: 2, time: '2026-11-27T14:05:00', rxGiven: { drug: 'Маропитант', dose: '1', doseUnit: 'мг/кг', route: 'в/в' } })];
    const s = buildEnoteBillingSummary(rxs, { infusions: [] }, events);
    expect(s).toContain('Маропитант (в/в, SID) — списан');
    expect(s).toContain('введение: Маропитант · 1 мг/кг · в/в · 14:05');
  });
});
