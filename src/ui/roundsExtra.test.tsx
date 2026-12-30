import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { db, createPatientDay, saveSingleMon } from '../db/db';
import * as rounds from '../db/rounds';
import { QuickMarks } from './Rounds';
import { buildSummary } from '../core/summary';
import { buildPrintSheet } from '../core/print';
import { buildEnoteShiftSummary } from '../core/enoteShift';

const at = (h: number, m = 0) => new Date(Date.UTC(2026, 11, 1, h, m) - 3 * 3600000);
const make = () => createPatientDay({ code: '', name: 'Тест', species: 'собака' }, '2026-12-01', {});
beforeEach(async () => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(at(14, 20)); await db.delete(); await db.open(); });
afterEach(() => { vi.useRealTimers(); });

describe('независимые быстрые отметки и новые поля обхода', () => {
  it('«Пописал» и «Стул» в одном часу одновременно отмечены по данным БД; отмена снимает только одну', async () => {
    const day = await make();
    await saveSingleMon({ day, rowId: 'urine', slot: 2, value: '45 мл', authorInitials: 'ТТ' });
    const urine = await rounds.quickMark(day.patientId, 'urine', 'ТТ');
    const stool = await rounds.quickMark(day.patientId, 'stool', 'ТТ');
    const patient = (await db.patients.get(day.patientId))!;
    const render = async () => {
      const active = rounds.activeQuickMarks(await db.days.toArray(), await db.events.toArray(), patient.id, new Date(Date.now()));
      return renderToStaticMarkup(createElement(QuickMarks, { patient, active }));
    };
    const pressed = (html: string) => [...html.matchAll(/<button[^>]*aria-pressed="true"[^>]*><span>([^<]+)<\/span>/g)].map(m => m[1]);
    expect(urine.created).toBe(false);
    expect(pressed(await render())).toEqual(['Пописал', 'Стул']);
    vi.setSystemTime(at(15, 1));
    expect(pressed(await render())).toEqual([]);
    vi.setSystemTime(at(14, 25));
    await rounds.undoQuickMark(stool, 'ТТ');
    expect(pressed(await render())).toEqual(['Пописал']);
    const events = await db.events.toArray();
    expect(events.find(e => e.rowId === 'urine')?.value).toBe('45 мл');
  });

  it('сохраняет глюкозу, катетер и qSOFA 0 в существующие строки и показывает их везде', async () => {
    const day = await make();
    await rounds.saveRound(day.patientId, { values: { glucose: '5,6', catheter: 'было', qsofa: '0' } }, 'ТТ');
    const events = await db.events.where('patientDayId').equals(day.id).toArray();
    expect(events.map(e => [e.kind, e.rowId, e.slot, e.value, e.status, e.carried]).sort()).toEqual([
      ['mon', 'catheter', 2, 'было', 'done', false],
      ['mon', 'glucose', 2, '5,6', 'done', false],
      ['mon', 'qsofa', 2, '0', 'done', false],
    ]);
    const patient = await db.patients.get(day.patientId);
    const summary = buildSummary({ day, rxs: [], events, infEvents: [], drugs: [], now: at(14, 20), win: null });
    expect(summary.vitals.filter(v => ['glucose', 'catheter', 'qsofa'].includes(v.id)).map(v => [v.id, v.value]).sort()).toEqual([
      ['catheter', 'было'], ['glucose', '5,6 ммоль/л'], ['qsofa', '0'],
    ]);
    const sheet = buildPrintSheet({ day, patient, rxs: [], events, infEvents: [], outcome: null, now: at(14, 20), generatedAt: at(14, 20), defaultWindow: null });
    for (const [id, value] of [['glucose', '5,6'], ['catheter', 'было'], ['qsofa', '0']])
      expect(sheet.gridRows.find(r => r.id === 'mon-' + id)?.cells[2].text).toBe(value);
    const text = buildEnoteShiftSummary(sheet, null, '2026-12-01', 0);
    for (const label of ['Глюкоза', 'Катетер', 'qSOFA']) expect(text).toContain(label);

    vi.setSystemTime(at(15, 10));
    await rounds.saveRound(day.patientId, { values: { glucose: '', catheter: '', qsofa: '3' } }, 'ТТ');
    const next = (await db.events.toArray()).filter(e => e.slot === 3);
    expect(next.map(e => [e.rowId, e.value])).toEqual([['qsofa', '3']]);
    for (const bad of ['4', '-1', '1.5', 'abc'])
      await expect(rounds.saveRound(day.patientId, { values: { qsofa: bad } }, 'ТТ')).rejects.toThrow('qSOFA');
    await expect(rounds.saveRound(day.patientId, { values: { glucose: 'abc' } }, 'ТТ')).rejects.toThrow('Глюкоза');
    await expect(rounds.saveRound(day.patientId, { values: { qsofa: '0' } }, 'ТТ')).rejects.toBeInstanceOf(rounds.NeedsConfirm);
  });
});
