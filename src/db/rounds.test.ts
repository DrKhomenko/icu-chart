import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPatientDay, db, openFutureDayNow, saveSingleMon, type Outcome } from './db';
import { NeedsConfirm, quickMark, roundPatients, saveRound, undoQuickMark } from './rounds';
import { buildSummary } from '../core/summary';
import { buildPrintSheet } from '../core/print';
import { buildEnoteShiftSummary } from '../core/enoteShift';
import { setFeedBan } from '../core/feeding';
import { makeBp } from '../core/vitals';
import { painScalesFor } from '../core/scales';
import { admitOptions } from '../core/day';
import { readGridWindow, saveGridWindow, shiftWindow, windowSlots, windowStart } from '../core/zoom';

const D = '2026-12-01';
const at = (h: number, m = 0, day = 1) => new Date(Date.UTC(2026, 11, day, h, m) - 3 * 3600000);
const make = (name = 'Тест 1', species = 'собака', date = D, extra: Partial<Parameters<typeof createPatientDay>[0]> = {}) =>
  createPatientDay({ code: '', name, species, ...extra }, date, {});

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(at(14, 20));
  await db.delete();
  await db.open();
});
afterEach(() => { vi.useRealTimers(); });

describe('быстрые отметки со списка', () => {
  it('пишет мочу, стул, еду и рвоту в текущий час; данные видны в сводке и экспорте', async () => {
    const day = await make();
    await saveSingleMon({ day, rowId: 'temp', slot: 2, value: '38,5', authorInitials: 'ТТ' });
    for (const id of ['urine', 'stool', 'appetite', 'vomit'] as const) await quickMark(day.patientId, id, 'ТТ');
    const events = await db.events.where('patientDayId').equals(day.id).toArray();
    const marks = events.filter(e => e.rowId !== 'temp');
    expect(marks.map(e => [e.kind, e.rowId, e.slot, e.value, e.status, e.carried, e.authorInitials])).toEqual(expect.arrayContaining([
      ['mon', 'urine', 2, '+', 'done', false, 'ТТ'],
      ['mon', 'stool', 2, 'было', 'done', false, 'ТТ'],
      ['mon', 'appetite', 2, 'было', 'done', false, 'ТТ'],
      ['mon', 'vomit', 2, 'было', 'done', false, 'ТТ'],
    ]));
    expect(marks).toHaveLength(4);
    expect(marks.every(e => e.time === at(14, 20).toISOString())).toBe(true);
    const summary = buildSummary({ day, rxs: [], events, infEvents: [], drugs: [], now: at(14, 20), win: null });
    expect(summary.vitals.filter(v => ['urine', 'stool', 'appetite', 'vomit'].includes(v.id)).map(v => v.value)).toEqual(['было', 'было', 'было', 'было']);
    const patient = await db.patients.get(day.patientId);
    const sheet = buildPrintSheet({ day, patient, rxs: [], events, infEvents: [], outcome: null, now: at(14, 20), generatedAt: at(14, 20), defaultWindow: null });
    const text = buildEnoteShiftSummary(sheet, null, D, 0);
    for (const label of ['Диурез', 'Стул', 'Аппетит', 'Рвота']) expect(text).toContain(label);
  });

  it('ночью до 12:00 пишет в предыдущие сутки листа, а новые сутки создаёт при необходимости', async () => {
    const day = await make();
    vi.setSystemTime(at(3, 10, 2));
    const night = await quickMark(day.patientId, 'urine', 'ТТ');
    expect([night.event.patientDayId, night.event.slot]).toEqual([day.id, 15]);
    vi.setSystemTime(at(12, 5, 2));
    const noon = await quickMark(day.patientId, 'stool', 'ТТ');
    const next = await db.days.get(noon.event.patientDayId);
    expect(next?.date).toBe('2026-12-02');
    expect(noon.event.slot).toBe(0);
  });

  it('не дублирует и не затирает подробные значения; отмена восстанавливает прежнюю запись', async () => {
    const day = await make();
    const volume = await saveSingleMon({ day, rowId: 'urine', slot: 2, value: '45 мл', authorInitials: 'ТТ' });
    const same = await quickMark(day.patientId, 'urine', 'ТТ');
    expect(same.created).toBe(false);
    expect(same.event.id).toBe(volume.id);

    await saveSingleMon({ day, rowId: 'stool', slot: 2, value: 'не было', authorInitials: 'ТТ' });
    const stool = await quickMark(day.patientId, 'stool', 'ТТ');
    await undoQuickMark(stool, 'ТТ');
    const vomit = await quickMark(day.patientId, 'vomit', 'ТТ');
    await undoQuickMark(vomit, 'ТТ');

    const events = await db.events.where('patientDayId').equals(day.id).toArray();
    const last = (row: string) => events.filter(e => e.rowId === row).sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
    expect(last('urine').value).toBe('45 мл');
    expect(last('stool').value).toBe('не было');
    expect(last('vomit').status).toBe('void');
  });

  it('не отменяет более позднюю запись другого сотрудника', async () => {
    const day = await make();
    const m = await quickMark(day.patientId, 'vomit', 'ТТ');
    vi.setSystemTime(at(14, 21));
    await saveSingleMon({ day, rowId: 'vomit', slot: 2, value: 'не было', authorInitials: 'ДД' });
    await expect(undoQuickMark(m, 'ТТ')).rejects.toThrow('уже изменили');
  });

  it('требует инициалы, подтверждение при запрете кормления и не пишет выписанному пациенту', async () => {
    const day = await make();
    await expect(quickMark(day.patientId, 'urine', '')).rejects.toThrow('кто отмечает');
    await setFeedBan(day.id, at(13), 'ТТ', '');
    await expect(quickMark(day.patientId, 'appetite', 'ТТ')).rejects.toBeInstanceOf(NeedsConfirm);
    const fed = await quickMark(day.patientId, 'appetite', 'ТТ', true);
    expect(fed.event.note).toContain('запрете');
    await db.days.update(day.id, { closedAt: at(14).toISOString() });
    await expect(quickMark(day.patientId, 'urine', 'ТТ')).rejects.toThrow('закрыта');
  });
});

describe('утренний пациент только с будущим листом', () => {
  it('объясняет, когда откроется лист, и показывает понятные варианты поступления', async () => {
    const day = await make('Тест 1', 'собака', '2026-12-02');
    vi.setSystemTime(at(11, 52, 2));
    await expect(quickMark(day.patientId, 'urine', 'ТТ')).rejects.toThrow('Лист откроется в 12:00');
    expect(await db.events.count()).toBe(0);
    expect(admitOptions(at(11, 52, 2))).toEqual([
      { id: 'current', key: D, title: 'На сейчас (до 12:00)', detail: 'сутки 01.12.2026 — пациент уже в ОРИТ, отметки сразу' },
      { id: 'next', key: '2026-12-02', title: 'Заранее с 12:00', detail: 'сутки 02.12.2026 — на следующую смену' },
    ]);
    vi.setSystemTime(at(12, 0, 2));
    expect((await quickMark(day.patientId, 'urine', 'ТТ')).event.patientDayId).toBe(day.id);
  });
  it('переносит пустой будущий лист на текущие сутки с записью в журнал', async () => {
    const day = await make('Тест 1', 'собака', '2026-12-02');
    vi.setSystemTime(at(11, 52, 2));
    expect(await openFutureDayNow(day.id, 'ТТ')).toBe(day.id);
    expect((await db.days.get(day.id))?.date).toBe(D);
    expect(await db.days.count()).toBe(1);
    expect(await db.edits.toArray()).toEqual(expect.arrayContaining([
      expect.objectContaining({ field: 'date', oldValue: '2026-12-02', newValue: D, authorInitials: 'ТТ' }),
    ]));
    expect((await quickMark(day.patientId, 'urine', 'ТТ')).event.patientDayId).toBe(day.id);
  });

  it('для заполненного будущего листа создаёт отдельный текущий и сохраняет все данные', async () => {
    const day = await make('Тест 1', 'собака', '2026-12-02');
    vi.setSystemTime(at(11, 52, 2));
    await saveSingleMon({ day, rowId: 'pulse', slot: 0, value: '90', authorInitials: 'ТТ' });
    const events = await db.events.toArray();
    const id = await openFutureDayNow(day.id, 'ТТ');
    expect(id).not.toBe(day.id);
    expect(await db.days.get(id)).toMatchObject({ date: D, hospitalDay: '1' });
    expect(await db.days.get(day.id)).toMatchObject({ date: '2026-12-02', hospitalDay: '2' });
    expect(await db.events.toArray()).toEqual(events);
    expect(await openFutureDayNow(day.id, 'ТТ')).toBe(id);
    expect(await db.days.count()).toBe(2);
  });

  it('не переносит будущий лист, если в нём есть назначение', async () => {
    const day = await make('Тест 1', 'собака', '2026-12-02');
    vi.setSystemTime(at(11, 52, 2));
    const rx = { id: 'rx-test', patientDayId: day.id, drug: 'Тест', concentration: '', concUnit: '', doseMgKg: '', route: '', frequency: '', slots: [0], windowMin: null, prescribedBy: 'ТТ', createdAt: at(11, 52, 2).toISOString(), deviceId: 'test', cancelledAt: null, cancelledBy: null };
    await db.prescriptions.add(rx as never);
    const id = await openFutureDayNow(day.id, '');
    expect(id).not.toBe(day.id);
    expect((await db.days.get(day.id))?.date).toBe('2026-12-02');
    expect(await db.prescriptions.get('rx-test')).toMatchObject(rx);
  });

});

describe('обход', () => {
  it('выбирает только активных пациентов нужного зала в исходном порядке', async () => {
    const a = await make('Тест А', 'собака');
    const b = await make('Тест Б', 'кошка');
    const c = await make('Тест В', 'собака', D, { ward: 'infectious' });
    const d = await make('Тест Г', 'собака');
    const e = await make('Тест Д', 'собака', D, { status: 'planned' });
    const f = await make('Тест Е', 'собака');
    const g = await make('Тест Ж', 'собака');
    await db.patients.update(f.patientId, { archivedAt: at(13).toISOString() });
    const rows = await Promise.all([g, f, e, d, c, b, a].map(async x => ({ p: (await db.patients.get(x.patientId))! })));
    const outcome: Outcome = { id: 'o1', patientId: d.patientId, patientDayId: d.id, kind: 'discharged', time: at(13).toISOString(), doctor: 'ТТ', ownerConsent: true, authorInitials: 'ТТ', createdAt: at(13).toISOString(), deviceId: 't', cancelledRxIds: [], stopEventIds: [] };
    const names = (w: Parameters<typeof roundPatients>[1]) => roundPatients(rows, w, [outcome]).map(r => r.p.name);
    expect(names('all')).toEqual(['Тест Ж', 'Тест В', 'Тест Б', 'Тест А']);
    expect(names('dogs')).toEqual(['Тест Ж', 'Тест А']);
    expect(names('cats')).toEqual(['Тест Б']);
    expect(names('infectious')).toEqual(['Тест В']);
  });

  it('сохраняет только заполненные поля и боль в текущие сутки', async () => {
    const day = await make();
    await saveSingleMon({ day, rowId: 'temp', slot: 0, value: '38,1', authorInitials: 'ТТ' });
    const scale = painScalesFor('собака')[0];
    await saveRound(day.patientId, { values: { pulse: '110', bp: makeBp('120', '80', ''), temp: '' }, pain: { scaleId: scale.id, score: '1' } }, 'ТТ');
    const events = await db.events.where('patientDayId').equals(day.id).toArray();
    expect(events.filter(e => e.slot === 2).map(e => [e.kind, e.rowId]).sort()).toEqual([['mon', 'pulse'], ['mon', 'bp'], ['scale', scale.id]].sort());
    expect(events.filter(e => e.rowId === 'temp')).toHaveLength(1);
  });

  it('не сохраняет неверные числа и не заменяет существующее значение без подтверждения', async () => {
    const day = await make();
    await expect(saveRound(day.patientId, { values: { temp: 'abc', pulse: '100' } }, 'ТТ')).rejects.toThrow('Температура');
    await expect(saveRound(day.patientId, { values: {} }, 'ТТ')).rejects.toThrow('хотя бы одно');
    expect(await db.events.count()).toBe(0);
    await saveSingleMon({ day, rowId: 'pulse', slot: 2, value: '90', authorInitials: 'ТТ' });
    let confirm: NeedsConfirm | undefined;
    try { await saveRound(day.patientId, { values: { pulse: '100', rr: '20' } }, 'ТТ'); }
    catch (e) { if (e instanceof NeedsConfirm) confirm = e; else throw e; }
    expect(confirm).toBeDefined();
    expect(await db.events.count()).toBe(1);
    await saveRound(day.patientId, { values: { pulse: '100', rr: '20' }, replaceConfirmed: confirm!.signature }, 'ТТ');
    expect(await db.events.count()).toBe(3);
  });
});

describe('окно 6 часов', () => {
  it('центрируется вокруг текущего часа и не выходит за границы суток', () => {
    expect(windowSlots(windowStart(0))).toEqual([0, 1, 2, 3, 4, 5]);
    expect(windowSlots(windowStart(1))).toEqual([0, 1, 2, 3, 4, 5]);
    expect(windowSlots(windowStart(10))).toEqual([8, 9, 10, 11, 12, 13]);
    expect(windowSlots(windowStart(23))).toEqual([18, 19, 20, 21, 22, 23]);
    expect(shiftWindow(0, -1)).toBe(0);
    expect(shiftWindow(8, -1)).toBe(2);
    expect(shiftWindow(8, 1)).toBe(14);
    expect(shiftWindow(14, 1)).toBe(18);
    expect(shiftWindow(18, 1)).toBe(18);
    for (let i = 0; i < 24; i++) expect(windowSlots(windowStart(i))).toContain(i);
  });

  it('по умолчанию 6 ч на телефоне и 24 ч на широком экране; выбор сохраняется', () => {
    const m = new Map<string, string>();
    const store = { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => { m.set(k, v); } };
    expect(readGridWindow(true, store)).toBe(6);
    expect(readGridWindow(false, store)).toBe(24);
    saveGridWindow(24, store);
    expect(readGridWindow(true, store)).toBe(24);
    saveGridWindow(6, store);
    expect(readGridWindow(false, store)).toBe(6);
  });
});
