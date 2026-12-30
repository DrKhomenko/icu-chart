import { describe, expect, it } from 'vitest';
import type { MarkEvent, PatientDay, Prescription } from '../db/db';
import { groupPlan, planItems } from './plan';

const ISO = '2026-12-01T12:00:00';
const NOW = new Date('2026-12-01T14:30:00+03:00'); // слот 12:00 уже просрочен (окно 60 мин)
const day = (id: string, over: Partial<PatientDay> = {}): PatientDay => ({
  id, patientId: 'p' + id, date: '2026-12-01', hospitalDay: '1', doctor: '', problems: '', status: '', attention: '', severity: 'red',
  catheter: { type: '', size: '', placedOn: '' }, rowFreq: {}, infusion: { solution: '', rate: '', additives: '' },
  diet: { diet: '', dailyVolume: '', feedings: '', portion: '', percentRer: '', water: '' }, createdAt: ISO, deviceId: 't', ...over,
});
const rx = (id: string, dayId: string, drug: string, slots: number[], over: Partial<Prescription> = {}): Prescription => ({
  id, patientDayId: dayId, drug, concentration: '10', concUnit: 'мг/мл', doseMgKg: '', route: 'в/в', frequency: 'SID', freqKind: 'timed',
  slots, windowMin: 60, prescribedBy: 'АК', createdAt: ISO, deviceId: 't', cancelledAt: null, cancelledBy: null, ...over,
});
const mark = (dayId: string, kind: 'rx' | 'mon', rowId: string, slot: number): MarkEvent => ({ id: 'e' + rowId + slot, patientDayId: dayId, kind, rowId, slot, time: ISO, value: kind === 'mon' ? '20' : null, status: 'done', authorInitials: 'АК', createdAt: ISO, deviceId: 't' });
const place = (dayId: string, id: string, slot: number, hour: number, order: MarkEvent['order']): MarkEvent => ({
  id, patientDayId: dayId, kind: 'order', rowId: id, slot, time: new Date(Date.UTC(2026, 11, 1, hour) - 3 * 3600000).toISOString(), value: null, status: 'done', authorInitials: 'АК', createdAt: ISO, deviceId: 't', order,
});

describe('План по часам', () => {
  it('просрочено сверху, остальное по часам у нескольких пациентов', () => {
    const a = day('a'), b = day('b', { rowFreq: { rr: { everyH: null, fromHour: null, slots: [9, 10] } } });
    const items = [
      ...planItems(a, 'Даша', [rx('r1', 'a', 'маропитант', [0, 8]), rx('r2', 'a', 'отменён', [8], { cancelledAt: ISO, cancelledBy: 'АК' }), rx('r3', 'a', 'сделан', [8])], [mark('a', 'rx', 'r3', 8)], NOW, null),
      ...planItems(b, 'Клёпа', [rx('r4', 'b', 'перенос', [8], { awaitingDoctorConfirm: true })],
        [mark('b', 'mon', 'rr', 10), place('b', 'o1', 9, 21, { op: 'place', type: 'смена скорости ИПС', infusionId: 'i', rate: '5', rateUnit: 'мл/ч' })], NOW, null),
    ];
    const g = groupPlan(items);
    expect(g.overdue.map(i => i.label)).toEqual(['маропитант']);
    expect(items.some(i => i.label === 'отменён' || i.label === 'сделан')).toBe(false);
    expect(g.hours.find(h => h.time === '20:00')!.items.map(i => i.label + ' · ' + i.patient)).toEqual(['маропитант · Даша', 'перенос · Клёпа']);
    expect(g.hours.find(h => h.time === '20:00')!.items[1].wait).toBe(true);
    expect(g.hours.find(h => h.time === '21:00')!.items.map(i => i.label).sort()).toEqual(['ИПС → 5 мл/ч', 'ЧДД']);
    expect(g.hours.find(h => h.time === '22:00')).toBeUndefined(); // ЧДД 22:00 уже записан
  });
  it('ждущее врача не становится просроченным', () => {
    const items = planItems(day('a'), 'Тимми', [rx('r', 'a', 'x', [0], { awaitingDoctorConfirm: true })], [], NOW, null);
    expect(items[0]).toMatchObject({ wait: true, overdue: false });
  });
});
