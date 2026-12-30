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
import { confirmFutureTime, IcuDb, type MarkEvent } from '../db/db';
import { blockedForBilling } from '../core/futureTime';
import { MarkSheet } from './sheets';
import { syncOnce } from '../sync/engine';
import type { SyncClient } from '../sync/client';
import type { RemoteRow } from '../sync/core';

async function futureMarkEvent(): Promise<MarkEvent> {
  const e: MarkEvent = {
    id: 'future-ack', patientDayId: day.id, kind: 'rx', rowId: rx.id, slot: 10, time: at('22:00'),
    value: '1 мг/кг', status: 'done', authorInitials: 'ДД', createdAt: at('18:00'), deviceId: 'other',
  };
  await db.events.add(e);
  vi.setSystemTime(new Date(at('21:20')));
  return e;
}
const acks = async () => (await db.events.toArray()).filter(e => e.kind === 'time_ack');

it('два независимых устройства создают одно подтверждение', async () => {
  const e = await futureMarkEvent();
  await Promise.all([confirmFutureTime(e, 'ТТ'), confirmFutureTime(e, 'ТТ')]);
  expect(await acks()).toHaveLength(1);
  const first = (await acks())[0];

  // Второе устройство ещё не видело первое подтверждение.
  await db.events.delete(first.id);
  vi.setSystemTime(new Date(at('21:21')));
  await confirmFutureTime(e, 'ММ');
  const second = (await acks())[0];
  expect(second.id).toBe(first.id);

  const rows = new Map<string, RemoteRow>();
  const client: SyncClient = {
    push: async batch => {
      for (const r of batch) {
        const key = r.tbl + ':' + r.id;
        const old = rows.get(key);
        if (!old || r.updated_at > old.updated_at) rows.set(key, { ...r, server_updated_at: r.updated_at });
      }
      return [];
    },
    pull: async ({ since }) => since ? [] : [...rows.values()],
  };
  await syncOnce(client, null, db);
  await db.events.put(first);
  await db.syncSent.delete('events:' + first.id);
  await syncOnce(client, null, db);
  expect([...rows.values()].filter(r => r.tbl === 'events' && r.data.kind === 'time_ack')).toHaveLength(1);

  const other = new IcuDb('future-ack-other');
  try {
    await syncOnce(client, null, other);
    expect((await other.events.toArray()).filter(x => x.kind === 'time_ack')).toHaveLength(1);
  } finally { await other.delete(); }
});

it('подтверждение отменяется из окна отметки, исходные данные остаются, подтвердить можно снова', async () => {
  const e = await futureMarkEvent();
  await confirmFutureTime(e, 'ТТ');
  const original = await db.events.toArray();
  const closed = vi.fn();
  const open = async () => {
    const events = await db.events.toArray();
    await mount(() => createElement(MarkSheet, { day, task: { kind: 'rx', rowId: rx.id, slot: 10 }, rxs: [rx], events, weightKg: 10, now: new Date(), win: null, onClose: closed, onNext: noop }));
  };
  await open();
  const cancel = [...document.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent?.trim() === 'Отменить подтверждение');
  expect(cancel).toBeTruthy();
  await click(cancel!);
  for (let i = 0; i < 50 && !closed.mock.calls.length; i++) await tick(20);
  expect(closed).toHaveBeenCalled();

  const after = await db.events.toArray();
  expect(after).toHaveLength(original.length + 1);
  for (const old of original) expect(after.find(x => x.id === old.id)).toEqual(old);
  const cancellation = after.find(x => !original.some(o => o.id === x.id))!;
  expect(cancellation).toMatchObject({ kind: 'time_ack', status: 'void', rowId: e.id, authorInitials: 'ТТ' });
  expect(blockedForBilling(e, after)).toBe(true);

  await confirmFutureTime(e, 'ТТ');
  await confirmFutureTime(e, 'ТТ');
  const again = await db.events.toArray();
  expect(again).toHaveLength(after.length + 1);
  expect(blockedForBilling(e, again)).toBe(false);
});
