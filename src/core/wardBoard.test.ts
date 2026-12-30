import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import { BOARD_WARD_KEY, NO_WARD_TEXT, readBoardWard, saveBoardWard, wardCounts, wardGroups, wardMoves, wardMoveText, wardTag } from './ward';
import { buildPrintSheet, paginatePrintSheet } from './print';
import { createPatientDay, db, updateWithLog } from '../db/db';

const rows = [
  { id: 'a', ward: 'dogs' as const }, { id: 'b', ward: '' as const }, { id: 'c', ward: 'infectious' as const },
  { id: 'd', ward: 'cats' as const }, { id: 'e', ward: 'dogs' as const },
];
const mem = () => { const m = new Map<string, string>(); return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => { m.set(k, v); }, m }; };

describe('доска: стационары', () => {
  it('счётчики «Все» и по стационарам', () => {
    expect(wardCounts(rows)).toEqual({ all: 5, cats: 1, dogs: 2, infectious: 1 });
  });
  it('«Все»: группы Кошачий → Собачий → Инфекция, без стационара — последней', () => {
    const g = wardGroups(rows, 'all');
    expect(g.map(x => x.title)).toEqual(['Кошачий', 'Собачий', 'Инфекция', 'Стационар не указан']);
    expect(g[1].rows.map(r => r.id)).toEqual(['a', 'e']);
  });
  it('одна палата: только её пациенты, без стационара — в конце; пустые группы не показываются', () => {
    expect(wardGroups(rows, 'dogs').map(x => [x.ward, x.rows.length])).toEqual([['dogs', 2], ['', 1]]);
    expect(wardGroups(rows.filter(r => r.ward !== 'cats'), 'cats').map(x => x.ward)).toEqual(['']);
  });
  it('выбор запоминается локально; по умолчанию и при мусоре — «Все»', () => {
    const s = mem();
    expect(readBoardWard(s)).toBe('all');
    saveBoardWard('infectious', s); expect(s.m.get(BOARD_WARD_KEY)).toBe('infectious'); expect(readBoardWard(s)).toBe('infectious');
    s.setItem(BOARD_WARD_KEY, 'xxx'); expect(readBoardWard(s)).toBe('all');
    expect(readBoardWard(null)).toBe('all');
  });
  it('подпись на карточке: Инфекция жирно со значком, без стационара серым', () => {
    expect(wardTag('infectious')).toEqual({ text: 'Инфекция', strong: true, icon: '☣', muted: false });
    expect(wardTag('cats')).toMatchObject({ text: 'Кошачий', strong: false, icon: '' });
    expect(wardTag('')).toMatchObject({ text: NO_WARD_TEXT, muted: true });
    expect(NO_WARD_TEXT).toBe('стационар не указан');
  });
});

describe('история переводов между стационарами', () => {
  beforeEach(async () => { await Promise.all(db.tables.map(t => t.clear())); });
  it('строка журнала: «стационар: Собачий → Инфекция · время · кто»', () => {
    const at = new Date(Date.UTC(2026, 11, 15, 14, 30) - 3 * 3600000).toISOString();
    expect(wardMoveText({ oldValue: 'dogs', newValue: 'infectious', at, authorInitials: 'АК' })).toBe('стационар: Собачий → Инфекция · 15.12 14:30 · АК');
    expect(wardMoveText({ oldValue: '', newValue: 'cats', at, authorInitials: 'ПВ' })).toBe('стационар: не указан → Кошачий · 15.12 14:30 · ПВ');
  });
  it('смена стационара не затирает старое значение: в журнале остаётся oldValue; переводы — по времени', async () => {
    const day = await createPatientDay({ code: 'С-1', name: 'Рекс', species: 'собака', ward: 'dogs' }, '2026-12-15', {});
    const p = (await db.patients.get(day.patientId))!;
    await updateWithLog(db.patients, 'пациент', day.id, p, { ward: 'infectious' }, 'АК');
    const p2 = (await db.patients.get(day.patientId))!;
    await updateWithLog(db.patients, 'пациент', day.id, p2, { ward: 'dogs', name: 'Рекс' }, 'ПВ');
    const edits = await db.edits.where('patientDayId').equals(day.id).toArray();
    const moves = wardMoves(edits);
    expect(moves.map(e => [e.oldValue, e.newValue, e.authorInitials])).toEqual([['dogs', 'infectious', 'АК'], ['infectious', 'dogs', 'ПВ']]);
    const model = buildPrintSheet({ day, patient: p2, rxs: [], events: [], infEvents: [], outcome: null, now: new Date(), generatedAt: new Date(), defaultWindow: null, edits });
    expect(model.wardMoves).toHaveLength(2);
    expect(model.wardMoves![0]).toMatch(/^стационар: Собачий → Инфекция · \d\d\.\d\d \d\d:\d\d · АК$/);
    const blocks = paginatePrintSheet(model).flatMap(pg => pg.blocks).filter(b => b.t === 'wards');
    expect(blocks).toHaveLength(1);
  });
  it('без переводов блока в PDF нет', async () => {
    const day = await createPatientDay({ code: 'К-1', name: 'Мурка', species: 'кошка' }, '2026-12-15', {});
    const model = buildPrintSheet({ day, patient: undefined, rxs: [], events: [], infEvents: [], outcome: null, now: new Date(), generatedAt: new Date(), defaultWindow: null });
    expect(paginatePrintSheet(model).flatMap(pg => pg.blocks).some(b => b.t === 'wards')).toBe(false);
  });
});
