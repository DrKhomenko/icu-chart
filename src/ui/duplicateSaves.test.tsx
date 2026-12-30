import 'fake-indexeddb/auto';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createElement, isValidElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createPatientDay, db, setCurrentInitials, type MarkEvent, type PatientDay, type Prescription } from '../db/db';
import { DayScreen } from './DayScreen';
import { LabSheet, ProcSheet, RxSheet, WeightSheet } from './sheets';
import { OrderPlaceSheet } from './OrderSheets';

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
  if (typeof el.type === 'function' && el.type.name === 'Grid' && ctl.active) return [el, ...elements(el.type(el.props))];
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
const tick = () => new Promise(r => setTimeout(r, 30));

async function rxForm(dose = '1', routeIndex = 0) {
  const close = vi.fn();
  const ui = await mount(RxSheet, { day, onClose: close });
  const input = ui.all().find(e => e.type === 'input' && String(e.props.placeholder ?? '').startsWith('например, Маропитант'))!;
  input.props.onChange({ target: { value: 'Тестовый препарат' } }); ui.render();
  ui.fill('Доза, мг/кг', dose);
  ui.fill('Кто назначил', 'ТТ');
  const routeBox = ui.all().find(e => Array.isArray(e.props.children) && elements(e.props.children[0]).concat([]).some(x => text(x.props.children).startsWith('Путь введения')));
  const field = ui.all().find(e => e.props.label === 'Путь');
  if (field) ui.fill('Путь', routeIndex === 0 ? 'п/к' : 'в/в');
  else {
    const seg = elements(routeBox!.props.children).find(e => e.type === 'div' && e.props.className === 'seg')!;
    const routes = elements(seg.props.children).filter(e => e.type === 'button');
    const target = routes[routeIndex];
    const label = text(target.props.children);
    if (!String(target.props.className).includes('on')) { target.props.onClick(); ui.render(); }
    expect(label).toBeTruthy();
  }
  ui.click('PRN');
  return { ui, close };
}

// Задерживает запись в таблицу, чтобы проверить состояние во время сохранения.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function hold(table: { add: (...a: any[]) => unknown }) {
  let release!: () => void;
  const gate = new Promise<void>(r => { release = r; });
  const original = table.add.bind(table);
  const spy = vi.spyOn(table, 'add').mockImplementation((async (...a: unknown[]) => { await gate; return original(...a); }) as never);
  return { release, spy };
}

it.each([false, true])('двойной клик в одном кадре создаёт одно назначение (курс: %s), кнопка заблокирована до конца записи', async course => {
  const { ui, close } = await rxForm();
  if (course) ui.click('3');
  const h = hold(db.prescriptions as never);
  const b = ui.button('Сохранить');
  expect(b.props.disabled).toBeFalsy();
  const first = b.props.onClick();
  const second = b.props.onClick();
  ui.render();
  const disabledNow = ui.button('Сохранить').props.disabled;
  await tick();
  ui.render();
  const disabledLater = ui.button('Сохранить').props.disabled;
  h.release();
  await Promise.all([first, second]);
  expect(h.spy).toHaveBeenCalledTimes(1);
  expect(await db.prescriptions.count()).toBe(1);
  expect(disabledNow).toBe(true);
  expect(disabledLater).toBe(true);
  expect(close).toHaveBeenCalledTimes(1);
});

it('после ошибки записи назначение можно сохранить повторно', async () => {
  const { ui, close } = await rxForm();
  vi.spyOn(db.prescriptions, 'add').mockRejectedValueOnce(new Error('нет места'));
  await expect(ui.button('Сохранить').props.onClick()).rejects.toThrow('нет места');
  ui.render();
  expect(ui.button('Сохранить').props.disabled).toBeFalsy();
  await ui.button('Сохранить').props.onClick();
  expect(await db.prescriptions.count()).toBe(1);
  expect(close).toHaveBeenCalledTimes(1);
});

it('повтор такого же назначения в течение 60 секунд требует подтверждения', async () => {
  const a = await rxForm();
  await a.ui.button('Сохранить').props.onClick();
  const saved = (await db.prescriptions.toArray())[0];
  expect(saved.route).not.toBe('');

  const b = await rxForm();
  const p = b.ui.button('Сохранить').props.onClick();
  await tick(); b.ui.render();
  expect(await db.prescriptions.count()).toBe(1);
  expect(text(b.ui.tree())).toContain('Добавить ещё одно?');
  expect(text(b.ui.tree())).toMatch(/Уже назначено: .+ — в \d\d:\d\d/);
  b.ui.click('Не добавлять');
  await p;
  expect(await db.prescriptions.count()).toBe(1);
  expect(b.close).not.toHaveBeenCalled();

  const p2 = b.ui.button('Сохранить').props.onClick();
  await tick(); b.ui.render();
  const add = b.ui.button('Добавить ещё одно');
  const p3 = add.props.onClick();
  const p4 = add.props.onClick();
  await Promise.all([p2, p3, p4]);
  expect(await db.prescriptions.count()).toBe(2);
});

it('без подтверждения сохраняются другая доза, другой путь, назначение старше 60 секунд и вместо отменённого', async () => {
  const a = await rxForm();
  await a.ui.button('Сохранить').props.onClick();
  const base = (await db.prescriptions.toArray())[0];

  const otherDose = await rxForm('2');
  await otherDose.ui.button('Сохранить').props.onClick();
  expect(await db.prescriptions.count()).toBe(2);

  const otherRoute = await rxForm('1', 1);
  await otherRoute.ui.button('Сохранить').props.onClick();
  expect(await db.prescriptions.count()).toBe(3);
  const routes = new Set((await db.prescriptions.toArray()).map(r => r.route));
  expect(routes.size).toBe(2);

  await db.prescriptions.clear();
  await db.prescriptions.add({ ...base, createdAt: new Date(Date.now() - 61000).toISOString() });
  const old = await rxForm();
  await old.ui.button('Сохранить').props.onClick();
  expect(await db.prescriptions.count()).toBe(2);

  const again = await rxForm();
  // Последнее назначение старше 60 секунд, но предыдущий вызов old создал новое.
  const prompt = again.ui.button('Сохранить').props.onClick();
  await tick(); again.ui.render();
  expect(text(again.ui.tree())).toContain('Добавить ещё одно?');
  again.ui.click('Не добавлять');
  await prompt;

  await db.prescriptions.clear();
  await db.prescriptions.add({ ...base, cancelledAt: new Date().toISOString() });
  const cancelled = await rxForm();
  await cancelled.ui.button('Сохранить').props.onClick();
  expect(await db.prescriptions.filter(r => !r.cancelledAt).count()).toBe(1);

  // Редактирование существующего назначения не спрашивает о дубле.
  const close = vi.fn();
  const edit = await mount(RxSheet, { day, rx: (await db.prescriptions.filter(r => !r.cancelledAt).toArray())[0], onClose: close });
  await edit.button('Сохранить').props.onClick();
  expect(close).toHaveBeenCalledTimes(1);
});

it('манипуляция: двойной клик создаёт одну запись', async () => {
  const close = vi.fn();
  const ui = await mount(ProcSheet, { day, onClose: close });
  ui.fill('Название манипуляции', 'Тестовая манипуляция');
  ui.click('PRN');
  const h = hold(db.prescriptions as never);
  const b = ui.button('Добавить');
  const p1 = b.props.onClick(), p2 = b.props.onClick();
  ui.render();
  const disabled = ui.button('Добавить').props.disabled;
  h.release(); await Promise.all([p1, p2]);
  expect(await db.prescriptions.count()).toBe(1);
  expect(disabled).toBe(true);
});

it.each([
  ['разовое назначение', OrderPlaceSheet],
  ['вес', WeightSheet],
  ['анализ', LabSheet],
] as const)('%s: двойной клик создаёт одну запись', async (_name, component) => {
  const ui = await mount(component as never, { day, slot: 7, type: 'labs', events: [], onClose: () => {} });
  if (_name === 'вес') ui.fill('Вес, кг', '9');
  if (_name === 'анализ') ui.fill('Быстрая текстовая заметка (если без бланка)', 'Тест');
  const label = _name === 'разовое назначение' ? 'Назначить' : _name === 'вес' ? 'Сохранить вес' : 'Сохранить';
  const h = hold(db.events as never);
  const b = ui.button(label);
  const p1 = b.props.onClick(), p2 = b.props.onClick();
  ui.render();
  const disabled = ui.button(label).props.disabled;
  h.release(); await Promise.all([p1, p2]);
  expect(await db.events.count()).toBe(1);
  expect(disabled).toBe(true);
});

const baseRx = (o: Partial<Prescription> = {}): Prescription => ({
  id: 'rx1', patientDayId: day.id, drug: 'Тестовый препарат', concentration: '', concUnit: 'мг/мл', doseMgKg: '1',
  route: 'п/к', frequency: '', slots: [7], windowMin: null, prescribedBy: 'ТТ',
  createdAt: new Date('2026-12-30T19:08:00+03:00').toISOString(), deviceId: 't', cancelledAt: null, cancelledBy: null, ...o,
});

it('отменённые назначения и манипуляции свёрнуты в конце своего блока и раскрываются с отметками', async () => {
  const cancelledAt = new Date('2026-12-30T19:17:00+03:00').toISOString();
  await db.prescriptions.bulkAdd([
    baseRx({ id: 'c1', drug: 'Отменённый 1', cancelledAt }),
    baseRx({ id: 'c2', drug: 'Отменённый 2', cancelledAt, createdAt: new Date('2026-12-30T19:08:01+03:00').toISOString() }),
    baseRx({ id: 'a1', drug: 'Действующий', createdAt: new Date('2026-12-30T19:14:00+03:00').toISOString() }),
    baseRx({ id: 'p1', drug: 'Отменённая манипуляция', entryKind: 'proc', cancelledAt }),
    baseRx({ id: 'p2', drug: 'Действующая манипуляция', entryKind: 'proc' }),
  ]);
  const at = new Date('2026-12-30T19:00:00+03:00').toISOString();
  const mark: MarkEvent = { id: 'm1', patientDayId: day.id, kind: 'rx', rowId: 'c1', slot: 7, time: at, value: '1', status: 'done', authorInitials: 'ТТ', createdAt: at, deviceId: 't' };
  await db.events.add(mark);
  const ui = await mount(DayScreen, { dayId: day.id, onBack: () => {}, onOpen: () => {}, topRight: null });
  const rows = () => ui.all().filter(e => e.props['data-row'] && /^(rx|proc):/.test(e.props['data-row'])).map(e => e.props['data-row']);
  expect(rows()).toEqual(['rx:a1', 'proc:p2']);
  const toggles = () => ui.all().filter(e => e.type === 'button' && text(e.props.children).startsWith('Отменено:'));
  expect(toggles().map(e => text(e.props.children))).toEqual(['Отменено: 2', 'Отменено: 1']);

  const order = () => ui.all().map(e => e.props['data-row'] ?? (toggles().includes(e) ? text(e.props.children) : '')).filter(Boolean);
  expect(order().indexOf('Отменено: 2')).toBeGreaterThan(order().indexOf('rx:a1'));

  toggles()[0].props.onClick(); ui.render();
  expect(rows()).toEqual(['rx:a1', 'rx:c1', 'rx:c2', 'proc:p2']);
  const c1 = ui.all().find(e => e.props['data-row'] === 'rx:c1')!;
  expect(elements(c1.props.children).some(e => e.type === 'button' && String(e.props.className).includes('cx'))).toBe(true);
  const cell = elements(c1.props.children).find(e => e.props['aria-label'] === 'Отменённый 1 19')!;
  expect(renderToStaticMarkup(createElement('div', null, cell.props.children))).toContain('done');
  expect(renderToStaticMarkup(createElement('div', null, c1.props.children))).not.toContain('overdue');

  toggles()[1].props.onClick(); ui.render();
  expect(rows()).toContain('proc:p1');
  toggles()[0].props.onClick(); ui.render();
  expect(rows()).toEqual(['rx:a1', 'proc:p2', 'proc:p1']);
});
