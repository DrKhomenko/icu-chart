import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import { freqByLabel, freqSlots, DEFAULT_FREQS } from '../core/freq';
import { courseCopyId } from '../core/course';
import { overdueSplit } from '../core/compute';
import { dayKeyFor, nextDayKey } from '../core/day';
import { ensureCoursesForActiveDays, ensureCoursesOnDay, rxsOnDay } from './courseApply';
import { createNextDay, createPatientDay, createPlannedDays, db, uuid, type Prescription } from './db';

const T = '2026-12-21'; // текущие сутки в 09:00 22.12
const morning = new Date(Date.UTC(2026, 11, 22, 9, 0) - 3 * 3600000);
const rx = (day: { id: string; date: string }): Prescription => {
  const id = uuid();
  return { id, patientDayId: day.id, drug: 'Марфлоксин', concentration: '20', concUnit: 'мг/мл', doseMgKg: '2', route: 'п/к', frequency: 'SID', freqKind: 'timed',
    slots: freqSlots(freqByLabel(DEFAULT_FREQS, 'SID')!, 14), windowMin: null, prescribedBy: 'АК', createdAt: new Date().toISOString(), deviceId: 'd',
    cancelledAt: null, cancelledBy: null, courseLen: 5, courseStartDate: day.date, courseDate: day.date, courseFirstHour: 14, courseOriginId: id };
};

describe('листы следующих суток заранее (до 12:00)', () => {
  it('в 09:00 текущие сутки не сдвигаются, следующий лист создаётся с курсом, правки врача переживают 12:00, просрочек нет', async () => {
    expect(dayKeyFor(morning)).toBe(T);
    const d0 = await createPatientDay({ code: 'П-1', name: 'Даша', species: 'собака' }, T, {});
    const origin = rx(d0); await db.prescriptions.add(origin);
    const plan = await createNextDay(d0, nextDayKey(T));
    expect(plan.date).toBe('2026-12-22');
    const copyId = courseCopyId(origin.id, plan.date);
    await db.prescriptions.update(copyId, { doseMgKg: '3' }); // правка врача утром
    // 12:00 наступило: повторные переносы ничего не дублируют и не перетирают
    await createNextDay(d0, plan.date); await ensureCoursesOnDay(plan); await ensureCoursesForActiveDays();
    const copies = await db.prescriptions.where('patientDayId').equals(plan.id).toArray();
    expect(copies).toHaveLength(1);
    expect(copies[0].doseMgKg).toBe('3');
    expect(overdueSplit(plan, rxsOnDay(plan, copies, [d0, plan]), [], morning, null)).toEqual({ rx: 0, mon: 0 });
    expect(overdueSplit(plan, rxsOnDay(plan, copies, [d0, plan]), [], new Date(Date.UTC(2026, 11, 22, 15, 30) - 3 * 3600000), null).rx).toBe(1); // в свой час — уже просрочка
  });

  it('«Листы с 12:00»: всем активным один раз, без закрытых исходом', async () => {
    const a = await createPatientDay({ code: 'П-2', name: 'Клёпа', species: 'кошка' }, T, {});
    const b = await createPatientDay({ code: 'П-3', name: 'Бим', species: 'собака' }, T, {});
    await db.days.update(b.id, { closedAt: morning.toISOString() });
    const n = await createPlannedDays(T, '2026-12-22');
    expect(n).toBe(1); // Клёпа; у Даши лист уже есть, Бим закрыт
    expect(await createPlannedDays(T, '2026-12-22')).toBe(0);
    const next = await db.days.where('date').equals('2026-12-22').toArray();
    expect(next.filter(d => d.patientId === a.patientId)).toHaveLength(1);
    expect(next.filter(d => d.patientId === b.patientId)).toHaveLength(0);
  });
});
