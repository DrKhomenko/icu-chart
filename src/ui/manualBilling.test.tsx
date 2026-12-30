// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, createElement, type ReactElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { createPatientDay, db, setCurrentInitials, type Patient, type PatientDay, type Prescription } from '../db/db';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root | null = null;
let host: HTMLDivElement;
let day: PatientDay;
let rx: Prescription;
const noop = () => {};
const at = (s: string) => new Date('2026-12-30T' + s + ':00+03:00').toISOString();

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(at('18:00')));
  localStorage.clear(); sessionStorage.clear();
  sessionStorage.setItem('icu.open', 'test-day');
  setCurrentInitials('ТТ');
  await db.delete(); await db.open();
  day = await createPatientDay({ code: 'T-1', name: 'Тест', species: 'собака' }, '2026-12-30', {});
  rx = {
    id: 'rx-test', patientDayId: day.id, drug: 'Тестовый препарат', concentration: '', concUnit: 'мг/мл', doseMgKg: '1',
    route: 'п/к', frequency: '', slots: [8], windowMin: null, prescribedBy: 'ТТ',
    createdAt: at('18:00'), deviceId: 't', cancelledAt: null, cancelledBy: null,
  };
  await db.prescriptions.add(rx);
  host = document.createElement('div'); document.body.appendChild(host);
  Element.prototype.scrollIntoView = noop;
  if (!window.matchMedia) Object.defineProperty(window, 'matchMedia', { writable: true, value: (media: string) => ({
    matches: false, media, addEventListener: noop, removeEventListener: noop, addListener: noop, removeListener: noop,
  }) });
});
afterEach(async () => {
  await unmount();
  host.remove();
  vi.useRealTimers(); vi.unstubAllGlobals();
});

const tick = (ms = 30) => act(async () => { await new Promise(r => setTimeout(r, ms)); });
async function mount(make: () => ReactElement) {
  root = createRoot(host);
  await act(async () => root!.render(make()));
  await tick(110);
}
async function unmount() {
  if (root) { const r = root; root = null; await act(async () => r.unmount()); }
  await tick(0);
}
async function click(el: HTMLElement) { await act(async () => el.click()); await tick(10); }
import { DayScreen } from './DayScreen';
import { RxSheet } from './sheets';
import { setRxBilled } from '../db/courseApply';
import type { MarkEvent } from '../db/db';

async function future() {
  const e: MarkEvent = {
    id: 'future-bill', patientDayId: day.id, kind: 'rx', rowId: rx.id, slot: 10, time: at('22:00'),
    value: '1 мг/кг', status: 'done', authorInitials: 'ДД', createdAt: at('18:00'), deviceId: 'other',
  };
  await db.events.add(e);
  vi.setSystemTime(new Date(at('21:20')));
  return e;
}
const screen = () => createElement(DayScreen, { dayId: day.id, onBack: noop, onOpen: noop, topRight: null });
const billButton = () => document.querySelector<HTMLButtonElement>('.bill-btn');

it('ручное «Списать» предупреждает о будущем введении и требует подтверждения', async () => {
  await future();
  await expect(setRxBilled(rx, day.id, true, 'ТТ')).rejects.toThrow('время в будущем');
  expect((await db.prescriptions.get(rx.id))!.billed).not.toBe(true);

  await mount(screen);
  for (let i = 0; i < 50 && !billButton(); i++) await tick(20);
  expect(document.querySelector('.bill-row')?.textContent).toContain('время в будущем, не подтверждено');

  const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
  try {
    await click(billButton()!);
    for (let i = 0; i < 50 && !confirm.mock.calls.length; i++) await tick(20);
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(String(confirm.mock.calls[0][0])).toContain('время в будущем');
    await tick(50);
    expect((await db.prescriptions.get(rx.id))!.billed).not.toBe(true);

    confirm.mockReturnValue(true);
    await click(billButton()!);
    for (let i = 0; i < 50 && !(await db.prescriptions.get(rx.id))!.billed; i++) await tick(20);
    expect(confirm).toHaveBeenCalledTimes(2);
    expect((await db.prescriptions.get(rx.id))!.billed).toBe(true);
    expect(await db.events.count()).toBe(1);

    await tick(50);
    await click(billButton()!);
    for (let i = 0; i < 50 && (await db.prescriptions.get(rx.id))!.billed; i++) await tick(20);
    expect((await db.prescriptions.get(rx.id))!.billed).toBe(false);
    expect(confirm).toHaveBeenCalledTimes(2);
  } finally { confirm.mockRestore(); }
});

it('списание через форму назначения тоже предупреждает и спрашивает до сохранения', async () => {
  await future();
  const closed = vi.fn();
  await mount(() => createElement(RxSheet, { day, rx, weightKg: 10, onClose: closed }));
  const box = [...document.querySelectorAll<HTMLLabelElement>('label')].find(l => l.textContent?.includes('Списан (за эти сутки)'))!.querySelector<HTMLInputElement>('input')!;
  await click(box);
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain('время в будущем, не подтверждено');
  const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
  const save = () => [...document.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent?.trim() === 'Сохранить')!;
  try {
    await click(save());
    for (let i = 0; i < 50 && !confirm.mock.calls.length; i++) await tick(20);
    expect(confirm).toHaveBeenCalledTimes(1);
    await tick(50);
    expect((await db.prescriptions.get(rx.id))!.billed).not.toBe(true);
    expect(await db.edits.count()).toBe(0);
    expect(closed).not.toHaveBeenCalled();

    confirm.mockReturnValue(true);
    await click(save());
    for (let i = 0; i < 50 && !closed.mock.calls.length; i++) await tick(20);
    expect((await db.prescriptions.get(rx.id))!.billed).toBe(true);
    expect(closed).toHaveBeenCalled();
  } finally { confirm.mockRestore(); }
});

it('первое назначение на пустом листе', async () => {
  await db.prescriptions.clear();
  const errors: unknown[] = [];
  const log = vi.spyOn(console, 'error').mockImplementation((...args) => { errors.push(args); });
  try {
    await mount(screen);
    for (let i = 0; i < 50 && !document.body.textContent?.includes('Тест'); i++) await tick(20);
    expect(document.querySelector('.bill-row')).toBeNull();

    await act(async () => { await db.prescriptions.add(rx); });
    for (let i = 0; i < 50 && !document.querySelector('.bill-row'); i++) await tick(20);
    expect(document.querySelector('.bill-row')?.textContent).toContain('Тестовый препарат');

    await act(async () => { await db.prescriptions.clear(); });
    for (let i = 0; i < 50 && document.querySelector('.bill-row'); i++) await tick(20);
    expect(document.querySelector('.bill-row')).toBeNull();

    await act(async () => { await db.prescriptions.add({ ...rx, ownerSupply: true }); });
    for (let i = 0; i < 50 && !document.body.textContent?.includes('Свой препарат'); i++) await tick(20);
    expect(document.body.textContent).toContain('Тестовый препарат');
    await act(async () => { await db.prescriptions.put(rx); });
    for (let i = 0; i < 50 && !document.querySelector('.bill-row'); i++) await tick(20);
    expect(document.querySelector('.bill-row')).toBeTruthy();
    expect(errors).toEqual([]);
  } finally { log.mockRestore(); }
});
