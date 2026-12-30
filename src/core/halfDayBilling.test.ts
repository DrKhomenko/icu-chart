import { clinicClock } from './day';
import { describe, expect, it } from 'vitest';
import type { InfEvent, MarkEvent, Prescription } from '../db/db';
import { emptyDraft, givenDrugs, halfDayText, halfRange, infusionsInHalf, needsLineHint } from './halfDayBilling';
import { halfDayConsumables } from './halfDayBilling';

const D = '2026-12-24';
const t = (day: string, hm: string) => new Date((`${day}T${hm}:00`) + '+03:00').toISOString();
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
    expect(clinicClock(a.from).getHours()).toBe(9);
    expect(clinicClock(a.to).getHours()).toBe(19);
    expect(b.from.getTime()).toBe(a.to.getTime());
    expect(clinicClock(b.to).getHours()).toBe(9);
    expect(clinicClock(b.to).getDate()).toBe(25);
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

import { readFileSync } from 'node:fs';
import { autoSyringes, billedShift, givenMarks, syringesForVolume, withAutoSyringes } from './halfDayBilling';
import { ENOTE_DRUGS } from './enoteDrugMap';

const NOW = new Date(t('2026-12-25', '08:00'));
const weight = (patientDayId: string, kg: string): MarkEvent => ({ ...mark('w', t(D, '12:00')), id: 'w' + patientDayId, patientDayId, kind: 'weight', rowId: 'dayWeight', value: kg });
const withVal = (e: MarkEvent, value: string): MarkEvent => ({ ...e, value });

describe('автоподсчёт шприцев', () => {
  it('интервалы объёма и больше 20 мл', () => {
    expect(syringesForVolume(0.5)).toEqual({ '1': 1 });
    expect(syringesForVolume(0.6)).toEqual({ '2': 1 });
    expect(syringesForVolume(2)).toEqual({ '2': 1 });
    expect(syringesForVolume(2.1)).toEqual({ '5': 1 });
    expect(syringesForVolume(5)).toEqual({ '5': 1 });
    expect(syringesForVolume(7)).toEqual({ '10': 1 });
    expect(syringesForVolume(10)).toEqual({ '10': 1 });
    expect(syringesForVolume(20)).toEqual({ '20': 1 });
    expect(syringesForVolume(25)).toEqual({ '20': 1, '5': 1 });
    expect(syringesForVolume(40)).toEqual({ '20': 2 });
    expect(syringesForVolume(41.5)).toEqual({ '20': 2, '2': 1 });
    expect(syringesForVolume(0)).toEqual({});
  });
  it('считает по фактическому объёму отметки, пропускает п/о, «Свой», снятые отметки и неизвестный объём', () => {
    const rxs = [
      rx('a', { concUnit: 'мл', doseMgKg: '1' }),
      rx('po', { route: 'внутрь', concUnit: 'мл', doseMgKg: '3' }),
      rx('own', { ownerSupply: true, concUnit: 'мл', doseMgKg: '3' }),
      rx('v', { concUnit: 'мл', doseMgKg: '3' }),
      rx('unk', { doseMgKg: '1', concentration: '', concUnit: 'мг/мл' }),
      rx('im', { route: 'в/м', concUnit: 'мл', doseMgKg: '25' }),
    ];
    const evs = [
      withVal(mark('a', t(D, '10:00'), 'done', 22), '0,4 мл'),
      withVal(mark('a', t(D, '12:00'), 'done', 0), '3 мл'),
      withVal(mark('po', t(D, '11:00'), 'done', 23), '3 мл'),
      withVal(mark('own', t(D, '11:00'), 'done', 23), '3 мл'),
      withVal(mark('v', t(D, '13:00'), 'done', 1), '3 мл'), mark('v', t(D, '13:00'), 'void', 1),
      mark('unk', t(D, '14:00'), 'done', 2),
      withVal(mark('im', t(D, '15:00'), 'done', 3), '25 мл'),
    ];
    const { from, to } = halfRange(D, 0);
    const auto = autoSyringes(givenMarks(rxs, evs, from, to), evs);
    expect(auto).toEqual({ '1': 1, '2': 0, '5': 2, '10': 0, '20': 1 });
  });
  it('объём по назначению: доза × вес / концентрация', () => {
    const rxs = [rx('a', { doseMgKg: '2', concentration: '10', concUnit: 'мг/мл', route: 'п/к' })];
    const evs = [mark('a', t(D, '10:00'), 'done', 22), weight('d1', '5')];
    const { from, to } = halfRange(D, 0);
    expect(autoSyringes(givenMarks(rxs, evs, from, to), evs)['2']).toBe(1);
    expect(autoSyringes(givenMarks(rxs, [evs[0]], from, to), [evs[0]])['2']).toBe(0);
  });
  it('ручная правка или очистка поля шприца важнее автоподсчёта, без двойного счёта', () => {
    const auto = { '1': 0, '2': 3, '5': 1, '10': 0, '20': 0 };
    const d = emptyDraft();
    expect(withAutoSyringes(d, auto).syringes).toMatchObject({ '2': '3', '5': '1', '1': '' });
    d.syringes['2'] = '4'; d.syringeEdited = { '2': true };
    d.syringes['5'] = ''; d.syringeEdited['5'] = true;
    const eff = withAutoSyringes(d, auto);
    expect(eff.syringes['2']).toBe('4');
    expect(eff.syringes['5']).toBe('');
    const res = halfDayConsumables({ drugs: [], infusions: [], draft: eff });
    expect(res.items.filter(i => i.name.startsWith('Шприц'))).toEqual([{ name: 'Шприц 2 мл', qty: 4, unit: 'шт' }]);
  });
});

describe('словарь E-note', () => {
  it('все названия и единицы словаря буквально есть в каталоге E-note', () => {
    const csv = readFileSync('/workspace/icu-ref/enote-catalog-2026-12-22.csv', 'utf8');
    const rows = csv.split(/\r?\n/).map(l => {
      const cells: string[] = []; let cur = '', q = false;
      for (let i = 0; i < l.length; i++) { const c = l[i]; if (c === '"') q = !q; else if (c === ',' && !q) { cells.push(cur); cur = ''; } else cur += c; }
      cells.push(cur); return cells;
    });
    const pairs = new Set(rows.map(r => `${r[0]}|${r[3]}`));
    const pairs4 = new Set(rows.map(r => `${r[0]}|${r[4]}`));
    const bad = Object.values(ENOTE_DRUGS).filter(m => !pairs.has(`${m.name}|${m.unit}`) && !pairs4.has(`${m.name}|${m.unit}`));
    expect(bad).toEqual([]);
    expect(Object.keys(ENOTE_DRUGS).every(k => k === k.trim() && k === k.toLowerCase())).toBe(true);
  });
});

describe('препараты и инфузии в items', () => {
  const run = (rxs: Prescription[], evs: MarkEvent[], inf: InfEvent[] = [], half: 0 | 1 = 0) => {
    const { from, to } = halfRange(D, half);
    return billedShift({ marks: givenMarks(rxs, evs, from, to), events: evs, infEvents: inf, infusions: infusionsInHalf(inf, from, to), from, to, now: NOW });
  };
  it('однозначный препарат с известным объёмом — в items, суммарно; неоднозначный и ампульный — в notes', () => {
    const rxs = [
      rx('z', { drug: 'Золетил', concUnit: 'мл', doseMgKg: '0,3' }),
      rx('c', { drug: 'Цефтриаксон', doseMgKg: '20', concentration: '100', concUnit: 'мг/мл' }),
      rx('f', { drug: 'Фуросемид', concUnit: 'мл', doseMgKg: '1' }),
    ];
    const evs = [withVal(mark('z', t(D, '10:00'), 'done', 22), '0,3 мл'), withVal(mark('z', t(D, '16:00'), 'done', 4), '0,4 мл'),
      withVal(mark('c', t(D, '11:00'), 'done', 23), '2 мл'), withVal(mark('f', t(D, '12:00'), 'done', 0), '1 мл')];
    const b = run(rxs, evs);
    expect(b.items).toEqual([{ name: 'Золетил 30 мл / фл', qty: 0.7, unit: 'мл' }]);
    expect(b.notes).toEqual(['Цефтриаксон 20 мг/кг · 100 мг/мл (в/в) — введений: 1', 'Фуросемид 1 мл (в/в) — введений: 1']);
  });
  it('таблетки: число таблеток из отметки; неизвестное число — в notes', () => {
    const rxs = [rx('m', { drug: 'Марфлоксин таб. 20 мг', route: 'внутрь', concUnit: 'мг/таб', concentration: '20' }), rx('k', { drug: 'Ксарелто таб. 20 мг', route: 'внутрь', concUnit: 'мг/таб', concentration: '20' })];
    const evs = [withVal(mark('m', t(D, '10:00'), 'done', 22), '½ таб'), withVal(mark('m', t(D, '18:00'), 'done', 6), '1 таб'), withVal(mark('k', t(D, '10:00'), 'done', 22), '20 мг')];
    const b = run(rxs, evs);
    expect(b.items).toEqual([{ name: 'Марфлоксин таб 20 мг №10', qty: 1.5, unit: 'таб' }]);
    expect(b.notes).toHaveLength(1);
  });
  it('инфузия: объём по скорости и времени внутри смены; раствор во флаконах остаётся в notes', () => {
    const inf = (id: string, kind: InfEvent['kind'], time: string, solution: string, rate = '10'): InfEvent => ({ id: id + kind + time, patientId: 'p1', patientDayId: 'd1', infusionId: id, kind, time, solution, additives: '', rate, rateUnit: 'мл/ч', authorInitials: 'АХ', createdAt: time, deviceId: 't' });
    const evs = [inf('i1', 'start', t(D, '17:00'), 'Натрия хлорид 0,9%'), inf('i1', 'stop', t(D, '21:00'), 'Натрия хлорид 0,9%'),
      inf('i2', 'start', t(D, '12:00'), 'Раствор Рингера'), inf('i2', 'stop', t(D, '14:00'), 'Раствор Рингера')];
    const day = run([], [], evs, 0);
    expect(day.items).toEqual([{ name: 'Натрия хлорид 0,9% ЭТОТ В МЛ!', qty: 20, unit: 'мл' }]);
    expect(day.notes).toEqual(['Инфузия: Раствор Рингера']);
    const night = run([], [], evs, 1);
    expect(night.items).toEqual([{ name: 'Натрия хлорид 0,9% ЭТОТ В МЛ!', qty: 20, unit: 'мл' }]);
  });
  it('одинаковые позиции items складываются', () => {
    const d = emptyDraft();
    d.manual['Марля'] = '1';
    const res = halfDayConsumables({ drugs: [], infusions: [], draft: d, billed: { items: [{ name: 'Марля рулон', qty: 2, unit: '' }, { name: 'Золетил 30 мл / фл', qty: 0.1, unit: 'мл' }, { name: 'Золетил 30 мл / фл', qty: 0.2, unit: 'мл' }], notes: [] } });
    expect(res.items).toContainEqual({ name: 'Марля рулон', qty: 3, unit: '' });
    expect(res.items).toContainEqual({ name: 'Золетил 30 мл / фл', qty: 0.3, unit: 'мл' });
    expect(res.notes).toEqual([]);
  });
});
