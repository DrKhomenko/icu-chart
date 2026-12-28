import 'fake-indexeddb/auto';
import { afterEach, expect, it, vi } from 'vitest';
import { createElement, isValidElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createPatientDay, db, recordOutcome } from '../db/db';
import { dayKeyFor } from '../core/day';
import { PatientList, SearchBox } from './PatientList';

const ctl = vi.hoisted(() => ({
  active: false,
  slot: 0,
  states: [] as unknown[],
  querySlot: 0,
  queries: new Map<number, unknown>(),
  pending: [] as Promise<void>[],
}));

vi.mock('react', async importOriginal => {
  const r = await importOriginal<typeof import('react')>();
  const useState = ((initial: unknown) => {
    if (!ctl.active) return r.useState(initial);
    const i = ctl.slot++;
    if (!(i in ctl.states)) ctl.states[i] = typeof initial === 'function' ? (initial as () => unknown)() : initial;
    r.useState(initial);
    return [ctl.states[i], (v: unknown) => {
      ctl.states[i] = typeof v === 'function' ? (v as (prev: unknown) => unknown)(ctl.states[i]) : v;
    }];
  }) as typeof r.useState;
  return { ...r, default: { ...r, useState }, useState };
});

vi.mock('dexie-react-hooks', () => ({
  useLiveQuery: (fn: () => Promise<unknown>) => {
    if (!ctl.active) return undefined;
    const i = ctl.querySlot++;
    if (!ctl.queries.has(i)) {
      ctl.queries.set(i, undefined);
      ctl.pending.push(Promise.resolve(fn()).then(v => { ctl.queries.set(i, v); }));
    }
    return ctl.queries.get(i);
  },
}));

afterEach(() => { ctl.active = false; });

type El = { type: unknown; props: { children?: ReactNode; onClick?: () => void; onChange?: (v: string) => void; className?: string } };
function elements(node: ReactNode): El[] {
  if (Array.isArray(node)) return node.flatMap(elements);
  if (!isValidElement(node)) return [];
  const el = node as unknown as El;
  return [el, ...elements(el.props.children)];
}

it('поиск в списке пациентов сразу находит активные и закрытые карты', async () => {
  await db.delete();
  await db.open();
  const today = dayKeyFor(new Date());
  await createPatientDay({ code: 'T-101', name: 'ТестАктивный', species: 'собака', ownerName: 'ОбщийВладелец' }, today, {});
  const closed = await createPatientDay({ code: 'T-202', name: 'ТестЗакрытый', species: 'кот', ownerName: 'ОбщийВладелец' }, today, {});
  await recordOutcome(closed.patientId, closed.id, { kind: 'discharged', time: new Date(Date.now() - 60000).toISOString(), doctor: 'ТТ', ownerConsent: false, authorInitials: 'ТТ' });
  await createPatientDay({ code: 'T-303', name: 'ТестДругой', species: 'кот', ownerName: 'ДругойВладелец' }, today, {});

  let tree: ReactNode = null;
  function Harness() {
    ctl.active = true;
    ctl.slot = 0;
    ctl.querySlot = 0;
    try {
      tree = PatientList({ onOpen: () => {}, topRight: null });
      return tree;
    } finally {
      ctl.active = false;
    }
  }
  const render = () => renderToStaticMarkup(createElement(Harness));
  render();
  await Promise.all(ctl.pending);
  const search = (q: string) => {
    const toolbar = elements(tree).find(e => e.props.className === 'plist-toolbar')!;
    const box = elements(toolbar.props.children).find(e => e.type === SearchBox)!;
    box.props.onChange!(q);
    return render();
  };
  const names = (html: string) => [...html.matchAll(/<b>(Тест[^<]*)<\/b>/g)].map(m => m[1]).sort();

  let html = render();
  expect(names(html)).toEqual(['ТестАктивный', 'ТестДругой'].sort());
  expect(html).toContain('Закрытые карты (1)');

  html = search('тестзакрытый');
  expect(names(html)).toEqual(['ТестЗакрытый']);
  expect(html).toContain('В закрытых картах · ');

  expect(names(search('t-101'))).toEqual(['ТестАктивный']);
  expect(names(search('T-202'))).toEqual(['ТестЗакрытый']);
  expect(names(search('ОБЩИЙВЛАДЕЛЕЦ'))).toEqual(['ТестАктивный', 'ТестЗакрытый'].sort());

  html = search('нет такого пациента');
  expect(names(html)).toEqual([]);
  expect(html).toContain('Никого не найдено.');

  html = search('');
  expect(names(html)).toEqual(['ТестАктивный', 'ТестДругой'].sort());
  expect(html).not.toContain('Никого не найдено.');
  const toggle = elements(tree).find(e => e.type === 'button' && (e.props.children === 'Показать'))!;
  toggle.props.onClick!();
  html = render();
  expect(names(html)).toEqual(['ТестАктивный', 'ТестДругой', 'ТестЗакрытый'].sort());
});
