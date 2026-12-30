import { describe, expect, it } from 'vitest';
import type { InfEvent, MarkEvent, Outcome, Patient, PatientDay, Prescription } from '../db/db';
import { buildSummary, labsBadgeText, pendingLabs } from './summary';
import { shiftPlan, shiftPlanItems } from './plan';
import type { Drug } from './reference';
import { parseApproved } from './approved';

const D = '2026-12-01';
const at = (h: number, m = 0) => new Date(Date.UTC(2026, 11, 1, h, m) - 3 * 3600000).toISOString();
const NOW = new Date(Date.UTC(2026, 11, 1, 14, 30) - 3 * 3600000);
const day = (id = 'd', over: Partial<PatientDay> = {}): PatientDay => ({
  id, patientId: 'p-' + id, date: D, hospitalDay: '1', doctor: '', problems: '', status: '', attention: '',
  catheter: { type: '', size: '', placedOn: '' }, rowFreq: {}, infusion: { solution: '', rate: '', additives: '' },
  diet: { diet: '', dailyVolume: '', feedings: '', portion: '', percentRer: '', water: '' }, createdAt: at(12), deviceId: 't', ...over,
});
const rx = (id: string, over: Partial<Prescription> = {}): Prescription => ({
  id, patientDayId: 'd', drug: 'Тестовый препарат', concentration: '', concUnit: '', doseMgKg: '2', route: 'внутрь',
  frequency: '', slots: [0], windowMin: null, prescribedBy: 'ТТ', createdAt: at(12), deviceId: 't', cancelledAt: null, cancelledBy: null, ...over,
});
let n = 0;
const ev = (kind: MarkEvent['kind'], rowId: string, slot: number, over: Partial<MarkEvent> = {}): MarkEvent => ({
  id: 'e' + (++n), patientDayId: 'd', kind, rowId, slot, time: at(12 + slot), value: null, status: 'done',
  authorInitials: 'ТТ', createdAt: at(12 + slot), deviceId: 't', ...over,
});
const order = (id: string, type: string, slot: number, note = '', dayId = 'd') =>
  ev('order', id, slot, { patientDayId: dayId, order: { op: 'place', type, note } });
const drug = (name: string, note: string, synonyms?: string[]): Drug =>
  ({ name, concentration: '', concUnit: '', defaultRoute: 'внутрь', note, synonyms });

describe('верхний бейдж анализов', () => {
  it('показывает только невыполненные анализы текущих суток по времени', () => {
    const events = [
      order('late', 'labs', 6, 'Биохимия'),
      order('first', 'labs', 2, 'ОАК'),
      order('done', 'labs', 1, 'Лактат'),
      ev('order', 'done', 1, { order: { op: 'done' }, createdAt: at(13, 10) }),
      order('cancel', 'labs', 3, 'Отменён'),
      ev('order', 'cancel', 3, { status: 'void', order: { op: 'cancel' }, createdAt: at(15, 10) }),
      order('skip', 'labs', 3, 'Пропущен'),
      ev('order', 'skip', 3, { status: 'skipped', order: { op: 'notdone' }, createdAt: at(15, 10) }),
      order('re', 'reassess', 3),
      order('other', 'labs', 3, 'Другой лист', 'other'),
    ];
    const labs = pendingLabs(day(), events, NOW);
    expect(labs.map(o => o.id)).toEqual(['first', 'late']);
    expect(labsBadgeText(labs)).toBe('Анализы: ОАК 14:00, Биохимия 18:00');
    expect(pendingLabs(day('d', { date: '2026-11-30' }), events, NOW)).toEqual([]);
    expect(pendingLabs(day('d', { closedAt: at(14) }), events, NOW)).toEqual([]);
    expect(pendingLabs(day(), events, NOW, true)).toEqual([]);
  });
});

describe('сводка суток', () => {
  it('собирает назначения, инфузии, анализы и последние действующие показатели', () => {
    const events: MarkEvent[] = [
      ev('rx', 'r', 0),
      ev('mon', 'temp', 0, { value: '38.5' }),
      ev('mon', 'temp', 1, { value: '39.0' }),
      ev('mon', 'temp', 1, { status: 'void', createdAt: at(13, 5) }),
      ev('mon', 'temp', 2, { value: '38.5', carried: true }),
      ev('mon', 'bp', 1, { value: { sys: '120', dia: '80', map: '93', mapManual: false } }),
      ev('mon', 'urine', 1, { value: '+' }),
      ev('scale', 'feline_grimace_scale', 1, { scale: { scaleId: 'feline_grimace_scale', total: 2, totalMax: 10, answers: {} } }),
      order('l1', 'labs', 4, 'ОАК'),
      order('l2', 'labs', 0, 'Биохимия'),
      ev('order', 'l2', 0, { order: { op: 'done' }, createdAt: at(12, 10), time: at(12, 10) }),
      ev('lab', 'labs', 1, { value: 'Глюкоза 5' }),
    ];
    const inf = (id: string, kind: InfEvent['kind'], h: number, over: Partial<InfEvent> = {}): InfEvent => ({
      id: id + kind, patientId: 'p-d', patientDayId: 'd', infusionId: id, kind, time: at(h),
      solution: id === 'a' ? 'Раствор А' : 'Раствор Б', additives: '', rate: '10', rateUnit: 'мл/ч',
      authorInitials: 'ТТ', createdAt: at(h), deviceId: 't', ...over,
    });
    const s = buildSummary({
      day: day(), rxs: [rx('r', { slots: [0, 6] }), rx('cancelled', { drug: 'Отменённый', cancelledAt: at(12) })],
      events, infEvents: [inf('a', 'start', 12), inf('a', 'stop', 13), inf('b', 'start', 13), inf('c', 'start', 13, { voidedAt: at(14) })],
      drugs: [drug('Тестовый препарат', 'Кратность: SID.')], now: NOW, win: null,
    });
    expect(s.meds).toHaveLength(1);
    expect(s.meds[0]).toMatchObject({ dose: '2 мг/кг', frequency: '2 р/сут', refPerDay: 1, checkFrequency: true });
    expect(s.meds[0].slots.map(x => [x.time, x.state])).toEqual([['12:00', 'done'], ['18:00', 'planned']]);
    expect(s.infusions.map(i => [i.solution, i.status, i.text])).toEqual([
      ['Раствор А', 'stopped', 'остановлена 13:00'], ['Раствор Б', 'active', '10 мл/ч'],
    ]);
    expect(s.labs.map(l => [l.label, l.state])).toEqual([
      ['Биохимия', 'done'], ['Результат: Глюкоза 5', 'done'], ['ОАК', 'planned'],
    ]);
    const v = Object.fromEntries(s.vitals.map(x => [x.id, [x.value, x.time]]));
    expect(v.temp).toEqual(['38,5 °C', '12:00']);
    expect(v.bp).toEqual(['120/80 (МАД 93) мм рт. ст.', '13:00']);
    expect(v.urine).toEqual(['было', '13:00']);
    expect(v.pain).toEqual(['FGS 2/10', '13:00']);
    expect(v.pulse).toEqual(['—', '']);
  });

  it('предупреждает только по кратности из справочника клиники', () => {
    const run = (rxs: Prescription[], drugs: Drug[]) =>
      buildSummary({ day: day(), rxs, events: [], infEvents: [], drugs, now: NOW, win: null }).meds;
    const ref = [drug('Тестовый препарат', 'Кратность: SID; BID.', ['Синоним'])];
    expect(run([rx('a', { slots: [0, 6] })], ref)[0].checkFrequency).toBe(false);
    expect(run([rx('a', { drug: 'Синоним', slots: [0, 4, 8] })], ref)[0].checkFrequency).toBe(true);
    expect(run([rx('a'), rx('b', { slots: [6] })], [drug('Тестовый препарат', 'Кратность: SID.')]).every(m => m.checkFrequency)).toBe(true);
    expect(run([rx('a', { slots: [0, 4, 8] })], [drug('Тестовый препарат', '')])[0]).toMatchObject({ refPerDay: null, checkFrequency: false });
    expect(run([rx('a', { slots: [0, 4, 8] })], [drug('Тестовый препарат', 'Кратность: PRN; CRI.')])[0].checkFrequency).toBe(false);

    // В сохранённом справочнике клиники кратность Марфлоксина осталась только во встроенном утверждённом файле.
    const stored = parseApproved().drugs!;
    const m = run([rx('m', { drug: 'Марфлоксин таб. 20 мг', slots: [0, 12] })], stored)[0];
    expect(m).toMatchObject({ refPerDay: 1, checkFrequency: true });
    expect(run([rx('m', { drug: 'Марфлоксин', slots: [0] })], stored)[0].checkFrequency).toBe(false);
  });
});

describe('план смены', () => {
  const patient = (id: string, species: string, over: Partial<Patient> = {}): Patient =>
    ({ id: 'p-' + id, code: id, name: 'Тест ' + id, species, createdAt: at(12), deviceId: 't', ...over });

  it('группирует с текущего часа и фильтрует по залу и типу, исключая закрытые и отменённые записи', () => {
    const days = [
      day('d', { rowFreq: { temp: { everyH: null, fromHour: null, slots: [2] } } }),
      day('c'), day('i'), day('out'), day('closed', { closedAt: at(13) }),
    ];
    const patients = [
      patient('d', 'собака'), patient('c', 'кошка'), patient('i', 'собака', { ward: 'infectious' }),
      patient('out', 'собака'), patient('closed', 'кошка'),
    ];
    const outcomes: Outcome[] = [{
      id: 'o', patientId: 'p-out', patientDayId: 'out', kind: 'discharged', time: at(13), doctor: '', ownerConsent: false,
      authorInitials: 'ТТ', createdAt: at(13), deviceId: 't', cancelledRxIds: [], stopEventIds: [],
    }];
    const rxs = [
      rx('past', { slots: [0] }),
      rx('now', { slots: [2, 5] }),
      rx('done', { slots: [2] }),
      rx('voided', { slots: [3] }),
      rx('cancel', { slots: [2], cancelledAt: at(12) }),
      rx('own', { slots: [4], ownerSupply: true }),
      rx('cat', { patientDayId: 'c', slots: [2] }),
      rx('inf', { patientDayId: 'i', slots: [3] }),
      rx('out', { patientDayId: 'out', slots: [2] }),
      rx('closed', { patientDayId: 'closed', slots: [2] }),
    ];
    const events = [
      ev('rx', 'done', 2),
      ev('rx', 'voided', 3),
      ev('rx', 'voided', 3, { status: 'void', createdAt: at(15, 1) }),
      order('lab', 'labs', 2, 'ОАК'),
      order('lab-x', 'labs', 2, 'Отменённый анализ'),
      ev('order', 'lab-x', 2, { status: 'void', order: { op: 'cancel' }, createdAt: at(14, 5) }),
      order('re', 'reassess', 3, '', 'c'),
    ];
    const { items } = shiftPlanItems({ patients, days, rxs, events, outcomes }, NOW, null);
    const ids = (ward: Parameters<typeof shiftPlan>[1], type: Parameters<typeof shiftPlan>[2]) =>
      shiftPlan(items, ward, type, D, NOW).flatMap(g => g.items.map(i => i.rowId));

    const all = shiftPlan(items, 'all', 'all', D, NOW);
    expect(all.map(g => g.time)).toEqual(['14:00', '12:00', '15:00', '16:00', '17:00']);
    expect(all[0].current).toBe(true);
    expect(all[1].items[0]).toMatchObject({ rowId: 'past', overdue: true });
    expect(all[0].items.every(i => !i.overdue)).toBe(true);

    const every = ids('all', 'all');
    for (const excluded of ['done', 'cancel', 'out', 'closed', 'lab-x']) expect(every).not.toContain(excluded);
    // Аннулированная отметка возвращает назначение в план; препарат владельца персонал всё равно вводит.
    expect(every).toContain('voided');
    expect(items.find(i => i.rowId === 'own')?.label).toContain('Свой');

    expect(new Set(ids('dogs', 'all'))).toEqual(new Set(['past', 'now', 'voided', 'own', 'lab', 'temp']));
    expect(new Set(ids('cats', 'all'))).toEqual(new Set(['cat', 're']));
    expect(ids('infectious', 'all')).toEqual(['inf']);
    expect(ids('dogs', 'labs')).toEqual(['lab']);
    expect(new Set(ids('all', 'reassess'))).toEqual(new Set(['temp', 're']));
    expect(ids('cats', 'drugs')).toEqual(['cat']);
    expect(items.find(i => i.rowId === 'cat')).toMatchObject({ location: 'Кошачий · c', label: 'Тестовый препарат · 2 мг/кг · внутрь' });
  });
});
