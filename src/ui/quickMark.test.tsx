import 'fake-indexeddb/auto';
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { db, emptyDay, type Prescription } from '../db/db';
import { fractionalDoseInput, MARK_FRACTIONS, prescribedMarkDose } from '../core/volume';
import { parseTabQty } from '../core/tablets';
import { doseWithUnit } from '../core/lists';
import { billedShift, givenMarks, halfRange } from '../core/halfDayBilling';
import { MarkSheet } from './sheets';

const rx = (o: Partial<Prescription> = {}): Prescription => ({
  id: 'rx1', patientDayId: 'd1', drug: 'Марфлоксин таб. 20 мг', concentration: '20', concUnit: 'мг/таб', doseMgKg: '', tabQty: '1/6',
  route: 'внутрь', frequency: '', slots: [0], windowMin: null, prescribedBy: 'ТТ', createdAt: '2026-12-24T09:00:00.000Z', deviceId: 't', cancelledAt: null, cancelledBy: null, ...o,
});

afterEach(async () => { vi.unstubAllGlobals(); await Promise.all(db.tables.map(t => t.clear())); });

describe('отметка препарата в один тап и дроби', () => {
  it('подставляет назначенные таблетки, объём или текст дозы; без дозы ничего не придумывает', () => {
    expect(prescribedMarkDose(rx(), null)).toEqual({ dose: '1/6', unit: 'таб' });
    expect(prescribedMarkDose(rx({ tabQty: '', doseMg: '10' }), null)).toEqual({ dose: '10', unit: 'мг' });
    expect(prescribedMarkDose(rx({ concUnit: 'мл', tabQty: '', doseMgKg: '2' }), null)).toEqual({ dose: '2', unit: 'мл' });
    expect(prescribedMarkDose(rx({ concUnit: 'мг/мл', concentration: '10', tabQty: '', doseMgKg: '2' }), 5)).toEqual({ dose: '1', unit: 'мл' });
    expect(prescribedMarkDose(rx({ concUnit: '', concentration: '', tabQty: '', doseMgKg: '2' }), null)).toEqual({ dose: '2', unit: 'мг/кг' });
    expect(prescribedMarkDose(rx({ concUnit: '', concentration: '', tabQty: '', doseMgKg: 'по 1 капсуле' }), null)).toEqual({ dose: 'по 1 капсуле', unit: '' });
    expect(prescribedMarkDose(rx({ concUnit: '', concentration: '', tabQty: '', doseMgKg: '' }), null)).toBeNull();
  });

  it('все быстрые дроби разбираются и учитываются в списании', async () => {
    const values = [1 / 8, 1 / 6, 1 / 4, 1 / 3, 1 / 2, 3 / 4, 1];
    const time = new Date('2026-12-24T13:00:00+03:00').toISOString();
    for (let i = 0; i < MARK_FRACTIONS.length; i++) {
      const f = MARK_FRACTIONS[i];
      expect(parseTabQty(f)).toBeCloseTo(values[i], 10);
      const r = rx({ tabQty: f });
      const ev = { id: 'e' + i, patientDayId: 'd1', kind: 'rx' as const, rowId: r.id, slot: 1, time, value: doseWithUnit(f, 'таб'), status: 'done' as const, authorInitials: 'ТТ', createdAt: time, deviceId: 't' };
      const { from, to } = halfRange('2026-12-24', 0);
      const b = billedShift({ marks: givenMarks([r], [ev], from, to), events: [ev], infEvents: [], infusions: [], from, to, now: new Date(time) });
      expect(b.items).toHaveLength(1);
      expect(b.items[0].qty).toBeCloseTo(values[i], 3);
    }
    expect(parseTabQty('1/0')).toBeNull();
  });

  it('для таблеток, капсул и штук — текстовая клавиатура, для мл — числовая', () => {
    expect(fractionalDoseInput('таб', rx())).toBe(true);
    expect(fractionalDoseInput('капс', rx())).toBe(true);
    expect(fractionalDoseInput('шт', rx())).toBe(true);
    expect(fractionalDoseInput('мл', rx({ concUnit: 'мл', tabQty: '', doseMgKg: '2' }))).toBe(false);
    expect(fractionalDoseInput('мл', rx({ concUnit: 'мл', tabQty: '', doseMgKg: '1/2' }))).toBe(true);
  });

  it('окно отметки показывает назначенную дозу и кнопку выполнения; без подтверждения врача кнопки нет', () => {
    const mem = new Map<string, string>([['icu.me', 'ТТ']]);
    vi.stubGlobal('localStorage', { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => mem.set(k, v), removeItem: (k: string) => mem.delete(k) });
    const day = { ...emptyDay('p1', '2026-12-24'), id: 'd1' };
    const render = (r: Prescription) => renderToStaticMarkup(createElement(MarkSheet, {
      day, task: { kind: 'rx', rowId: r.id, slot: 0 }, rxs: [r], events: [], weightKg: null,
      now: new Date('2026-12-24T12:05:00+03:00'), win: null, onClose: () => {}, onNext: () => {},
    }));
    const html = render(rx());
    expect(html).toContain('✓ Выполнено · 1/6 таб');
    expect(html).toContain('Изменить дозу или время');
    expect(html).toContain('– Пропущено');
    expect(html).not.toContain('aria-label="Факт. доза (обязательно)"');
    expect(render(rx({ awaitingDoctorConfirm: true }))).not.toContain('✓ Выполнено ·');
    const manual = render(rx({ tabQty: '', doseMg: '' }));
    expect(manual).not.toContain('✓ Выполнено ·');
    expect(manual).toContain('aria-label="Факт. доза (обязательно)"');
    for (const f of MARK_FRACTIONS) expect(manual).toContain('>' + f + '</button>');
    const mismatch = render(rx({ tabQty: '1', doseMg: '5' }));
    expect(mismatch).not.toContain('✓ Выполнено ·');
    expect(mismatch).toMatch(/aria-label="Факт\. доза \(обязательно\)"[^>]*inputmode="text"/i);
  });

  it('мобильные поля не меньше 16 px, быстрые кнопки и масштаб доступны для нажатия', () => {
    const css = readFileSync(new URL('./styles.css', import.meta.url), 'utf8');
    expect(css).toMatch(/@media \(max-width:820px\), \(pointer:coarse\)\{\s*input,select,textarea\{font-size:16px !important\}/);
    expect(css).toContain('.mark-fractions button{min-height:44px;min-width:44px');
    expect(css).toMatch(/\.mark-quick\{[^}]*min-height:52px;min-width:44px/);
    expect(css).toMatch(/\.zoomseg button\{flex:1;min-height:44px;min-width:44px/);
  });
});
