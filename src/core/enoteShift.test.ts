import { describe, expect, it } from 'vitest';
import { buildEnoteShiftSummary, defaultShift } from './enoteShift';
import type { PrintSheetModel } from './print';

const cells = (bySlot: Record<number, string>) => Array.from({ length: 24 }, (_, i) => (bySlot[i] ? { kind: 'value', text: bySlot[i] } : { kind: 'empty', text: '' })) as PrintSheetModel['gridRows'][number]['cells'];
const done = (slots: number[]) => Array.from({ length: 24 }, (_, i) => (slots.includes(i) ? { kind: 'done', text: '✓' } : { kind: 'empty', text: '' })) as PrintSheetModel['gridRows'][number]['cells'];
const model = (p: Partial<PrintSheetModel>) => ({ patientName: 'Винтик', species: '', age: '', ownerName: '', code: '', weightText: '', problems: '', notes: [], gridRows: [], scales: [], infusions: [], ...p }) as unknown as PrintSheetModel;

describe('история за смену врачей', () => {
  it('дневная смена берёт 09–12 с прошлого листа и 12–19 с текущего', () => {
    const prev = model({ gridRows: [{ id: 't', kind: 'mon', label: 'Т', cells: cells({ 20: '37,0', 21: '38,1', 23: '38,4' }) }, { id: 'rx-0', kind: 'rx', label: 'Серения', cells: done([22]) }] });
    const cur = model({ gridRows: [
      { id: 't', kind: 'mon', label: 'Т', cells: cells({ 0: '38,6', 6: '39,0', 7: '40,0' }) },
      { id: 'rx-1', kind: 'rx', label: 'Серения', cells: done([2, 9]) },
    ] });
    const t = buildEnoteShiftSummary(cur, prev, '2026-12-23', 0);
    expect(t).toContain('дневная смена');
    expect(t).toContain('38,1–39');
    expect(t).not.toContain('37');
    expect(t).not.toContain('40');
    expect(t).toContain('Серения — 10:00, 14:00');
  });
  it('ночная смена 19–09 целиком с текущего листа', () => {
    const cur = model({ gridRows: [
      { id: 't', kind: 'mon', label: 'Т', cells: cells({ 6: '39,0', 7: '38,2', 20: '38,0', 21: '37,5' }) },
      { id: 'rx-1', kind: 'rx', label: 'Серения', cells: done([6, 8, 20, 21]) },
    ] });
    const t = buildEnoteShiftSummary(cur, null, '2026-12-23', 1);
    expect(t).toContain('ночная смена');
    expect(t).toContain('38–38,2');
    expect(t).not.toContain('39');
    expect(t).not.toContain('37,5');
    expect(t).toContain('Серения — 20:00, 08:00');
  });
});

describe('разделы листа в тексте смены', () => {
  it('инфузии, жидкости, катетеры, палата и исход не теряются', () => {
    const cur = model({ infusions: [{ solution: 'Стерофундин', detail: '10 мл/ч', mlText: '120 мл' }], fluids: ['Глюкоза 5%'], catheters: ['ПВК'], wardMoves: ['Перевод в ОРИТ'], outcome: 'Выписан' } as Partial<PrintSheetModel>);
    const t = buildEnoteShiftSummary(cur, null, '2026-12-23', 1);
    for (const x of ['Стерофундин', 'Глюкоза 5%', 'ПВК', 'Перевод в ОРИТ', 'Выписан']) expect(t).toContain(x);
  });
});

describe('разделы листа по часам смены', () => {
  const ev = (p: Record<string, unknown>) => ({ status: 'done', createdAt: '2026-12-22T10:00:00+03:00', authorInitials: 'АХ', patientDayId: 'd', slot: 0, value: null, ...p }) as unknown as import('../db/db').MarkEvent;
  const inf = (kind: string, time: string) => ({ id: kind + time, infusionId: 'i1', kind, time, createdAt: time, solution: 'Стерофундин', additives: '', rate: '10', rateUnit: 'мл/ч', authorInitials: 'АХ' }) as unknown as import('../db/db').InfEvent;
  const cath = (id: string, op: string, time: string) => ev({ id, kind: 'catheter', rowId: id, time, catheter: { op, size: '22', site: 'jugular', by: 'АХ' } });
  const fl = (id: string, time: string, pct: string) => ev({ id, kind: 'fluid', rowId: 'p1', time, fluid: { v: 1, op: 'dehyd', src: '', data: { checked: [], suggested: null, pct: 5, pctLabel: pct, confirmedBy: 'АХ', confirmedAt: time } } });
  const src = {
    now: new Date('2026-12-24T12:00:00+03:00'),
    infEvents: [inf('start', '2026-12-22T20:00:00+03:00')],
    events: [
      fl('f1', '2026-12-23T10:00:00+03:00', 'Утро5'), fl('f2', '2026-12-23T15:00:00+03:00', 'День5'), fl('f3', '2026-12-23T21:00:00+03:00', 'Ночь5'),
      cath('c1', 'place', '2026-12-22T21:00:00+03:00'), cath('c1', 'remove', '2026-12-23T10:30:00+03:00'),
      cath('c2', 'place', '2026-12-23T14:00:00+03:00'),
    ],
    outcome: { kind: 'discharged', time: '2026-12-23T10:00:00+03:00', doctor: 'АХ' } as unknown as import('../db/db').Outcome,
  };
  const prev = model({ wardMoves: ['стационар: ОРИТ → терапия · 23.12 10:15 · АХ', 'стационар: терапия → ОРИТ · 22.12 22:00 · АХ'] });
  const cur = model({ weightText: '10 кг', wardMoves: ['стационар: ОРИТ → хирургия · 23.12 15:00 · АХ', 'стационар: хирургия → ОРИТ · 23.12 21:00 · АХ'] });

  it('дневная смена: только 09–19, исход прошлого листа в 10:00 входит', () => {
    const t = buildEnoteShiftSummary(cur, prev, '2026-12-23', 0, src);
    for (const x of ['Утро5', 'День5', 'снят 10:30', 'поставлен 14:00', '23.12 10:15', '23.12 15:00', '10:00', 'за смену 100 мл']) expect(t).toContain(x);
    for (const x of ['Ночь5', 'поставлен 21:00', '22.12 22:00', '23.12 21:00', 'за лист']) expect(t).not.toContain(x);
  });
  it('ночная смена: только 19–09, катетер без постановки и снятия не дублируется', () => {
    const t = buildEnoteShiftSummary(cur, prev, '2026-12-23', 1, { ...src, outcome: null });
    for (const x of ['Ночь5', '23.12 21:00', 'за смену 140 мл']) expect(t).toContain(x);
    for (const x of ['Утро5', 'День5', 'Катетер', '23.12 10:15', '23.12 15:00', 'Выписан']) expect(t).not.toContain(x);
  });
});

describe('даты листа без сдвига часового пояса', () => {
  it('утренняя заметка прошлого листа в дневной смене, ночная смена до следующего утра', () => {
    const prev = { patientName: 'В', notes: [{ time: '10:00', text: 'УТРО-ЗАМЕТКА' }], gridRows: [], scales: [], infusions: [] } as unknown as PrintSheetModel;
    const cur = { patientName: 'В', notes: [], gridRows: [], scales: [], infusions: [] } as unknown as PrintSheetModel;
    expect(buildEnoteShiftSummary(cur, prev, '2026-12-23', 0)).toContain('УТРО-ЗАМЕТКА');
    expect(buildEnoteShiftSummary(cur, prev, '2026-12-23', 1)).toContain('23.12.2026–24.12.2026');
  });
});

describe('выбор смены по умолчанию', () => {
  it('утром после ночи — ночная, днём и при вечерней сдаче — дневная', () => {
    expect(defaultShift(new Date(Date.UTC(2026, 11, 25, 10, 0) - 3 * 3600000))).toBe(1);
    expect(defaultShift(new Date(Date.UTC(2026, 11, 25, 15, 0) - 3 * 3600000))).toBe(0);
    expect(defaultShift(new Date(Date.UTC(2026, 11, 25, 19, 30) - 3 * 3600000))).toBe(0);
    expect(defaultShift(new Date(Date.UTC(2026, 11, 25, 22, 0) - 3 * 3600000))).toBe(1);
  });
});
