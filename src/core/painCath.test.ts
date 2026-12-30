import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import type { MarkEvent } from '../db/db';
import { scaleById, SCALES } from './scales';
import { painBySlot, painLine, painScoreError, painShort, quickPainAssessment, painScoreText } from './pain';
import { activeCatheters, buildCatheters, catheterCells, catheterDayN, catheterError, catheterFull, catheterLine, cathetersInRange, dayOrdinal, normSize, siteText } from './catheter';
import { buildPrintSheet, paginatePrintSheet } from './print';
import { buildBoardPatient } from './board';
import { dayStart } from './day';

const DAY = '2026-12-15';
const at = (d: number, h: number, m = 0) => new Date(Date.UTC(2026, 11, d, h, m) - 3 * 3600000).toISOString();
let n = 0;
const ev = (o: Partial<MarkEvent>): MarkEvent => ({ id: 'e' + (++n), patientDayId: 'd1', kind: 'scale', rowId: '', slot: 0, time: at(15, 12), value: '', status: 'done', authorInitials: 'АК', createdAt: new Date(Date.UTC(2026, 11, 15, 12, 0, n) - 3 * 3600000).toISOString(), deviceId: 'x', ...o } as MarkEvent);
const day = { id: 'd1', patientId: 'p1', date: DAY, hospitalDay: '1', doctor: '', problems: '', status: '', attention: '', severity: '', normGroup: '', chronic: '', allergies: '',
  catheter: { type: '', size: '', placedOn: '' }, rowFreq: {}, infusion: { solution: '', rate: '', additives: '' }, diet: { diet: '', dailyVolume: '', feedings: '', portion: '', percentRer: '', water: '' }, createdAt: '', updatedAt: '', deviceId: 'x' } as never;
const patient = { id: 'p1', code: 'К-1', name: 'Мурка', species: 'кошка', createdAt: '', updatedAt: '', deviceId: 'x' } as never;

describe('боль: шкала и балл', () => {
  const fgs = scaleById('feline_grimace_scale')!, csu = scaleById('csu_canine_acute_pain')!;
  it('шкалы боли — только из scales.json, диапазоны оттуда же', () => {
    expect(fgs.totalMin).toBe(0); expect(fgs.totalMax).toBe(10); expect(csu.totalMax).toBe(4);
    expect(SCALES.filter(s => s.kind === 'pain').map(s => painShort(s.id))).toEqual(['CSU', 'CSU', 'FGS']);
  });
  it('проверка балла по диапазону шкалы', () => {
    expect(painScoreError(fgs, '4')).toBeNull();
    expect(painScoreError(fgs, '11')).toBe('Балл FGS: от 0 до 10');
    expect(painScoreError(csu, '5')).toBe('Балл CSU: от 0 до 4');
    expect(painScoreError(csu, '2,5')).toBe('Балл — целое число');
    expect(painScoreError(csu, '')).toBe('Введите балл');
    expect(painScoreError(undefined, '1')).toBe('Выберите шкалу');
  });
  it('запись «FGS 4/10 · 14:05 · АК»', () => {
    const a = quickPainAssessment(fgs, 4);
    expect(a).toMatchObject({ scaleId: 'feline_grimace_scale', total: 4, totalMax: 10, quick: true, answers: {} });
    expect(painScoreText('feline_grimace_scale', 4, 10)).toBe('FGS 4/10');
    expect(painLine({ time: at(15, 14, 5), authorInitials: 'АК', scale: a, rowId: fgs.id })).toBe('FGS 4/10 · 14:05 · АК');
  });
  it('сетка: последняя оценка часа; отменённая не показывается; прошлые часы не переносятся', () => {
    const a1 = ev({ rowId: fgs.id, slot: 2, time: at(15, 14, 5), scale: quickPainAssessment(fgs, 4) });
    const a2 = ev({ rowId: fgs.id, slot: 2, time: at(15, 14, 40), scale: quickPainAssessment(fgs, 6) });
    const b = ev({ rowId: csu.id, slot: 5, time: at(15, 17), scale: quickPainAssessment(csu, 1) });
    const bVoid = ev({ rowId: csu.id, slot: 5, time: at(15, 17), status: 'void', scale: quickPainAssessment(csu, 1) });
    const m = painBySlot([a1, a2, b, bVoid]);
    expect(m.get(2)?.scale?.total).toBe(6);
    expect(m.has(5)).toBe(false);
    expect(m.has(3)).toBe(false);
  });
  it('в PDF: строка «Боль» в сетке и оценка в блоке шкал', () => {
    const e = ev({ rowId: 'feline_grimace_scale', slot: 2, time: at(15, 14, 5), value: 'FGS 4/10', scale: quickPainAssessment(fgs, 4) });
    const model = buildPrintSheet({ day, patient, rxs: [], events: [e], infEvents: [], outcome: null, now: new Date(at(15, 20)), generatedAt: new Date(), defaultWindow: null });
    const row = model.gridRows.find(r => r.id === 'pain-row')!;
    expect(row.cells[2]).toMatchObject({ text: '4/10', sub: 'FGS' });
    expect(model.scales.length).toBe(1);
  });
});

describe('катетеры', () => {
  const place = (id: string, t: string, o: Record<string, unknown> = {}, extra: Partial<MarkEvent> = {}) => ev({ kind: 'catheter', rowId: id, time: t, catheter: { op: 'place', mode: 'new', size: '22', site: 'cephalic', side: 'L', by: 'ПВ', ...o } as never, ...extra });
  const remove = (id: string, t: string, reason: string, extra: Partial<MarkEvent> = {}) => ev({ kind: 'catheter', rowId: id, time: t, catheter: { op: 'remove', reason, by: 'АК' }, ...extra });
  it('строка на карточке «Катетер 22G · лев. передняя · 15.12 · 2-е сутки»', () => {
    const cs = buildCatheters([place('c1', at(15, 14))]);
    expect(catheterLine(cs[0], new Date(at(16, 10)))).toBe('Катетер 22G · лев. передняя · 15.12 · 2-е сутки');
    expect(catheterLine(cs[0], new Date(at(15, 23)))).toBe('Катетер 22G · лев. передняя · 15.12 · 1-е сутки');
  });
  it('сутки от постановки до снятия; порядковые окончания', () => {
    expect(catheterDayN(at(15, 23), at(16, 1))).toBe(2);
    expect(catheterDayN(at(15, 10), at(17, 9))).toBe(3);
    expect([1, 2, 3, 13, 23].map(dayOrdinal)).toEqual(['1-е сутки', '2-е сутки', '3-и сутки', '13-е сутки', '23-и сутки']);
  });
  it('снятие с датой и причиной; несколько катетеров, история сохраняется', () => {
    const evs = [place('c1', at(15, 14)), remove('c1', at(17, 9), 'флебит'), place('c2', at(17, 9, 5), { mode: 'replace', size: '20', site: 'saphenous_lat', side: 'R' })];
    const cs = buildCatheters(evs);
    expect(cs.map(c => c.id)).toEqual(['c2', 'c1']);
    const now = new Date(at(18, 8));
    expect(activeCatheters(cs, now).map(c => c.id)).toEqual(['c2']);
    expect(catheterLine(cs[1], now)).toBe('Катетер 22G · лев. передняя · 15.12 · снят 17.12 · стоял 3 сут.');
    expect(catheterFull(cs[1], now)).toBe('Катетер 22G · лев. передняя · поставлен 15.12 14:00 · новый · ставил ПВ · снят 17.12 09:00 · причина: флебит · АК · стоял 3 сут.');
    expect(catheterLine(cs[0], now)).toBe('Катетер 20G · прав. задняя · 17.12 · 2-е сутки');
  });
  it('отменённая постановка (void) не показывается', () => {
    const p = place('c1', at(15, 14));
    expect(buildCatheters([p, { ...place('c1', at(15, 14)), status: 'void' }])).toHaveLength(0);
  });
  it('проверка ввода и место «другое»', () => {
    expect(normSize(' 22G ')).toBe('22');
    expect(catheterError({ size: '22', site: 'cephalic', by: 'ПВ', at: '2026-12-15T14:00' })).toBeNull();
    expect(catheterError({ size: 'abc', site: 'cephalic', by: 'ПВ', at: '2026-12-15T14:00' })).toMatch(/Размер/);
    expect(catheterError({ size: '22', site: '', by: 'ПВ', at: '2026-12-15T14:00' })).toMatch(/место/);
    expect(catheterError({ size: '22', site: 'other', siteOther: '', by: 'ПВ', at: '2026-12-15T14:00' })).toMatch(/Опишите/);
    expect(catheterError({ size: '22', site: 'cephalic', by: ' ', at: '2026-12-15T14:00' })).toMatch(/Кто/);
    expect(siteText({ site: 'other', siteOther: 'ушная вена', side: '' })).toBe('ушная вена');
  });
  it('сетка суток: постановка и снятие в свой час; за пределами суток — нет', () => {
    const cs = buildCatheters([place('c1', at(15, 14, 20)), remove('c1', at(16, 9), 'замена'), place('c0', at(14, 10))]);
    const m = catheterCells(cs, DAY);
    expect(m.get(2)).toBe('22G'); expect(m.get(21)).toBe('снят');
    const rep = catheterCells(buildCatheters([place('a', at(15, 10)), remove('a', at(15, 13, 0), 'замена'), place('b', at(15, 13, 5))]), DAY);
    expect(rep.get(1)).toBe('снят 22G');
    expect([...m.keys()].sort((a, b) => a - b)).toEqual([2, 21]);
    const from = dayStart(DAY).getTime();
    expect(cathetersInRange(cs, from, from + 86400000).map(c => c.id).sort()).toEqual(['c0', 'c1']);
  });
  it('PDF: блок «Катетеры» и строка в сетке; доска — строка катетера', () => {
    const evs = [place('c1', at(15, 14))];
    const model = buildPrintSheet({ day, patient, rxs: [], events: evs, infEvents: [], outcome: null, now: new Date(at(16, 10)), generatedAt: new Date(), defaultWindow: null, catheterEvents: evs });
    expect(model.catheters).toEqual(['Катетер 22G · лев. передняя · поставлен 15.12 14:00 · новый · ставил ПВ · 2-е сутки']);
    expect(model.gridRows.find(r => r.id === 'cath-row')!.cells[2].text).toBe('22G');
    expect(paginatePrintSheet(model).flatMap(p => p.blocks).some(b => b.t === 'cath')).toBe(true);
    const row = buildBoardPatient({ patient, day, rxs: [], events: [], now: new Date(at(16, 10)), today: DAY, defaultWindow: null, catheters: buildCatheters(evs) });
    expect(row.catheter).toBe('Катетер 22G · лев. передняя · 15.12 · 2-е сутки');
    expect(buildBoardPatient({ patient, day, rxs: [], events: [], now: new Date(), today: DAY, defaultWindow: null }).catheter).toBe('');
  });
});
