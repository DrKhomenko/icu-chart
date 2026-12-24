import { describe, expect, it } from 'vitest';
import { buildEnoteShiftSummary } from './enoteShift';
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
