import { describe, expect, it } from 'vitest';
import type { InfEvent, MarkEvent, Prescription } from '../db/db';
import { emptyDraft, givenDrugs, halfDayText, halfRange, infusionsInHalf, needsLineHint } from './halfDayBilling';

const D = '2026-12-24';
const t = (day: string, hm: string) => new Date(`${day}T${hm}:00`).toISOString();
const rx = (id: string, o: Partial<Prescription> = {}): Prescription => ({
  id, patientDayId: 'd1', drug: 'Препарат ' + id, concentration: '', concUnit: '', doseMgKg: '', route: 'в/в', frequency: '', slots: [], windowMin: null,
  prescribedBy: 'АХ', createdAt: t(D, '12:00'), deviceId: 't', cancelledAt: null, cancelledBy: null, ...o,
});
let n = 0;
const mark = (rowId: string, time: string, status: MarkEvent['status'] = 'done', slot = 0): MarkEvent => ({
  id: 'e' + (++n), patientDayId: 'd1', kind: 'rx', rowId, slot, time, value: null, status, authorInitials: 'АХ',
  createdAt: new Date(new Date(time).getTime() + n * 1000).toISOString(), deviceId: 't',
});

describe('списание за полусутки', () => {
  it('делит сутки ОРИТ на 12:00–00:00 и 00:00–12:00', () => {
    const a = halfRange(D, 0), b = halfRange(D, 1);
    expect(a.label).toBe('12:00–00:00');
    expect(b.from.getTime()).toBe(a.to.getTime());
    expect(b.to.getTime() - a.from.getTime()).toBe(24 * 3600_000);
  });
  it('берёт выполненные введения полусуток, включая отменённые позже назначения, без «Свой» и без снятых отметок', () => {
    const rxs = [rx('a', { cancelledAt: t('2026-12-25', '09:00') }), rx('b', { ownerSupply: true }), rx('c')];
    const evs = [mark('a', t(D, '20:00'), 'done', 8), mark('a', t('2026-12-25', '03:00'), 'done', 15), mark('b', t(D, '21:00'), 'done', 9),
      mark('c', t(D, '22:00'), 'done', 10), mark('c', t(D, '22:00'), 'void', 10)];
    const { from, to } = halfRange(D, 0);
    const got = givenDrugs(rxs, evs, from, to);
    expect(got.map(g => g.drug)).toEqual(['Препарат a']);
    expect(got[0].times).toEqual(['20:00']);
    const h2 = halfRange(D, 1);
    expect(givenDrugs(rxs, evs, h2.from, h2.to).map(g => g.times)).toEqual([['03:00']]);
  });
  it('инфузия, шедшая через границу, попадает в оба полусуток; подсказка по старту инфузии', () => {
    const inf = (kind: InfEvent['kind'], time: string): InfEvent => ({ id: kind + time, patientId: 'p1', patientDayId: 'd1', infusionId: 'i1', kind, time, solution: 'NaCl', additives: '', rate: '10', rateUnit: 'мл/ч', authorInitials: 'АХ', createdAt: time, deviceId: 't' });
    const evs = [inf('start', t(D, '22:00')), inf('stop', t('2026-12-25', '02:00'))];
    const a = halfRange(D, 0), b = halfRange(D, 1);
    expect(infusionsInHalf(evs, a.from, a.to)).toEqual(['NaCl']);
    expect(infusionsInHalf(evs, b.from, b.to)).toEqual(['NaCl']);
    expect(needsLineHint([], evs, a.from, a.to)).toBe(true);
    expect(needsLineHint([], evs, b.from, b.to)).toBe(false);
  });
  it('текст: период сверху, значения по умолчанию подписаны, пустые шприцы не выводятся', () => {
    const d = emptyDraft();
    d.gloves = { value: '4', editedBy: 'АК' };
    d.syringes['5'] = '2';
    const txt = halfDayText({ label: '12:00–00:00', date: D, patient: 'Тест', code: 'Т-1', drugs: [], infusions: [], draft: d, lineHint: false });
    expect(txt.split('\n')[0]).toBe('Списание за полусутки 12:00–00:00 · сутки ОРИТ 24.12.2026');
    expect(txt).toContain('— Пелёнки: 3 шт. (по умолчанию)');
    expect(txt).toContain('— Перчатки: 4 пар · АК');
    expect(txt).toContain('— Шприц 5 мл: 2 шт.');
    expect(txt).not.toContain('Шприц 1 мл');
  });
});
