import 'fake-indexeddb/auto';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { cancelFutureTimeConfirmation, confirmFutureTime, createPatientDay, db, type MarkEvent, type PatientDay, type Prescription } from '../db/db';
import { buildPrintSheet, paginatePrintSheet } from '../core/print';
import { buildEnoteDaySummary } from '../core/enoteExport';
import { buildEnoteShiftSummary } from '../core/enoteShift';
import { buildSummary } from '../core/summary';
import { buildBoardPatient } from '../core/board';
import { procTotalMl } from '../core/procedures';
import { EnoteExportSheet } from './EnoteExportSheet';
import { DaySummary } from './DaySummary';
import { DayPrintView } from './print';

const at = (s: string) => new Date('2026-12-30T' + s + ':00+03:00').toISOString();
let day: PatientDay;
beforeEach(async () => {
  const mem = new Map<string, string>();
  const storage = { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => { mem.set(k, v); }, removeItem: (k: string) => { mem.delete(k); } };
  vi.stubGlobal('localStorage', storage); vi.stubGlobal('sessionStorage', storage);
  vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date(at('18:00')));
  await db.delete(); await db.open();
  day = await createPatientDay({ code: 'T-1', name: 'Тест', species: 'собака' }, '2026-12-30', {});
  vi.setSystemTime(new Date(at('21:20')));
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

export const rxFixture = (d: PatientDay, id: string, o: Partial<Prescription> = {}): Prescription => ({
  id, patientDayId: d.id, drug: 'Препарат ' + id, concentration: '', concUnit: 'мг/мл', doseMgKg: '1',
  route: 'п/к', frequency: '', slots: [8, 9, 10], windowMin: null, prescribedBy: 'ТТ',
  createdAt: at('18:00'), deviceId: 't', cancelledAt: null, cancelledBy: null, ...o,
});
export const evFixture = (d: PatientDay, id: string, rowId: string, slot: number, time: string): MarkEvent => ({
  id, patientDayId: d.id, kind: 'rx', rowId, slot, time: at(time), value: '5 мл', status: 'done',
  authorInitials: 'ДД', createdAt: at('18:30'), deviceId: 'other',
});

function section(s: string, title: string): string {
  const lines = s.split('\n');
  const i = lines.indexOf(title + ':');
  if (i < 0) return '';
  const out: string[] = [];
  for (const l of lines.slice(i + 1)) { if (!l) break; out.push(l); }
  return out.join('\n');
}

it('неподтверждённые будущие введения не считаются выполненными в сводках, печати, сводке суток и на доске', async () => {
  const rxs = [rxFixture(day, 'будущий'), rxFixture(day, 'обычный', { slots: [8] }), rxFixture(day, 'манипуляция', { entryKind: 'proc', trackVolume: true })];
  const events0 = [evFixture(day, 'f1', 'будущий', 10, '22:10'), evFixture(day, 'f2', 'будущий', 9, '21:40'),
    evFixture(day, 'ok', 'обычный', 8, '20:05'), evFixture(day, 'p1', 'манипуляция', 10, '22:10')];
  await db.prescriptions.bulkAdd(rxs); await db.events.bulkAdd(events0);
  const patient = (await db.patients.get(day.patientId))!;
  const now = new Date();
  const build = async () => {
    const events = await db.events.toArray();
    const model = buildPrintSheet({ day, patient, rxs, events, infEvents: [], outcome: null, now, generatedAt: now, defaultWindow: null });
    const texts = [
      buildEnoteDaySummary(model, day.date),
      buildEnoteShiftSummary(model, null, day.date, 1),
      buildEnoteShiftSummary(model, null, day.date, 1, { events, infEvents: [], outcome: null, now }),
    ];
    const noop = () => {};
    const exportHtml = renderToStaticMarkup(<EnoteExportSheet model={model} now={now} date={day.date} rxs={rxs} events={events} hasPrev={false} onClose={noop} onPrint={noop} />);
    const summary = buildSummary({ day, rxs, events, infEvents: [], drugs: [], now, win: null });
    const summaryHtml = renderToStaticMarkup(<DaySummary day={day} rxs={rxs} events={events} infEvents={[]} drugs={[]} freqs={[]} feedBan="" weightKg={10} now={now} win={null} locked={false} setOpen={noop} />);
    const board = buildBoardPatient({ patient, day, rxs, events, now, today: day.date, defaultWindow: null });
    const printHtml = renderToStaticMarkup(createElement(DayPrintView, { pages: paginatePrintSheet(model) }));
    return { events, texts, exportHtml, summary, summaryHtml, board, printHtml, model };
  };

  const before = await build();
  for (const t of before.texts) {
    expect(section(t, 'Выполненные назначения')).toContain('Препарат обычный');
    expect(section(t, 'Выполненные назначения')).not.toContain('Препарат будущий');
    expect(section(t, 'Манипуляции')).not.toContain('Препарат манипуляция');
    const warnings = t.split('\n').filter(l => l.includes('время в будущем, не подтверждено'));
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain('Препарат будущий');
    expect(warnings[0]).toContain('Препарат манипуляция');
  }
  expect(before.exportHtml).toContain('⚠ время в будущем, не подтверждено: Препарат будущий');
  expect(procTotalMl('манипуляция', before.events)).toBe(0);
  expect(before.model.gridRows.find(r => r.id === 'rx-будущий')!.cells[10].future).toContain('не подтверждено');
  expect(before.printHtml).toContain('время в будущем, не подтверждено');
  expect(before.summaryHtml).toContain('время в будущем, не подтверждено');
  expect(JSON.stringify(before.board)).toContain('время в будущем, не подтверждено');
  const sum = before.summary.meds.find(m => m.rx.id === 'будущий')!;
  expect(sum.slots.filter(s => s.state === 'done')).toHaveLength(0);

  await confirmFutureTime(events0[0], 'ТТ');
  await confirmFutureTime(events0[1], 'ТТ');
  await confirmFutureTime(events0[3], 'ТТ');
  const after = await build();
  for (const t of after.texts) {
    expect(section(t, 'Выполненные назначения')).toContain('Препарат будущий');
    expect(section(t, 'Манипуляции')).toContain('Препарат манипуляция');
    expect(t).not.toContain('время в будущем, не подтверждено');
  }
  expect(procTotalMl('манипуляция', after.events)).toBe(5);
});

it('служебное подтверждение time_ack и его отмена не попадают в сводки, печать и экспорт', async () => {
  const rxs = [rxFixture(day, 'будущий')];
  const mark = evFixture(day, 'ack-mark', 'будущий', 10, '22:10');
  const note: MarkEvent = { ...evFixture(day, 'clinical-note', 'note', 9, '21:00'), kind: 'note', value: null, note: 'Вымышленная заметка о состоянии' };
  await db.prescriptions.bulkAdd(rxs);
  await db.events.bulkAdd([mark, note]);
  const patient = (await db.patients.get(day.patientId))!;
  const check = async () => {
    const events = await db.events.toArray();
    const now = new Date();
    const model = buildPrintSheet({ day, patient, rxs, events, infEvents: [], outcome: null, now, generatedAt: now, defaultWindow: null });
    const noop = () => {};
    const texts = [
      buildEnoteDaySummary(model, day.date),
      buildEnoteShiftSummary(model, null, day.date, 1),
      buildEnoteShiftSummary(model, null, day.date, 1, { events, infEvents: [], outcome: null, now }),
      buildEnoteShiftSummary(model, model, day.date, 0, { events, infEvents: [], outcome: null, now }),
      renderToStaticMarkup(createElement(DayPrintView, { pages: paginatePrintSheet(model) })),
      JSON.stringify(model.notes),
      JSON.stringify(buildBoardPatient({ patient, day, rxs, events, now, today: day.date, defaultWindow: null })),
      renderToStaticMarkup(<DaySummary day={day} rxs={rxs} events={events} infEvents={[]} drugs={[]} freqs={[]} feedBan="" weightKg={10} now={now} win={null} locked={false} setOpen={noop} />),
    ];
    for (const t of texts.slice(0, 3)) expect(t).toContain('Вымышленная заметка о состоянии');
    for (const t of texts) {
      expect(t).not.toContain(mark.time);
      expect(t).not.toContain('Подтверждение будущего времени отменено');
    }
    return model;
  };
  await confirmFutureTime(mark, 'ТТ');
  await check();
  await cancelFutureTimeConfirmation(mark, 'ТТ');
  await check();
  expect(await db.events.count()).toBe(4);
});
