import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import { createPatientDay, db } from './db';
import { addFluidStep, FLUID_REASSESS_NOTE } from './fluids';
import { buildOrders } from '../core/orders';
import { slotStart } from '../core/day';

const orders = async (id: string) => buildOrders(await db.events.where('patientDayId').equals(id).toArray()).filter(o => o.note === FLUID_REASSESS_NOTE);

describe('переоценка из мастера жидкостей → назначение «Переоценка» (для push и просрочек)', () => {
  it('срок → открытое назначение; перенос отменяет старое; выполнение закрывает', async () => {
    const day = await createPatientDay({ code: 'Ж-1', name: 'Клёпа', species: 'кошка' }, '2026-12-22', {});
    const due = slotStart(day.date, 3); due.setMinutes(30);
    await addFluidStep(day, 'pl', 'control', { dueAt: due.toISOString(), by: 'АК', at: '' }, 'АК', slotStart(day.date, 1));
    let o = await orders(day.id);
    expect(o).toHaveLength(1);
    expect(o[0]).toMatchObject({ type: 'reassess', slot: 3, status: 'open' });
    const due2 = slotStart(day.date, 5);
    await addFluidStep(day, 'pl', 'control', { dueAt: due2.toISOString(), by: 'АК', at: '' }, 'АК', slotStart(day.date, 2));
    o = await orders(day.id);
    expect(o.map(x => x.status).sort()).toEqual(['cancelled', 'open']);
    await addFluidStep(day, 'pl', 'reassess', { params: {}, note: '', by: 'АК', at: '', nextDueAt: null }, 'АК', slotStart(day.date, 5));
    o = await orders(day.id);
    expect(o.filter(x => x.status === 'open')).toHaveLength(0);
    expect(o.some(x => x.status === 'done')).toBe(true);
  });
});
