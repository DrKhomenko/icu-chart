import { describe, expect, it } from 'vitest';
import type { InfEvent, MarkEvent, Prescription } from '../db/db';
import { emptyDraft, givenDrugs, halfDayText, halfRange, infusionsInHalf, needsLineHint } from './halfDayBilling';
import { halfDayConsumables } from './halfDayBilling';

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

describe('списание за смену', () => {
  it('делит по сменам врачей: дневная 09:00–19:00 и ночная 19:00–09:00', () => {
    const a = halfRange(D, 0), b = halfRange(D, 1);
    expect(a.label).toBe('Дневная смена · 09:00–19:00');
    expect(b.label).toBe('Ночная смена · 19:00–09:00');
    expect(a.from.getHours()).toBe(9);
    expect(a.to.getHours()).toBe(19);
    expect(b.from.getTime()).toBe(a.to.getTime());
    expect(b.to.getHours()).toBe(9);
    expect(b.to.getDate()).toBe(25);
  });
  it('утро 09:00–12:00 с предыдущего листа входит в дневную смену, а 09:00 следующего утра — уже нет', () => {
    const rxs = [rx('m'), rx('n')];
    const morning = mark('m', t(D, '10:00'), 'done', 22);
    morning.patientDayId = 'prev';
    const nextMorning = mark('n', t('2026-12-25', '10:00'), 'done', 22);
    const day = halfRange(D, 0), night = halfRange(D, 1);
    expect(givenDrugs(rxs, [morning, nextMorning], day.from, day.to).map(g => g.times)).toEqual([['10:00']]);
    expect(givenDrugs(rxs, [morning, nextMorning], night.from, night.to)).toEqual([]);
  });
  it('разные дозы одного препарата остаются разными строками, одинаковые дозы сливаются', () => {
    const rxs = [rx('a', { doseMgKg: '1', concentration: '10', concUnit: 'мг/мл' }), rx('b', { drug: 'Препарат a', doseMgKg: '2', concentration: '10', concUnit: 'мг/мл' }), rx('c', { drug: 'Препарат a', doseMgKg: '1', concentration: '10', concUnit: 'мг/мл' })];
    const evs = [mark('a', t(D, '10:00'), 'done', 22), mark('b', t(D, '14:00'), 'done', 2), mark('c', t(D, '16:00'), 'done', 4)];
    const day = halfRange(D, 0);
    const got = givenDrugs(rxs, evs, day.from, day.to);
    expect(got).toHaveLength(2);
    expect(got.map(g => g.times)).toEqual([['10:00', '16:00'], ['14:00']]);
    const txt = halfDayText({ label: day.label, date: D, patient: 'Тест', drugs: got, infusions: [], draft: emptyDraft(), lineHint: false });
    expect(txt).toContain('— Препарат a 1 мг/кг · 10 мг/мл (в/в) — введений: 2 (10:00, 16:00)');
    expect(txt).toContain('— Препарат a 2 мг/кг · 10 мг/мл (в/в) — введений: 1 (14:00)');
  });
  it('копия курса на следующих сутках не даёт вторую строку того же препарата', () => {
    const rxs = [rx('a'), rx('copy', { drug: 'Препарат a', courseOriginId: 'a' })];
    const evs = [mark('a', t(D, '10:30'), 'done', 22), mark('copy', t(D, '14:00'), 'done', 2)];
    const day = halfRange(D, 0);
    const got = givenDrugs(rxs, evs, day.from, day.to);
    expect(got).toHaveLength(1);
    expect(got[0].times).toEqual(['10:30', '14:00']);
  });
  it('берёт выполненные введения полусуток, включая отменённые позже назначения, без «Свой» и без снятых отметок', () => {
    const rxs = [rx('a', { cancelledAt: t('2026-12-25', '09:00') }), rx('b', { ownerSupply: true }), rx('c')];
    const evs = [mark('a', t(D, '14:00'), 'done', 2), mark('a', t(D, '20:00'), 'done', 8), mark('a', t('2026-12-25', '03:00'), 'done', 15), mark('b', t(D, '21:00'), 'done', 9),
      mark('c', t(D, '15:00'), 'done', 3), mark('c', t(D, '15:00'), 'void', 3)];
    const { from, to } = halfRange(D, 0);
    const got = givenDrugs(rxs, evs, from, to);
    expect(got.map(g => g.drug)).toEqual(['Препарат a']);
    expect(got[0].times).toEqual(['14:00']);
    const h2 = halfRange(D, 1);
    expect(givenDrugs(rxs, evs, h2.from, h2.to).map(g => g.times)).toEqual([['20:00', '03:00']]);
  });
  it('инфузия, шедшая через границу, попадает в оба полусуток; подсказка по старту инфузии', () => {
    const inf = (kind: InfEvent['kind'], time: string): InfEvent => ({ id: kind + time, patientId: 'p1', patientDayId: 'd1', infusionId: 'i1', kind, time, solution: 'NaCl', additives: '', rate: '10', rateUnit: 'мл/ч', authorInitials: 'АХ', createdAt: time, deviceId: 't' });
    const evs = [inf('start', t(D, '18:00')), inf('stop', t(D, '21:00'))];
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
    const txt = halfDayText({ label: 'Дневная смена · 09:00–19:00', date: D, patient: 'Тест', code: 'Т-1', drugs: [], infusions: [], draft: d, lineHint: false });
    expect(txt.split('\n')[0]).toBe('Списание · Дневная смена · 09:00–19:00 · сутки ОРИТ 24.12.2026');
    expect(txt).toContain('— Пеленки 90*60: 3 шт (по умолчанию)');
    expect(txt).toContain('— Перчатки хирургические: 4 пара · АК');
    expect(txt).toContain('— Шприц 5 мл: 2 шт');
    expect(txt).not.toContain('Шприц 1 мл');
  });
});

describe('halfDayConsumables', () => {
  it('собирает точные позиции расходников для E-note и отдельно заметки по препаратам без выдуманных объёмов', () => {
    const draft = emptyDraft();
    draft.pads.value = '4';
    draft.gloves.value = '2,5';
    draft.syringes['2'] = '3';
    draft.line['В/в катетер'] = '1';
    draft.manual['Паучи'] = '2';
    const res = halfDayConsumables({
      drugs: [{ drug: 'Цефтриаксон', route: 'в/в', dose: '250 мг', times: ['12:00', '18:00'] }],
      infusions: ['Рингера р-р'],
      draft,
    });
    expect(res.items).toEqual([
      { name: 'Пеленки 90*60', qty: 4, unit: 'шт' },
      { name: 'Перчатки хирургические', qty: 2.5, unit: 'пара' },
      { name: 'Шприц 2 мл', qty: 3, unit: 'шт' },
      { name: 'Катетер в/в ( канюля интравенозная)', qty: 1, unit: 'шт' },
      { name: 'Пауч физиология', qty: 2, unit: 'шт' },
    ]);
    expect(res.notes).toEqual([
      'Цефтриаксон 250 мг (в/в) — введений: 2',
      'Инфузия: Рингера р-р',
    ]);
  });
});
