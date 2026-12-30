// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, createElement, type ComponentType, type ReactElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { createPatientDay, db, setCurrentInitials, type Patient, type PatientDay, type Prescription } from '../db/db';
import { sameDom, snapshotDom, type DomDraft } from './domDraft';
import * as sheets from './sheets';
import * as anes from './AnesthesiaSheets';
import * as fluids from './FluidsSheet';
import * as labs from './LabFormSheet';
import * as labPhoto from './LabPhotoSheet';
import * as norms from './NormsSheet';
import * as orders from './OrderSheets';
import * as patients from './PatientList';
import * as photos from './PhotoSheet';
import * as scales from './scales';
import * as life from './lifecycle';
import * as pain from './PainCath';
import * as voice from './VoiceSheet';
import * as exp from './EnoteExportSheet';
import { planAnesthesia } from '../db/anesthesia';
import { placeOrder } from '../db/orders';
import { SCALES } from '../core/scales';
import { buildPrintSheet } from '../core/print';
import type { CatheterView } from '../core/catheter';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root | null = null;
let host: HTMLDivElement;
let day: PatientDay;
let patient: Patient;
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
  patient = (await db.patients.get(day.patientId))!;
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
  for (let i = 0; i < 100 && !dialog(); i++) await tick(10);
  await tick(110);
}
async function unmount() {
  if (root) { const r = root; root = null; await act(async () => r.unmount()); }
  await tick(0);
}
const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]')!;
const stored = (): string[] => Object.keys(localStorage).filter(k => k.startsWith('icu.draft.'));
const draftData = () => stored().map(k => { const d = JSON.parse(localStorage.getItem(k)!) as DomDraft; return { fields: d.fields, checks: d.checks, chips: d.chips }; });
function field(label: string): HTMLInputElement {
  const el = [...dialog().querySelectorAll<HTMLElement>('.field')].find(f => f.querySelector('label')?.textContent?.startsWith(label));
  if (!el) throw new Error('Нет поля ' + label);
  return el.querySelector('input')!;
}
function button(text: string, scope: ParentNode = dialog()): HTMLButtonElement {
  const b = [...scope.querySelectorAll<HTMLButtonElement>('button')].find(x => x.textContent?.trim() === text);
  if (!b) throw new Error('Нет кнопки ' + text + ': ' + dialog()?.textContent);
  return b;
}
async function fill(el: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  await act(async () => {
    Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  });
}
async function click(el: HTMLElement) { await act(async () => el.click()); await tick(10); }


const el = (c: unknown, props: Record<string, unknown> = {}) => createElement(c as ComponentType<Record<string, unknown>>, { onClose: noop, onSaved: noop, ...props });

const forms: Record<string, () => Promise<ReactElement> | ReactElement> = {
  'Шапка листа': () => el(sheets.HeaderSheet, { day, patient }),
  'Вес': () => el(sheets.WeightSheet, { day }),
  'Кратность мониторинга': () => el(sheets.FreqSheet, { day, rowId: 'temp' }),
  'Новое назначение': () => el(sheets.RxSheet, { day, weightKg: 10 }),
  'Изменение назначения': () => el(sheets.RxSheet, { day, rx, weightKg: 10 }),
  'Клетка мониторинга': () => el(sheets.MonCellSheet, { day, rowId: 'temp', slot: 6, events: [], species: 'собака', weightKg: 10, onFreq: noop }),
  'Манипуляция': () => el(sheets.ProcSheet, { day }),
  'Мониторинг': () => el(sheets.QuickEntry, { day, slot: 6, events: [], species: 'собака', weightKg: 10, onSlot: noop }),
  'Отметка введения': () => el(sheets.MarkSheet, { day, task: { kind: 'rx', rowId: rx.id, slot: 8 }, rxs: [rx], events: [], weightKg: 10, now: new Date(), win: null }),
  'Анализы за час': () => el(sheets.LabSheet, { day, slot: 6, events: [] }),
  'Диета': () => el(sheets.BlockSheet, { day, block: 'diet', weightKg: 10 }),
  'Начало анестезии': () => el(anes.AnesStartSheet, { day, patient, events: [] }),
  'Анестезия': async () => {
    const a = await planAnesthesia(day, patient, [], 'ТТ');
    return el(anes.AnesSheet, { day, events: await db.events.toArray(), anesId: a.linkId });
  },
  'Жидкостная терапия': () => el(fluids.FluidsSheet, { day, patient, events: [], weightKg: 10, locked: false }),
  'Бланк анализа': () => el(labs.LabFormSheet, { day, slot: 6, cur: undefined, initialKind: 'oak', species: 'собака' }),
  'Анализ по фото': () => el(labPhoto.LabPhotoSheet, { day, slot: 6, cur: undefined }),
  'Нормы': () => el(norms.NormsSheet),
  'Новое разовое назначение': () => el(orders.OrderPlaceSheet, { day, slot: 6, type: 'labs' }),
  'Разовое назначение': async () => {
    const o = await placeOrder(day, { slot: 6, type: 'labs', by: 'ТТ' });
    return el(orders.OrderSheet, { day, orderId: o.rowId, events: await db.events.toArray(), now: new Date(), win: null, onOpen: noop });
  },
  'Новый пациент': () => el(patients.NewPatient, { patients: [patient], days: [day], outcomes: [], allCounts: new Map(), onOpenExisting: noop, onReadmit: noop, onCreated: noop, now: new Date() }),
  'Тяжесть': () => el(patients.SeveritySheet, { day, name: patient.name }),
  'Возврат в ОРИТ': () => el(patients.ReadmitSheet, { patient, onDone: noop }),
  'Фото': () => el(photos.PhotoSheet, { day, patient, scope: 'row', nowSlot: 6 }),
  'Шкала': () => el(scales.ScaleSheet, { day, species: 'собака', scaleId: SCALES[0].id, locked: false }),
  'Исход': () => el(life.OutcomeSheet, { day, patient, outcome: null }),
  'Инфузия': () => el(life.InfusionSheet, { day, infusionId: null, weightKg: 10, locked: false }),
  'Боль': () => el(pain.PainQuickSheet, { day, species: 'собака', slot: 6, now: new Date(), onDetailed: noop }),
  'Катетер': () => el(pain.CatheterSheet, { day, catheters: [], now: new Date() }),
  'Снятие катетера': () => {
    const cath: CatheterView = { id: 'c', patientDayId: day.id, placedAt: at('12:00'), mode: 'new', size: '22', site: 'paw', siteOther: '', side: '' as CatheterView['side'], by: 'ТТ', author: 'ТТ', removedAt: null, removeReason: '', removedBy: '' };
    return el(pain.CatheterRemoveSheet, { day, cath, now: new Date() });
  },
  'Диктовка': () => el(voice.VoiceSheet, { day, slot: 6, events: [], species: 'собака', onBack: noop }),
  'В E-note': () => {
    const now = new Date();
    const model = buildPrintSheet({ day, patient, rxs: [rx], events: [], infEvents: [], outcome: null, now, generatedAt: now, defaultWindow: null });
    return el(exp.EnoteExportSheet, { model, now, date: day.date, rxs: [rx], events: [], hasPrev: false, onPrint: noop });
  },
};

it('назначение: после перезагрузки восстанавливаются препарат, доза и часы', async () => {
  const make = () => createElement(sheets.RxSheet, { day, weightKg: 10, onClose: noop });
  await mount(make);
  await fill(field('Препарат'), 'Тестовый черновик');
  await fill(field('Доза'), '2');
  await fill(field('Кто назначил'), 'ТТ');
  await click(button('19'));
  await click(button('22'));
  await act(async () => { window.dispatchEvent(new Event('pagehide')); });
  const expected = snapshotDom(dialog());
  expect(stored()).toHaveLength(1);
  const original = localStorage.getItem(stored()[0]);

  await unmount();
  await mount(make);
  const restore = dialog().querySelector<HTMLButtonElement>('.draftbar-open')!;
  expect(restore).toBeTruthy();
  expect(field('Препарат').value).toBe('');
  await act(async () => {
    dialog().dispatchEvent(new Event('input', { bubbles: true }));
    window.dispatchEvent(new Event('icu:flush-drafts'));
    window.dispatchEvent(new Event('pagehide'));
  });
  await tick(20);
  expect(localStorage.getItem(stored()[0])).toBe(original);

  await click(restore);
  await tick(300);
  expect(field('Препарат').value).toBe('Тестовый черновик');
  expect(field('Доза').value).toBe('2');
  expect(field('Кто назначил').value).toBe('ТТ');
  expect(button('19').classList.contains('on')).toBe(true);
  expect(button('22').classList.contains('on')).toBe(true);
  expect(sameDom(snapshotDom(dialog()), expected)).toBe(true);
  expect(draftData()).toEqual([{ fields: expected.fields, checks: expected.checks, chips: expected.chips }]);

  await click(button('Сохранить'));
  await tick(100);
  const saved = (await db.prescriptions.toArray()).find(r => r.drug === 'Тестовый черновик');
  expect(saved).toMatchObject({ doseMgKg: '2', slots: [7, 10], prescribedBy: 'ТТ' });
});

const preparation: Record<string, string[]> = {
  'Отметка введения': ['Изменить дозу или время'],
  'Анестезия': ['Убрать из листа'],
  'В E-note': ['Списание'],
};
async function prepare(name: string) {
  for (const b of preparation[name] ?? []) await click(button(b));
}
type Input = HTMLInputElement | HTMLTextAreaElement;
function editable(): Input[] {
  return [...dialog().querySelectorAll<Input>('input,textarea')].filter(f =>
    !f.disabled && !f.readOnly && f.placeholder !== 'например, АК' &&
    (f instanceof HTMLTextAreaElement || ['text', 'number', 'tel', 'search', 'time'].includes(f.type)));
}

for (const name of Object.keys(forms).filter(n => n !== 'Начало анестезии' && n !== 'Тяжесть')) {
  it('черновик формы «' + name + '»: заполнил, перезагрузил, восстановил', async () => {
    const node = await forms[name]();
    await mount(() => node);
    await prepare(name);

    const fields = editable();
    if (fields.length) {
      const count = Math.min(fields.length, 3);
      for (let j = 0; j < count; j++) {
        const f = editable()[j];
        if (!f) continue;
        const label = f.closest('label,.field')?.textContent ?? '';
        const value = /ЧЧ:ММ|время/i.test(label) || f.type === 'time' ? '18:05'
          : f.inputMode === 'numeric' || f.inputMode === 'decimal' || /вес|температур|пульс|кажд|^\s*(от|до)/i.test(label) || name === 'Бланк анализа' ? String(j + 3)
          : 'Тест ' + (j + 3);
        await fill(f, value);
      }
    } else {
      const checks = [...dialog().querySelectorAll<HTMLInputElement>('input[type=checkbox]')].filter(c => !c.disabled);
      if (checks.length) {
        await click(checks[0]);
        if (checks[1]?.isConnected) await click(checks[1]);
      } else {
        const chips = [...dialog().querySelectorAll<HTMLButtonElement>('.seg button')].filter(b => !b.disabled && !b.classList.contains('on'));
        expect(chips.length, dialog().textContent ?? '').toBeGreaterThan(0);
        await click(chips[0]);
      }
    }
    await act(async () => { window.dispatchEvent(new Event('pagehide')); });
    const expected = snapshotDom(dialog());
    expect(stored(), JSON.stringify(expected)).toHaveLength(1);
    const key = stored()[0];
    const original = localStorage.getItem(key)!;

    await unmount();
    await mount(() => node);
    await prepare(name);
    const restore = dialog().querySelector<HTMLButtonElement>('.draftbar-open');
    expect(restore, 'Нет предложения восстановить черновик').toBeTruthy();
    await act(async () => {
      dialog().dispatchEvent(new Event('input', { bubbles: true }));
      window.dispatchEvent(new Event('icu:flush-drafts'));
      window.dispatchEvent(new Event('pagehide'));
    });
    await tick(20);
    expect(localStorage.getItem(key)).toBe(original);

    await click(restore!);
    await tick(150);
    const actual = snapshotDom(dialog());
    expect({ fields: actual.fields, checks: actual.checks, chips: actual.chips })
      .toEqual({ fields: expected.fields, checks: expected.checks, chips: expected.chips });
    expect(draftData()).toEqual([{ fields: expected.fields, checks: expected.checks, chips: expected.chips }]);
  });
}

it('пустая форма не затирает черновик даже до появления кнопки восстановления', async () => {
  const make = () => createElement(sheets.RxSheet, { day, weightKg: 10, onClose: noop });
  await mount(make);
  await fill(field('Препарат'), 'Тестовый черновик');
  await act(async () => { window.dispatchEvent(new Event('pagehide')); });
  const key = stored()[0];
  const original = localStorage.getItem(key);
  await unmount();

  root = createRoot(host);
  await act(async () => root!.render(make()));
  await act(async () => {
    window.dispatchEvent(new Event('icu:flush-drafts'));
    window.dispatchEvent(new Event('pagehide'));
  });
  expect(localStorage.getItem(key)).toBe(original);
  await tick(110);
  const restore = dialog().querySelector<HTMLButtonElement>('.draftbar-open')!;
  const writes: (string | null)[] = [];
  const set = Storage.prototype.setItem;
  const remove = Storage.prototype.removeItem;
  const spySet = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, k: string, v: string) {
    if (k === key) writes.push(v);
    return set.call(this, k, v);
  });
  const spyRemove = vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(function (this: Storage, k: string) {
    if (k === key) writes.push(null);
    return remove.call(this, k);
  });
  const flush = () => window.dispatchEvent(new Event('icu:flush-drafts'));
  dialog().addEventListener('input', flush);
  try {
    await click(restore);
    await tick(50);
    expect(writes.every(v => v === original)).toBe(true);
  
  } finally { spySet.mockRestore(); spyRemove.mockRestore(); dialog()?.removeEventListener('input', flush); }
  await tick(150);
  expect(field('Препарат').value).toBe('Тестовый черновик');

  await fill(field('Препарат'), 'Тестовый изменённый черновик');
  await tick(10);
  expect(Object.values((JSON.parse(localStorage.getItem(key)!) as DomDraft).fields)).toContain('Тестовый изменённый черновик');
});

it('если черновик нельзя восстановить полностью, сохранённые данные остаются', async () => {
  const key = 'icu.draft.test-day|Вес на сегодня';
  const original = JSON.stringify({ t: Date.now(), fields: { '0|text|Исчезнувшее поле': '12' }, checks: {}, chips: [] });
  localStorage.setItem(key, original);
  const alert = vi.spyOn(window, 'alert').mockImplementation(noop);
  try {
    await mount(() => createElement(sheets.WeightSheet, { day, onClose: noop }));
    await click(dialog().querySelector<HTMLButtonElement>('.draftbar-open')!);
    await tick(50);
    expect(alert).toHaveBeenCalled();
    await act(async () => { window.dispatchEvent(new Event('pagehide')); });
    expect(localStorage.getItem(key)).toBe(original);
    expect(dialog().querySelector('.draftbar-open')).toBeTruthy();
    await click(dialog().querySelector<HTMLButtonElement>('.draftbar-x')!);
    expect(localStorage.getItem(key)).toBeNull();
  } finally { alert.mockRestore(); }
});

it('двойное нажатие на восстановление черновика не показывает ошибочное предупреждение', async () => {
  const make = () => createElement(sheets.RxSheet, { day, weightKg: 10, onClose: noop });
  await mount(make);
  await fill(field('Препарат'), 'Тестовый двойной черновик');
  await fill(field('Доза'), '2');
  await act(async () => { window.dispatchEvent(new Event('pagehide')); });
  await unmount();
  await mount(make);
  const restore = dialog().querySelector<HTMLButtonElement>('.draftbar-open')!;
  const alert = vi.spyOn(window, 'alert').mockImplementation(noop);
  try {
    await act(async () => {
      restore.click();
      restore.click();
      await new Promise(r => setTimeout(r, 150));
    });
    await tick(50);
    expect(alert).not.toHaveBeenCalled();
    expect(field('Препарат').value).toBe('Тестовый двойной черновик');
    expect(field('Доза').value).toBe('2');
    expect(dialog().querySelector('.draftbar-open')).toBeNull();
  } finally { alert.mockRestore(); }
});
