import 'fake-indexeddb/auto';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createElement, isValidElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { IcuDb, createNextDay, createPatientDay, db, installStampHooks, recordOutcome, setCurrentInitials, type MarkEvent, type PatientDay, type Prescription } from '../db/db';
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

const cases = ([undefined, 'proc'] as const).flatMap(kind => (['entered_in_error', 'discontinued'] as const).map(reason => ({ kind, reason })));
it.each(cases)('ручная отмена $reason ($kind): сетка, печать и счётчик', async ({ kind, reason }) => {
  const r = base({ entryKind: kind });
  await db.prescriptions.add(r);
  const done: MarkEvent = { id: 'm1', patientDayId: day.id, kind: 'rx', rowId: r.id, slot: 6, time: at('18:05'), value: '1', status: 'done', authorInitials: 'ТТ', createdAt: at('18:05'), deviceId: 't' };
  await db.events.add(done);
  const close = vi.fn();
  const form = await mount(kind === 'proc' ? ProcSheet : RxSheet, { day, rx: r, onClose: close });
  form.click(kind === 'proc' ? 'Отменить' : 'Отменить назначение');
  expect(form.find('Точно отменить')).toBeUndefined();
  expect(form.find('Да, отменить')).toBeUndefined();
  for (const l of Object.values(label)) {
    const b = form.button(l);
    expect(b.props.className).toBe('btn sec');
    expect(b.props.style?.minWidth).toBeGreaterThanOrEqual(44);
    expect(b.props.style?.minHeight).toBeGreaterThanOrEqual(44);
    const group = form.all().find(e => e.type === 'div' && Array.isArray(e.props.children) && e.props.children.some((c: ReactNode) => isValidElement(c) && c.type === 'button' && (c.props as El['props']).onClick === b.props.onClick));
    expect(group).toBeTruthy();
    const children = (group!.props.children as ReactNode[]);
    expect(children).toHaveLength(2);
    expect(text(children[0])).toBe(l);
    expect(text(children[1])).toBe(l === label.entered_in_error ? 'как будто не назначали' : 'пропущенные дозы останутся видны');
    expect((children[1] as unknown as El).props.className).toBe('muted small');
  }
  await form.button(label[reason]).props.onClick();
  expect(close).toHaveBeenCalledTimes(1);
  expect((await db.prescriptions.get(r.id))!.cancelledAt).toBe(at('20:00'));
  const logs = (await db.edits.where('entityId').equals(r.id).toArray()).filter(e => e.field === 'cancelReason');
  expect(logs.map(e => [e.newValue, e.authorInitials])).toEqual([[reason, 'ТТ']]);

  vi.setSystemTime(now);
  const ui = await screen();
  const g = grid(ui, r), p = printed(ui, r);
  expect(g.cell(18)).toContain(kind === 'proc' ? '1 мл' : 'dot done');
  expect(p.cells[6].kind).toBe('done');
  if (reason === 'discontinued') {
    expect(g.cell(19)).toContain('class="dose-discontinued"');
    expect(g.cell(19)).not.toContain('overdue');
    expect(g.cell(19)).not.toContain('⏱');
    expect(g.html).toContain('отменено в 20:00');
    expect(p.cells[7]).toMatchObject({ text: 'отм.', bang: false });
    expect(JSON.stringify(p)).toContain('отменено в 20:00');
  } else {
    expect(g.html).not.toContain('dot overdue');
    expect(g.html).not.toContain('отменено в');
    expect(p.cells[7].kind).toBe('empty');
    expect(JSON.stringify(p)).not.toContain('отменено в');
  }
  for (const [slot, h] of [[8, 20], [9, 21]]) {
    expect(g.cell(h)).not.toContain('dot ');
    expect(p.cells[slot].kind).toBe('empty');
  }
  await checkExcluded();
});

it.each([
  ['cancelCourseFrom', 'entered_in_error'], ['cancelCourseFrom', 'discontinued'],
  ['applyCourseEdit', 'entered_in_error'], ['applyCourseEdit', 'discontinued'],
] as const)('курс: %s переносит причину %s в будущие копии', async (method, reason) => {
  const r = base({ courseLen: 4, courseOriginId: 'rx1', courseStartDate: day.date, courseDate: day.date });
  await db.prescriptions.add(r);
  const d1 = await createNextDay(day, '2026-12-31');
  const d2 = await createNextDay(d1, '2027-01-01');
  const c1 = (await db.prescriptions.get(courseCopyId(r.id, d1.date)))!;
  const c2 = (await db.prescriptions.get(courseCopyId(r.id, d2.date)))!;
  const time = at('20:00', '2026-12-31');
  if (method === 'cancelCourseFrom') await cancel(c1, d1, 'ТТ', time, reason);
  else await applyCourseEdit(c1, d1, { cancelledAt: time, cancelledBy: 'ТТ', cancelReason: reason } as RxClinicalPatch, 'ТТ');
  for (const id of [c1.id, c2.id]) {
    expect((await db.prescriptions.get(id))!.cancelledAt).toBe(time);
    const logs = (await db.edits.where('entityId').equals(id).toArray()).filter(e => e.field === 'cancelReason');
    expect(logs.map(e => e.newValue)).toEqual([reason]);
  }
  expect((await db.prescriptions.get(r.id))!.cancelledAt).toBeNull();
  expect((await db.edits.where('entityId').equals(r.id).toArray()).filter(e => e.field === 'cancelReason')).toEqual([]);
  vi.setSystemTime(new Date(at('22:30', '2026-12-31')));
  const stored = (await db.prescriptions.get(c1.id))!;
  const g = grid(await screen(d1.id), stored);
  if (stored.slots.some(s => s < 8)) {
    expect(g.html.includes('отменено в 20:00')).toBe(reason === 'discontinued');
  }
});

it('старые отмены без причины остаются без просрочки в сетке и печати', async () => {
  const rows = [base({ cancelledAt: at('20:00'), cancelledBy: 'ТТ' }), base({ id: 'p1', entryKind: 'proc', cancelledAt: at('20:00'), cancelledBy: 'ТТ' })];
  await db.prescriptions.bulkAdd(rows);
  vi.setSystemTime(now);
  const ui = await screen();
  for (const r of rows) {
    expect(rxSlots(r, day.date)).toEqual([]);
    expect(grid(ui, r).html).not.toContain('dot overdue');
    expect(printed(ui, r).cells.every(c => c.kind === 'empty')).toBe(true);
  }
});

it.each(['discharged', 'died'] as const)('отмена исходом (%s) сохраняет прежнее поведение', async kind => {
  const active = base({ id: 'active', drug: 'Активный тестовый' });
  const stopped = base({ id: 'rx1' });
  const legacy = base({ id: 'legacy', drug: 'Старый тестовый', cancelledAt: at('19:30'), cancelledBy: 'ТТ' });
  await db.prescriptions.bulkAdd([active, stopped, legacy]);
  await cancel(stopped, day, 'ТТ', at('20:00'), 'discontinued');
  vi.setSystemTime(now);
  await recordOutcome(day.patientId, day.id, { kind, time: at('21:00'), authorInitials: 'ТТ', doctor: 'ТТ', ownerConsent: true });
  const d = (await db.days.get(day.id))!;
  const a = (await db.prescriptions.get('active'))!;
  expect(a.cancelledAt).toBe(d.closedAt);
  expect(rxSlots(a, d.date, d.closedAt)).toEqual([6, 7, 8]);
  expect(stateOf({ kind: 'rx', rowId: a.id, slot: 8 }, d, [a], [], now, null)).toBe('overdue');
  expect(allTasks(d, [a]).filter(t => t.kind === 'rx').map(t => t.slot)).toEqual([6, 7, 8]);
  expect(overdueSplit(d, [a], [], now, null).rx).toBe(3);
  const ui = await screen();
  expect(grid(ui, a).html.match(/dot overdue/g)).toHaveLength(3);
  expect(grid(ui, a).html).not.toContain('отменено в');
  expect(printed(ui, a).cells.map((c, i) => c.kind === 'overdue' ? i : -1).filter(i => i >= 0)).toEqual([6, 7, 8]);
  expect(grid(ui, legacy).html).not.toContain('dot overdue');
  expect(grid(ui, stopped).html).toContain('отменено в 20:00');
  const stoppedHtml = grid(ui, stopped).html;
  expect(stoppedHtml.match(/class="dose-discontinued"/g)).toHaveLength(2);
  expect(stoppedHtml).not.toContain('overdue');
  expect(stoppedHtml).not.toContain('⏱');
  expect(grid(ui, a).html.match(/⏱/g)).toHaveLength(3);
  expect(grid(ui, a).html).not.toContain('dose-discontinued');
  expect(printed(ui, a).sub).not.toContain('отменено в');
});

function fakeServer() {
  const rows = new Map<string, RemoteRow>();
  const client: SyncClient = {
    async push(batch) {
      const rejected: string[] = [];
      for (const r of batch) {
        const k = r.tbl + ':' + r.id, cur = rows.get(k);
        if (cur && compareVersions({ ms: Date.parse(cur.updated_at), dev: cur.device_id }, { ms: Date.parse(r.updated_at), dev: r.device_id }) >= 0) {
          if (compareVersions({ ms: Date.parse(cur.updated_at), dev: cur.device_id }, { ms: Date.parse(r.updated_at), dev: r.device_id }) > 0) rejected.push(k);
          continue;
        }
        rows.set(k, structuredClone({ ...r, server_updated_at: new Date().toISOString() }));
      }
      return rejected;
    },
    async pull() { return []; },
  };
  return { rows, client };
}

it.each([
  ['получил отмену', 'edit'],
  ['не получил отмену и отменил сам', 'cancel'],
  ['не получил отмену и перезаписал запись целиком', 'replace'],
] as const)('старый клиент (%s) правит назначение: причина сохраняется после синхронизации', async (_name, mode) => {
  const r = base();
  await db.prescriptions.add(r);
  const B = new IcuDb('icu-cancel-old'); installStampHooks(B);
  try {
    await B.open();
    await Promise.all(B.tables.map(t => t.clear()));
    const { rows, client } = fakeServer();
    const sync = async (d: IcuDb) => {
      const snapshot = [...rows.values()];
      let sent = false;
      await syncOnce({ push: client.push, pull: async () => { if (sent) return []; sent = true; return snapshot; } }, null, d);
    };
    await sync(db); await sync(B);
    await cancel(r, day, 'ТТ', at('20:00'), 'discontinued');
    await sync(db);
    if (mode === 'edit') await sync(B);
    vi.setSystemTime(new Date(at('20:10')));
    // Действия старого клиента: частичный Dexie update, собственная отмена или повтор сохранённой целой записи.
    if (mode === 'edit') await B.prescriptions.update(r.id, { route: 'в/в' });
    if (mode === 'cancel') await B.prescriptions.update(r.id, { cancelledAt: at('20:10'), cancelledBy: 'СС' });
    if (mode === 'replace') {
      const old = { ...(await B.prescriptions.get(r.id))!, route: 'в/в', cancelledAt: at('20:00'), cancelledBy: 'ТТ', updatedAt: at('20:10') };
      await B.prescriptions.put(old);
    }
    await sync(B); await sync(db);
    const stored = (await db.prescriptions.get(r.id))!;
    expect(stored.cancelledAt).toBeTruthy();
    const serverLogs = [...rows.values()].filter(x => x.tbl === 'edits' && x.data.entityId === r.id && x.data.field === 'cancelReason');
    expect(serverLogs.map(x => x.data.newValue)).toEqual(['discontinued']);
    vi.setSystemTime(now);
    const ui = await screen();
    expect(grid(ui, stored).cell(19)).toContain('class="dose-discontinued"');
    expect(grid(ui, stored).cell(19)).not.toContain('⏱');
    expect(printed(ui, stored).cells[7]).toMatchObject({ text: 'отм.', bang: false });
    expect(db.verno).toBe(6);
  } finally {
    B.close(); await B.delete();
  }
});

it('неотменённое назначение сохраняет вид просрочки', async () => {
  const active = base({ id: 'active', drug: 'Активный тестовый' });
  const stopped = base();
  await db.prescriptions.bulkAdd([active, stopped]);
  await cancel(stopped, day, 'ТТ', at('20:00'), 'discontinued');
  vi.setSystemTime(now);
  const ui = await screen();
  expect(grid(ui, stopped).cell(19)).toContain('class="dose-discontinued"');
  expect(grid(ui, stopped).cell(19)).not.toContain('⏱');
  expect(grid(ui, active).cell(19)).toContain('dot overdue');
  expect(grid(ui, active).cell(19)).toContain('⏱');
  expect(grid(ui, active).html).not.toContain('dose-discontinued');
});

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

it.each(kinds)('1: отмена врачом в 21:10 — «пора» и «просрочено» становятся «отм.» (%s)', async kind => {
  const r = await discontinuedFixture(kind);
  const active = base({ id: 'active', drug: 'Активный тестовый', slots: [7, 9], entryKind: kind });
  await db.prescriptions.add(active);
  let ui = await screen();
  let g = grid(ui, r);
  for (const h of [19, 21]) {
    expect(g.cell(h)).toContain('class="dose-discontinued"');
    expect(g.cell(h)).toContain('>отм.</span>');
    expect(g.cell(h)).toContain('title="отменено в 21:10"');
    expect(g.cell(h)).not.toContain('dot ');
  }
  expect(g.cell(18)).toContain(kind === 'proc' ? '1 мл' : 'dot done');
  expect(g.cell(18)).not.toContain('dose-discontinued');
  expect(g.cell(22)).not.toContain('dot ');
  expect(grid(ui, active).cell(21)).toContain('dot due');
  expect(grid(ui, active).cell(19)).toContain('dot overdue');

  vi.setSystemTime(now);
  ui = await screen();
  g = grid(ui, r);
  expect(g.cell(21)).toContain('class="dose-discontinued"');
  expect(g.cell(18)).toContain(kind === 'proc' ? '1 мл' : 'dot done');

  await recordOutcome(day.patientId, day.id, { kind: 'discharged', time: at('21:30'), authorInitials: 'ТТ', doctor: 'ТТ', ownerConsent: true });
  ui = await screen();
  expect(grid(ui, active).cell(21)).toContain('dose-discontinued');
  expect(grid(ui, active).cell(21)).not.toContain('dot overdue');
  expect(grid(ui, active).cell(19)).toContain('dot overdue');
});

it.each(kinds.flatMap(kind => [7, 9].map(slot => ({ kind, slot }))))('2: окно отменённой дозы ($kind, слот $slot) отмечает только после ввода времени', async ({ kind, slot }) => {
  const r = await discontinuedFixture(kind);
  const close = vi.fn();
  const ui = await markSheet(r, slot, close);
  expect(ui.html()).toContain('Отменено врачом в 21:10 · доза не дана');
  expect(ui.html()).not.toMatch(/просрочено/i);
  expect(ui.html()).not.toContain('dot overdue');
  expect(ui.html()).not.toContain('sum-late');
  expect(ui.all().filter(e => e.type === 'button').map(e => text(e.props.children))).toEqual(['Всё же была дана…']);
  expect(await db.events.count()).toBe(1);

  ui.click('Всё же была дана…');
  const time = ui.all().find(e => e.props.label === 'Время введения, ЧЧ:ММ')!;
  expect(time).toBeTruthy();
  expect(time.props.value).toBe('');
  expect(ui.button('Подтвердить').props.disabled).toBe(true);
  for (const bad of ['', '25:99']) {
    ui.fill('Время введения, ЧЧ:ММ', bad);
    expect(ui.button('Подтвердить').props.disabled).toBe(true);
    await ui.button('Подтвердить').props.onClick();
    expect(await db.events.count()).toBe(1);
  }
  const entered = slot === 7 ? '19:05' : '21:05';
  ui.fill('Время введения, ЧЧ:ММ', entered);
  expect(await db.events.count()).toBe(1);
  expect(ui.button('Подтвердить').props.disabled).toBe(false);
  ui.click('Подтвердить');
  await vi.waitFor(async () => {
    expect((await db.events.toArray()).some(e => e.slot === slot), ui.html()).toBe(true);
    expect(close).toHaveBeenCalledTimes(1);
  });
  const saved = (await db.events.toArray()).filter(e => e.slot === slot);
  expect(saved).toHaveLength(1);
  expect(saved[0]).toMatchObject({ kind: 'rx', rowId: r.id, status: 'done', time: at(entered), authorInitials: 'ТТ' });
  expect(close).toHaveBeenCalledTimes(1);
  expect(grid(await screen(), r).cell(slot + 12)).toContain(kind === 'proc' ? 'dot done' : 'dot done');
});

it.each(['active', 'discharged', 'died'] as const)('2: окно не меняется для %s', async kind => {
  const r = base();
  await db.prescriptions.add(r);
  vi.setSystemTime(now);
  if (kind !== 'active') await recordOutcome(day.patientId, day.id, { kind, time: at('21:10'), authorInitials: 'ТТ', doctor: 'ТТ', ownerConsent: true });
  const ui = await markSheet(r, 7);
  expect(ui.html()).toContain('просрочено');
  expect(ui.html()).toContain('dot overdue');
  expect(ui.html()).not.toContain('Отменено врачом');
  expect(ui.find('Всё же была дана…')).toBeUndefined();
});

it.each(kinds)('3: печать показывает отменённые врачом дозы без «!» (%s)', async kind => {
  const r = await discontinuedFixture(kind);
  const active = base({ id: 'active', drug: 'Активный тестовый', slots: [7, 9], entryKind: kind });
  await db.prescriptions.add(active);
  for (const t of ['21:10', '22:30']) {
    vi.setSystemTime(new Date(at(t)));
    const ui = await screen();
    const p = printed(ui, r);
    for (const slot of [7, 9]) expect(p.cells[slot]).toMatchObject({ text: 'отм.', bang: false });
    for (const slot of [7, 9]) expect(p.cells[slot].kind).not.toBe('overdue');
    expect(p.cells[6]).toMatchObject({ kind: 'done', text: kind === 'proc' ? '1' : 'ТТ' });
    expect(p.cells[10].kind).toBe('empty');
    expect(printed(ui, active).cells[7]).toMatchObject({ kind: 'overdue', bang: true });
    const view = ui.all().find(e => typeof e.type === 'function' && e.type.name === 'DayPrintView')!;
    const html = renderToStaticMarkup(createElement(DayPrintView, view.props as { pages: PrintPage[] }));
    expect(html).toContain('<s>отм.</s>');
  }
  await recordOutcome(day.patientId, day.id, { kind: 'discharged', time: at('21:30'), authorInitials: 'ТТ', doctor: 'ТТ', ownerConsent: true });
  const ui = await screen();
  expect(printed(ui, active).cells[7]).toMatchObject({ kind: 'overdue', bang: true });
  expect(printed(ui, active).cells[9]).toMatchObject({ kind: 'discontinued', text: 'отм.', bang: false });
  expect(printed(ui, r).cells[9]).toMatchObject({ text: 'отм.', bang: false });
});

it('назначение отменено врачом в 21:10: клетка 21:00 показывает «отм.», а не кружок «пора»', async () => {
  const r = base({ slots: [9] });
  await db.prescriptions.add(r);
  vi.setSystemTime(new Date(at('21:10')));
  expect(grid(await screen(), r).cell(21)).toContain('dot due');
  await cancel(r, day, 'ТТ', at('21:10'), 'discontinued');
  const cell = grid(await screen(), r).cell(21);
  expect(cell).toContain('<span class="dose-discontinued">отм.</span>');
  expect(cell).not.toContain('dot due');
});
