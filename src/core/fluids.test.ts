import { describe, expect, it } from 'vitest';
import { bolusRangeMl, buildFluidPlans, deficitMl, fluidPlan, fluidReminders, fluidStepLines, maintenanceMlDay, speciesOf, suggestStage } from './fluids';
import type { MarkEvent } from '../db/db';

describe('жидкостная терапия: расчёты AAHA 2024', () => {
  it('болюс по весу, табл. 9', () => {
    expect(bolusRangeMl('cat', 4)).toEqual([20, 40]);
    expect(bolusRangeMl('dog', 12.5)).toEqual([187.5, 250]);
    expect(bolusRangeMl('dog', null)).toBeNull();
  });
  it('дефицит = вес × %', () => {
    expect(deficitMl(10, 7)).toBeCloseTo(700);
    expect(deficitMl(4, 5)).toBeCloseTo(200);
  });
  it('поддержка: три формулы, щенки и котята', () => {
    expect(maintenanceMlDay('dog', 10, 'a', false)).toBeCloseTo(600);
    expect(maintenanceMlDay('dog', 10, 'b', false)).toBeCloseTo(132 * Math.pow(10, 0.75));
    expect(maintenanceMlDay('dog', 10, 'c', false)).toBeCloseTo(370);
    expect(maintenanceMlDay('cat', 4, 'a', false)).toBeCloseTo(160);
    expect(maintenanceMlDay('cat', 4, 'b', false)).toBeCloseTo(80 * Math.pow(4, 0.75));
    expect(maintenanceMlDay('cat', 4, 'c', false)).toBeCloseTo(190);
    expect(maintenanceMlDay('dog', 2, 'c', true)).toBeCloseTo(3 * 130);
    expect(maintenanceMlDay('cat', 1, 'a', true)).toBeCloseTo(100);
  });
  it('итог мл/ч с раскладкой', () => {
    const r = fluidPlan({ weightKg: 10, dehydPct: 7, rehydHours: 24, lossesMl: 120, lossesHours: 12, maintMlDay: 600 });
    expect(r.deficitMl).toBeCloseTo(700);
    expect(r.rehydMlH).toBeCloseTo(700 / 24);
    expect(r.maintMlH).toBeCloseTo(25);
    expect(r.lossesMlH).toBeCloseTo(10);
    expect(r.totalMlH).toBeCloseTo(700 / 24 + 25 + 10);
    const r12 = fluidPlan({ weightKg: 10, dehydPct: 7, rehydHours: 12, lossesMl: 0, lossesHours: 12, maintMlDay: 600 });
    expect(r12.totalMlH).toBeCloseTo(700 / 12 + 25);
  });
  it('вид', () => {
    expect(speciesOf('кошка')).toBe('cat');
    expect(speciesOf('собака')).toBe('dog');
    expect(speciesOf('другое', 'kitten')).toBe('cat');
    expect(speciesOf('другое')).toBeNull();
  });
  it('подсказка стадии по табл. 2', () => {
    expect(suggestStage('dog', { crt: ['early'], pulse: ['early'], mm: ['early'] }).stage).toBe('early');
    expect(suggestStage('cat', { hr: ['late'], mm: ['late'] }).stage).toBe('late');
    expect(suggestStage('dog', {}).stage).toBeNull();
    expect(suggestStage('dog', { crt: ['early', 'late'] }).tie).toBe(true);
  });
});

const ev = (id: string, op: string, data: unknown, createdAt: string, time = createdAt): MarkEvent => ({
  id, patientDayId: 'd1', kind: 'fluid', rowId: 'fluid:d1', slot: 0, time, value: null, status: 'done', authorInitials: 'АК', createdAt, deviceId: 'x',
  fluid: { v: 1, op: op as never, data: data as never, src: '' },
});

describe('жидкостная терапия: план и напоминания', () => {
  const t0 = '2026-12-15T10:00:00.000Z';
  it('напоминание переоценить перфузию после окончания болюса', () => {
    const p = buildFluidPlans([ev('b', 'bolus', { solution: 'NaCl', ml: 50, minutes: 15, startAt: t0, by: 'АК', repeat: false, rangeMl: null }, t0)])[0];
    expect(fluidReminders(p, new Date('2026-12-15T10:10:00Z'))).toHaveLength(0);
    const r = fluidReminders(p, new Date('2026-12-15T10:16:00Z'));
    expect(r[0]?.kind).toBe('perf');
    const p2 = buildFluidPlans([ev('b', 'bolus', { solution: 'NaCl', ml: 50, minutes: 15, startAt: t0, by: 'АК', repeat: false, rangeMl: null }, t0),
      ev('p', 'perf', { result: 'normal', note: '', by: 'АК', at: t0, bolusId: 'b' }, '2026-12-15T10:20:00.000Z')])[0];
    expect(fluidReminders(p2, new Date('2026-12-15T11:00:00Z'))).toHaveLength(0);
  });
  it('напоминание переоценки жидкостного статуса', () => {
    const due = '2026-12-15T14:00:00.000Z';
    const p = buildFluidPlans([ev('c', 'control', { dueAt: due, by: 'АК', at: t0 }, t0)])[0];
    expect(fluidReminders(p, new Date('2026-12-15T13:00:00Z'))).toHaveLength(0);
    expect(fluidReminders(p, new Date('2026-12-15T14:00:00Z'))[0]?.text).toBe('Переоценка жидкостного статуса');
    const p2 = buildFluidPlans([ev('c', 'control', { dueAt: due, by: 'АК', at: t0 }, t0),
      ev('r', 'reassess', { params: {}, note: '', by: 'АК', at: '', nextDueAt: null }, '2026-12-15T14:05:00.000Z')])[0];
    expect(fluidReminders(p2, new Date('2026-12-15T15:00:00Z'))).toHaveLength(0);
  });
  it('строки для PDF содержат аудит', () => {
    const p = buildFluidPlans([ev('d', 'dehyd', { checked: ['6-8'], suggested: '6–8%', pct: 7, pctLabel: '7%', confirmedBy: 'АК', confirmedAt: t0 }, t0)])[0];
    const l = fluidStepLines(p.steps[0]).join(' ');
    expect(l).toContain('7%'); expect(l).toContain('подтвердил АК'); expect(l).toContain('табл. 3');
  });
});
