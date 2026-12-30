import 'fake-indexeddb/auto';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createElement, isValidElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { addEvent, IcuDb, createNextDay, createPatientDay, db, installStampHooks, recordOutcome, setCurrentInitials, type MarkEvent, type PatientDay, type Prescription } from '../db/db';
import { DayScreen } from './DayScreen';
import { ProcSheet, RxSheet } from './sheets';


const ctl = vi.hoisted(() => ({
  active: false, slot: 0, values: [] as unknown[],
  queries: new Map<number, unknown>(), pending: [] as Promise<void>[],
}));

vi.mock('react', async importOriginal => {
  const r = await importOriginal<typeof import('react')>();
  const useState = ((initial: unknown) => {
    if (!ctl.active) return r.useState(initial);
    const i = ctl.slot++;
    if (!(i in ctl.values)) ctl.values[i] = typeof initial === 'function' ? (initial as () => unknown)() : initial;
    r.useState(initial);
    return [ctl.values[i], (v: unknown) => { ctl.values[i] = typeof v === 'function' ? (v as (p: unknown) => unknown)(ctl.values[i]) : v; }];
  }) as typeof r.useState;
  const useRef = ((initial: unknown) => {
    if (!ctl.active) return r.useRef(initial);
    const i = ctl.slot++;
    if (!(i in ctl.values)) ctl.values[i] = { current: initial };
    r.useRef(initial);
    return ctl.values[i];
  }) as typeof r.useRef;
  const m = { ...r, useState, useRef };
  return { ...m, default: m };
});

vi.mock('dexie-react-hooks', () => ({
  useLiveQuery: (fn: () => Promise<unknown>) => {
    if (!ctl.active) return undefined;
    const i = ctl.slot++;
    if (!ctl.queries.has(i)) {
      ctl.queries.set(i, undefined);
      ctl.pending.push(Promise.resolve(fn()).then(v => { ctl.queries.set(i, v); }));
    }
    return ctl.queries.get(i);
  },
}));

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type El = { type: any; props: Record<string, any> };
function elements(node: ReactNode): El[] {
  if (Array.isArray(node)) return node.flatMap(elements);
  if (!isValidElement(node)) return [];
  const el = node as unknown as El;
  if (typeof el.type === 'function' &&  (el.type.name === 'Grid' || el.type.name === 'CancelReasonButtons') && ctl.active) return [el, ...elements(el.type(el.props))];
  return [el, ...elements(el.props.children)];
}
const text = (n: ReactNode): string => {
  if (Array.isArray(n)) return n.map(text).join('');
  if (isValidElement(n)) return text((n as unknown as El).props.children);
  return typeof n === 'string' || typeof n === 'number' ? String(n) : '';
};

let day: PatientDay;
beforeEach(async () => {
  const mem = new Map<string, string>();
  const storage = { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => { mem.set(k, v); }, removeItem: (k: string) => { mem.delete(k); } };
  vi.stubGlobal('localStorage', storage);
  vi.stubGlobal('sessionStorage', storage);
  setCurrentInitials('ТТ');
  await db.delete(); await db.open();
  day = await createPatientDay({ code: 'T-1', name: 'Тест', species: 'собака' }, '2026-12-30', {});
});
afterEach(() => { ctl.active = false; vi.restoreAllMocks(); vi.useRealTimers(); vi.unstubAllGlobals(); });

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function mount(component: (props: any) => ReactNode, props: Record<string, unknown>) {
  ctl.slot = 0; ctl.values = []; ctl.queries = new Map(); ctl.pending = [];
  let tree: ReactNode = null;
  let all: El[] = [];
  function Harness() {
    ctl.active = true; ctl.slot = 0;
    try { tree = component(props); all = elements(tree); return null; }
    finally { ctl.active = false; }
  }
  const render = () => { renderToStaticMarkup(createElement(Harness)); };
  render();
  for (let i = 0; i < 3; i++) { await Promise.all(ctl.pending); render(); }
  const find = (label: string) => all.find(e => e.type === 'button' && (text(e.props.children) === label || e.props['aria-label'] === label));
  const button = (label: string) => { const b = find(label); if (!b) throw new Error('Нет кнопки: ' + label); return b; };
  const click = (label: string) => { const b = button(label); const p = b.props.onClick(); render(); return p as Promise<void> | undefined; };
  return {
    render, find, button, click,
    all: () => all,
    tree: () => tree,
    fill(label: string, value: string) {
      const f = all.find(e => e.props.label === label && typeof e.props.onChange === 'function');
      if (!f) throw new Error('Нет поля: ' + label);
      f.props.onChange(value); render();
    },
  };
}
import { applyCourseEdit, cancelCourseFrom, type RxClinicalPatch } from '../db/courseApply';
import { courseCopyId } from '../core/course';
import { allTasks, nextRxInHour, overdueCount, overdueSplit, rxSlots, stateOf } from '../core/compute';
import type { PrintPage } from '../core/print';
import { planItems } from '../core/plan';
import { buildBoardPatient, overdueListOf } from '../core/board';
import { syncOnce } from '../sync/engine';
import { compareVersions, type RemoteRow } from '../sync/core';
import type { SyncClient } from '../sync/client';

const at = (hm: string, date = '2026-12-30') => new Date(date + 'T' + hm + ':00' + '+03:00').toISOString();
const now = new Date(at('22:30'));
type Reason = 'entered_in_error' | 'discontinued';
const label: Record<Reason, string> = { entered_in_error: 'Назначено ошибочно', discontinued: 'Отменено врачом' };
const cancel = cancelCourseFrom as unknown as (rx: Prescription, d: PatientDay, author: string, time?: string, reason?: Reason) => Promise<void>;
const base = (o: Partial<Prescription> = {}): Prescription => ({
  id: 'rx1', patientDayId: day.id, drug: 'Тестовый препарат', concentration: '', concUnit: 'мг/мл', doseMgKg: '1',
  route: 'п/к', frequency: '', slots: [6, 7, 8, 9], windowMin: null, prescribedBy: 'ТТ',
  createdAt: at('18:00'), deviceId: 't', cancelledAt: null, cancelledBy: null, ...o,
});

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(at('20:00')));
});

async function screen(dayId = day.id) {
  const ui = await mount(DayScreen, { dayId, onBack: () => {}, onOpen: () => {}, topRight: null });
  const count = ui.all().filter(e => e.type === 'button' && text(e.props.children).startsWith('Отменено:')).length;
  for (let i = 0; i < count; i++) {
    const b = ui.all().filter(e => e.type === 'button' && text(e.props.children).startsWith('Отменено:'))[i];
    b.props.onClick(); ui.render();
  }
  return ui;
}
function grid(ui: Awaited<ReturnType<typeof screen>>, r: Prescription) {
  const row = ui.all().find(e => e.props['data-row'] === (r.entryKind === 'proc' ? 'proc:' : 'rx:') + r.id);
  expect(row).toBeTruthy();
  const html = renderToStaticMarkup(createElement('div', null, row!.props.children));
  const cells = elements(row!.props.children);
  return { html, cell: (h: number) => {
    const c = cells.find(e => e.props['aria-label'] === r.drug + ' ' + h)!;
    expect(c).toBeTruthy();
    return renderToStaticMarkup(createElement('div', { title: c.props.title }, c.props.children));
  } };
}
function printed(ui: Awaited<ReturnType<typeof screen>>, r: Prescription) {
  const view = ui.all().find(e => typeof e.type === 'function' && e.type.name === 'DayPrintView')!;
  const pages = view.props.pages as PrintPage[];
  return pages[0].model.gridRows.find(row => row.id === (r.entryKind === 'proc' ? 'proc-' : 'rx-') + r.id)!;
}

async function checkExcluded() {
  const d = (await db.days.get(day.id))!;
  const rxs = await db.prescriptions.toArray();
  expect(allTasks(d, rxs).filter(t => t.kind === 'rx')).toEqual([]);
  expect(overdueCount(d, rxs, [], now, null)).toBe(overdueCount(d, [], [], now, null));
  expect(overdueSplit(d, rxs, [], now, null).rx).toBe(0);
  for (const slot of [6, 7, 8, 9]) expect(nextRxInHour({ kind: 'rx', rowId: 'other', slot }, d, rxs, [], now, null)).toBeNull();
  expect(planItems(d, 'Тест', rxs, [], now, null).filter(t => t.kind === 'rx')).toEqual([]);
  expect(overdueListOf(d, rxs, [], now, null)).toEqual([]);
  const patient = (await db.patients.get(d.patientId))!;
  expect(buildBoardPatient({ patient, day: d, rxs, events: [], now, today: d.date, defaultWindow: null }).overdue).toBe(
    buildBoardPatient({ patient, day: d, rxs: [], events: [], now, today: d.date, defaultWindow: null }).overdue);
}


import { MarkSheet } from './sheets';
import { withCancelReasons } from '../core/compute';
import { DayPrintView } from './print';

const kinds = [undefined, 'proc'] as const;
async function discontinuedFixture(kind?: 'proc') {
  const r = base({ entryKind: kind, doseMgKg: '', doseMg: '2', slots: [6, 7, 9, 10] });
  await db.prescriptions.add(r);
  await db.events.add({ id: 'm-done', patientDayId: day.id, kind: 'rx', rowId: r.id, slot: 6, time: at('18:05'), value: '1', status: 'done', authorInitials: 'ТТ', createdAt: at('18:05'), deviceId: 't' });
  vi.setSystemTime(new Date(at('21:10')));
  await cancel(r, day, 'ТТ', at('21:10'), 'discontinued');
  return r;
}
async function markSheet(r: Prescription, slot: number, onClose = vi.fn(), onNext = vi.fn()) {
  const d = (await db.days.get(day.id))!;
  const rxs = withCancelReasons(await db.prescriptions.toArray(), await db.edits.toArray());
  const ui = await mount(MarkSheet, { day: d, task: { kind: 'rx', rowId: r.id, slot }, rxs, events: await db.events.toArray(), weightKg: 10, now: new Date(), win: null, onClose, onNext });
  return { ...ui, html: () => renderToStaticMarkup(createElement('div', null, ui.tree())) };
}

const paths = [
  { name: 'обычная отметка', entryKind: undefined, timeLabel: 'Время, ЧЧ:ММ' },
  { name: 'Всё же была дана…', entryKind: undefined, timeLabel: 'Время введения, ЧЧ:ММ' },
  { name: 'манипуляция', entryKind: 'proc' as const, timeLabel: 'Время, ЧЧ:ММ' },
  { name: 'манипуляция, Всё же была дана…', entryKind: 'proc' as const, timeLabel: 'Время введения, ЧЧ:ММ' },
];

const flush = () => new Promise<void>(resolve => setTimeout(resolve, 30));

async function openMark(p: typeof paths[number]) {
  const r = base({ entryKind: p.entryKind, doseMgKg: '', doseMg: '2', slots: [6, 7, 9, 10] });
  await db.prescriptions.add(r);
  if (p.timeLabel === 'Время введения, ЧЧ:ММ') await cancel(r, day, 'ТТ', at('21:10'), 'discontinued');
  vi.setSystemTime(new Date(at('21:20')));
  const ui = await markSheet(r, 9);
  if (p.timeLabel === 'Время введения, ЧЧ:ММ') ui.click('Всё же была дана…');
  else if (ui.find('Изменить дозу или время')) ui.click('Изменить дозу или время');
  return { r, ui, fill: (v: string) => ui.fill(p.timeLabel, v) };
}

it.each(paths)('будущее время введения запрещено: $name', async p => {
  const { ui, fill } = await openMark(p);
  for (const t of ['23:00', '21:26']) {
    fill(t);
    await ui.button('Подтвердить').props.onClick();
    await flush();
    ui.render();
    expect(await db.events.count()).toBe(0);
    expect(ui.button('Подтвердить').props.disabled).toBe(true);
    expect(ui.html()).toContain('больше чем на 5 минут');
  }
});

it.each([paths[0], paths[2]])('ровно на 5 минут вперёд можно сохранить: $name', async p => {
  const { ui, fill } = await openMark(p);
  fill('21:25');
  expect(ui.button('Подтвердить').props.disabled).toBe(false);
  await ui.button('Подтвердить').props.onClick();
  await flush();
  expect((await db.events.toArray()).map(e => e.time)).toEqual([at('21:25')]);
});

it.each(paths)('время позже отмены требует отдельного подтверждения: $name', async p => {
  const r = base({ entryKind: p.entryKind, doseMgKg: '', doseMg: '2', slots: [9] });
  await db.prescriptions.add(r);
  if (p.timeLabel === 'Время введения, ЧЧ:ММ') await cancel(r, day, 'ТТ', at('21:10'), 'discontinued');
  else await db.prescriptions.update(r.id, { cancelledAt: at('21:10'), cancelledBy: 'ТТ' });
  vi.setSystemTime(new Date(at('21:20')));
  const ui = await markSheet(r, 9);
  if (p.timeLabel === 'Время введения, ЧЧ:ММ') ui.click('Всё же была дана…');
  else if (ui.find('Изменить дозу или время')) ui.click('Изменить дозу или время');
  ui.fill(p.timeLabel, '21:15');
  await ui.button('Подтвердить').props.onClick();
  await flush();
  ui.render();
  expect(await db.events.count()).toBe(0);
  expect(ui.html()).toContain('позже отмены');
  expect(ui.button('Подтвердить').props.disabled).toBe(true);

  const checkbox = () => ui.all().find(e => e.type === 'input' && e.props.type === 'checkbox');
  expect(checkbox()).toBeTruthy();
  checkbox()!.props.onChange({ target: { checked: true } }); ui.render();
  expect(ui.button('Подтвердить').props.disabled).toBe(false);
  ui.fill(p.timeLabel, '21:16');
  expect(ui.button('Подтвердить').props.disabled).toBe(true);
  ui.fill(p.timeLabel, '23:00');
  expect(ui.button('Подтвердить').props.disabled).toBe(true);
  await ui.button('Подтвердить').props.onClick();
  await flush();
  expect(await db.events.count()).toBe(0);

  ui.fill(p.timeLabel, '21:16');
  checkbox()!.props.onChange({ target: { checked: true } }); ui.render();
  const save = ui.button('Подтвердить').props.onClick;
  await Promise.all([save(), save()]);
  await flush();
  expect((await db.events.toArray()).map(e => e.time)).toEqual([at('21:16')]);
});

it.each(['entered_in_error', 'legacy'] as const)('быстрая отметка отменённого назначения требует подтверждения: %s', async reason => {
  const r = base({ doseMgKg: '', doseMg: '2', slots: [9] });
  await db.prescriptions.add(r);
  if (reason === 'entered_in_error') await cancel(r, day, 'ТТ', at('21:10'), 'entered_in_error');
  else await db.prescriptions.update(r.id, { cancelledAt: at('21:10'), cancelledBy: 'ТТ' });
  vi.setSystemTime(new Date(at('21:20')));
  const ui = await markSheet(r, 9);
  const quick = ui.all().find(e => e.type === 'button' && String(e.props.className).includes('mark-quick'))!;
  await quick.props.onClick(); ui.render();
  await flush();
  expect(await db.events.count()).toBe(0);
  expect(ui.html()).toContain('позже отмены');
  const c = ui.all().find(e => e.type === 'input' && e.props.type === 'checkbox')!;
  c.props.onChange({ target: { checked: true } }); ui.render();
  await ui.all().find(e => e.type === 'button' && String(e.props.className).includes('mark-quick'))!.props.onClick();
  await flush();
  expect(await db.events.count()).toBe(1);
});

it('ровно в момент отмены дополнительное подтверждение не нужно', async () => {
  const { ui, fill } = await openMark(paths[1]);
  fill('21:10');
  expect(ui.html()).not.toContain('позже отмены');
  await ui.button('Подтвердить').props.onClick();
  await flush();
  expect(await db.events.count()).toBe(1);
});

it('база не сохраняет будущее введение и введение после отмены без подтверждения', async () => {
  const r = base({ slots: [9] });
  await db.prescriptions.add(r);
  vi.setSystemTime(new Date(at('21:20')));
  const ev = { patientDayId: day.id, kind: 'rx' as const, rowId: r.id, slot: 9, value: '1 мл', status: 'done' as const, authorInitials: 'ТТ' };
  await expect(addEvent({ ...ev, time: at('21:26') })).rejects.toThrow('5 минут');
  await db.prescriptions.update(r.id, { cancelledAt: at('21:10'), cancelledBy: 'ТТ' });
  await expect(addEvent({ ...ev, time: at('21:15') })).rejects.toThrow('отмен');
  expect(await db.events.count()).toBe(0);
});

it('пропуск дозы не зависит от скрытого будущего времени', async () => {
  const { ui, fill } = await openMark(paths[0]);
  fill('23:00');
  ui.click('– Пропущено');
  ui.fill('Причина (обязательно)', 'Тестовый пропуск');
  expect(ui.button('Подтвердить').props.disabled).toBe(false);
  await ui.button('Подтвердить').props.onClick();
  await flush();
  expect((await db.events.toArray()).map(e => e.status)).toEqual(['skipped']);
});

it.each((['discharged', 'died'] as const).flatMap(outcome => kinds.map(kind => ({ outcome, kind }))))(
  'после исхода ($outcome, $kind) доза текущего часа не зовёт к введению', async ({ outcome, kind }) => {
    const r = base({ entryKind: kind, slots: [6, 7, 8, 9, 10] });
    await db.prescriptions.add(r);
    await db.events.bulkAdd([
      { id: 'done', patientDayId: day.id, kind: 'rx', rowId: r.id, slot: 6, time: at('18:05'), value: '1', status: 'done', authorInitials: 'ТТ', createdAt: at('18:05'), deviceId: 't' },
      { id: 'skip', patientDayId: day.id, kind: 'rx', rowId: r.id, slot: 7, time: at('19:05'), value: null, status: 'skipped', reason: 'Тест', authorInitials: 'ТТ', createdAt: at('19:05'), deviceId: 't' },
    ]);
    vi.setSystemTime(new Date(at('21:05')));
    expect(grid(await screen(), r).cell(21)).toContain('dot due');
    vi.setSystemTime(new Date(at('21:20')));
    await recordOutcome(day.patientId, day.id, { kind: outcome, time: at('21:10'), authorInitials: 'ТТ', doctor: 'ТТ', ownerConsent: true });
    const ui = await screen();
    const g = grid(ui, r), p = printed(ui, r);
    expect(g.cell(21)).not.toContain('dot due');
    expect(g.cell(21)).toContain('dose-discontinued');
    expect(p.cells[9]).toMatchObject({ kind: 'discontinued', text: 'отм.', bang: false });
    expect(g.cell(20)).toContain('dot overdue');
    expect(p.cells[8].kind).toBe('overdue');
    expect(p.cells[6].kind).toBe('done');
    expect(p.cells[7].kind).toBe('skipped');
    expect(p.cells[10].kind).toBe('empty');
    const d = (await db.days.get(day.id))!;
    const rxs = await db.prescriptions.toArray();
    const events = await db.events.toArray();
    expect(overdueSplit(d, rxs, events, new Date(), null).rx).toBe(1);
    const m = await markSheet(r, 9);
    expect(m.html()).not.toMatch(/>пора</);
  });

it.each((['discharged', 'died'] as const).flatMap(outcome => [null, 30].map(windowMin => ({ outcome, windowMin }))))(
  'закрытая карта ($outcome, окно $windowMin): состояние доз на момент closedAt', async ({ outcome, windowMin }) => {
    const r = base({ slots: [8, 9], windowMin });
    const p = base({ id: 'proc1', entryKind: 'proc', drug: 'Тестовая манипуляция', slots: [9], windowMin });
    await db.prescriptions.bulkAdd([r, p]);
    // Закрытие в 21:10: доза 20:00 уже просрочена, дозы 21:00 ещё в окне.
    vi.setSystemTime(new Date(at('21:20')));
    await recordOutcome(day.patientId, day.id, { kind: outcome, time: at('21:10'), authorInitials: 'ТТ', doctor: 'ТТ', ownerConsent: true });
    const d = (await db.days.get(day.id))!;
    const rxs = await db.prescriptions.toArray();
    const before = overdueSplit(d, rxs, [], new Date(), null);
    expect(before.rx).toBe(1);
    const beforeCount = overdueCount(d, rxs, [], new Date(), null);
    for (const t of ['21:20', '22:05', '23:59']) {
      vi.setSystemTime(new Date(at(t)));
      const ui = await screen();
      for (const x of [r, p]) {
        expect(grid(ui, x).cell(21)).toContain('dose-discontinued');
        expect(printed(ui, x).cells[9]).toMatchObject({ kind: 'discontinued', text: 'отм.', bang: false });
      }
      expect(grid(ui, r).cell(20)).toContain('dot overdue');
      expect(printed(ui, r).cells[8].kind).toBe('overdue');
      expect(overdueSplit(d, rxs, [], new Date(), null)).toEqual(before);
      expect(overdueCount(d, rxs, [], new Date(), null)).toBe(beforeCount);
    }
  });

it.each([
  { current: '2026-12-31T00:02', date: '2026-12-30', slot: 11, entered: '23:58', saved: '2026-12-30T23:58' },
  { current: '2026-12-30T23:59', date: '2026-12-30', slot: 11, entered: '00:03', saved: '2026-12-31T00:03' },
  { current: '2026-12-30T21:20', date: '2026-12-30', slot: 9, entered: '21:20', saved: '2026-12-30T21:20' },
])('время клиники Europe/Simferopol: сейчас $current, введено $entered', async c => {
  const clinic = (s: string) => new Date(s + ':00+03:00');
  vi.setSystemTime(clinic(c.current));
  const r = base({ slots: [c.slot] });
  await db.prescriptions.add(r);
  const ui = await markSheet(r, c.slot);
  if (ui.find('Изменить дозу или время')) ui.click('Изменить дозу или время');
  ui.fill('Время, ЧЧ:ММ', c.entered);
  expect(ui.html()).not.toContain('больше чем на 5 минут');
  await ui.button('Подтвердить').props.onClick();
  await flush();
  expect((await db.events.toArray()).map(e => e.time)).toEqual([clinic(c.saved).toISOString()]);
});

import { toRemote as futureToRemote } from '../sync/core';
import { givenMarks as futureGivenMarks, halfRange as futureHalfRange } from '../core/halfDayBilling';
import { buildEnoteBillingSummary as futureBillingSummary } from '../core/enoteExport';

it.each([undefined, 'proc'] as const)('синхронизированное будущее введение видно с датой и не списывается без подтверждения (%s)', async kind => {
  vi.setSystemTime(new Date(at('21:20')));
  const r = base({ entryKind: kind, slots: [9, 10], cancelledAt: at('21:19'), cancelledBy: 'ТТ' });
  await db.prescriptions.add(r);
  const make = (id: string, slot: number, time: string): MarkEvent => ({
    id, patientDayId: day.id, kind: 'rx', rowId: r.id, slot, time, value: '1 мл', status: 'done',
    authorInitials: 'ДД', createdAt: at('21:19'), updatedAt: at('21:19'), deviceId: 'other',
  });
  // Для проверки границы списания второе введение относится к той же ночной смене.
  const incoming = [make('future', 9, at('21:00', '2026-12-31')), make('near', 10, at('21:25'))];
  const remote = [make('future', 9, at('21:00', '2026-12-31')), incoming[1]].map(e => futureToRemote('events', e as unknown as import('../sync/core').Row));
  await syncOnce({ push: async () => [], pull: async () => remote } as SyncClient, null);
  const before = await db.events.toArray();
  expect(before.map(e => e.id).sort()).toEqual(['future', 'near']);

  const ui = await screen();
  const g = grid(ui, r);
  expect(g.cell(21)).toContain('время в будущем');
  expect(g.cell(21)).toContain('31.12');
  expect(g.cell(22)).not.toContain('время в будущем');
  const sheet = await markSheet(r, 9);
  expect(sheet.html()).toContain('время в будущем');
  expect(sheet.html()).toContain('31.12');

  const { from } = futureHalfRange('2026-12-30', 1);
  const to = new Date(at('23:00', '2026-12-31'));
  const billed = async () => futureGivenMarks([r], await db.events.toArray(), from, to).map(x => x.ev.id);
  if (!kind) expect(await billed()).toEqual(['near']);
  await sheet.button('Подтвердить для списания').props.onClick();
  await flush();
  const after = await db.events.toArray();
  expect(after.filter(e => e.kind === 'rx')).toEqual(before.filter(e => e.kind === 'rx'));
  if (!kind) expect(await billed()).toEqual(['near', 'future']);
});

it('списание учитывает только подтверждённые будущие введения', async () => {
  vi.setSystemTime(new Date(at('21:20')));
  const r = base({ cancelledAt: at('21:19') });
  const e: MarkEvent = { id: 'f', patientDayId: day.id, kind: 'rx', rowId: r.id, slot: 9, time: at('21:26'), value: '1 мл', status: 'done', authorInitials: 'ДД', createdAt: at('21:19'), deviceId: 'other' };
  const { from, to } = futureHalfRange('2026-12-30', 1);
  expect(futureGivenMarks([r], [e], from, to)).toEqual([]);
  expect(futureBillingSummary([r], { infusions: [] }, [e])).toBe('');
  expect(futureGivenMarks([r], [{ ...e, time: at('21:25') }], from, to)).toHaveLength(1);
  vi.setSystemTime(new Date(at('21:21')));
  expect(futureGivenMarks([r], [e], from, to)).toHaveLength(1);
  expect((await db.events.toArray())).toEqual([]);
});
