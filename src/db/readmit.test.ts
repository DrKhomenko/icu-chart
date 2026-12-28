import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import { activeOutcomeFor, addEvent, addInfEvent, createNextDay, createPatientDay, db, readmitPatient, readmitSource, recordOutcome, uuid, type Prescription } from './db';
import { currentOutcome, outcomeForDay } from '../core/outcome';
import { dayKeyFor } from '../core/day';

async function rx(dayId: string, drug: string): Promise<Prescription> {
  const r: Prescription = { id: uuid(), patientDayId: dayId, drug, concentration: '', concUnit: '', doseMgKg: '1', route: 'в/в', frequency: 'BID', slots: [2, 14], windowMin: null, prescribedBy: 'ВР', createdAt: new Date().toISOString(), deviceId: 'd', cancelledAt: null, cancelledBy: null };
  await db.prescriptions.add(r);
  return r;
}
async function discharged(name: string, kind: 'discharged' | 'died' | 'euthanized' = 'discharged') {
  const day = await createPatientDay({ code: 'К-' + name, name, species: 'кот' }, dayKeyFor(new Date(Date.now() - 2 * 86400000)), { doctor: 'ВР' });
  return { day, kind };
}
async function close(patientId: string, dayId: string, kind: 'discharged' | 'died' | 'euthanized') {
  return recordOutcome(patientId, dayId, { kind, time: new Date(Date.now() - 60000).toISOString(), doctor: 'ВР', ownerConsent: kind === 'euthanized', authorInitials: 'АК' });
}

describe('повторное поступление', () => {
  it('выписанный снова активен, прошлый лист и исход не тронуты', async () => {
    const { day } = await discharged('Барсик');
    const out = await close(day.patientId, day.id, 'discharged');
    const before = { day: await db.days.get(day.id), out: await db.outcomes.get(out.id) };
    expect(await activeOutcomeFor(day.patientId)).not.toBeNull();
    const nd = await readmitPatient(day.patientId, 'АК', { hospitalDay: '1' });
    expect(nd.readmittedAt).toBeTruthy();
    expect(nd.closedAt).toBeUndefined();
    expect(nd.date).toBe(dayKeyFor(new Date()));
    expect(await activeOutcomeFor(day.patientId)).toBeNull();
    expect(await db.days.get(day.id)).toEqual(before.day);
    expect(await db.outcomes.get(out.id)).toEqual(before.out);
    const days = await db.days.where('patientId').equals(day.patientId).toArray();
    const outs = await db.outcomes.where('patientId').equals(day.patientId).toArray();
    expect(outcomeForDay(day, days, outs)?.id).toBe(out.id);
    expect(outcomeForDay(nd, days, outs)).toBeNull();
    expect((await db.edits.where('patientDayId').equals(nd.id).toArray()).some(e => e.field === 'повторное поступление' && e.authorInitials === 'АК')).toBe(true);
    // Новый исход закрывает только новый эпизод; прошлый исход остаётся.
    const out2 = await close(day.patientId, nd.id, 'discharged');
    expect((await activeOutcomeFor(day.patientId))?.id).toBe(out2.id);
    expect((await db.days.get(day.id))?.closedAt).toBe(before.day?.closedAt);
    // Следующие сутки после повторного поступления создаются.
    await db.outcomes.update(out2.id, { voidedAt: new Date().toISOString() });
  });

  it('выписали и вернули в те же сутки — отдельный лист, без дубля dayOnDate-конфликта', async () => {
    const day = await createPatientDay({ code: 'К-2', name: 'Мурка', species: 'кот' }, dayKeyFor(new Date()), { doctor: 'ВР' });
    await close(day.patientId, day.id, 'discharged');
    const nd = await readmitPatient(day.patientId, 'АК', { hospitalDay: '1' });
    expect(nd.id).not.toBe(day.id);
    expect(nd.date).toBe(day.date);
    expect(await db.days.where('patientId').equals(day.patientId).count()).toBe(2);
    expect(await activeOutcomeFor(day.patientId)).toBeNull();
    const next = await createNextDay(nd, '2099-01-01');
    expect(next.patientId).toBe(day.patientId);
    expect(next.readmittedAt).toBeUndefined();
  });

  it('летальный исход и эвтаназия — повторное поступление запрещено', async () => {
    for (const kind of ['died', 'euthanized'] as const) {
      const { day } = await discharged('Л-' + kind, kind);
      await close(day.patientId, day.id, kind);
      await expect(readmitPatient(day.patientId, 'АК', { hospitalDay: '1' })).rejects.toThrow(/Летальный/);
      expect(await db.days.where('patientId').equals(day.patientId).count()).toBe(1);
    }
  });

  it('переносит только выбранные назначения и инфузии, без прошлых отметок, с янтарной пометкой', async () => {
    const { day } = await discharged('Кот');
    const a = await rx(day.id, 'Амоксициллин');
    const b = await rx(day.id, 'Маропитант');
    const c = await rx(day.id, 'Отменённый');
    await db.prescriptions.update(c.id, { cancelledAt: new Date(Date.now() - 3600000).toISOString(), cancelledBy: 'ВР' });
    await addEvent({ patientDayId: day.id, kind: 'rx', rowId: a.id, slot: 2, time: new Date(Date.now() - 7200000).toISOString(), value: null, status: 'done', authorInitials: 'АК' });
    await addInfEvent({ patientId: day.patientId, patientDayId: day.id, infusionId: 'inf-1', kind: 'start', time: new Date(Date.now() - 7200000).toISOString(), solution: 'NaCl 0,9%', additives: '', rate: '10', rateUnit: 'мл/ч', authorInitials: 'АК' });
    await addInfEvent({ patientId: day.patientId, patientDayId: day.id, infusionId: 'inf-2', kind: 'start', time: new Date(Date.now() - 7200000).toISOString(), solution: 'Стерофундин', additives: '', rate: '5', rateUnit: 'мл/ч', authorInitials: 'АК' });
    await close(day.patientId, day.id, 'discharged');
    const src = (await readmitSource(day.patientId))!;
    expect(src.rxs.map(r => r.drug).sort()).toEqual(['Амоксициллин', 'Маропитант']);
    expect(src.infs.map(i => i.infusionId).sort()).toEqual(['inf-1', 'inf-2']);
    const infBefore = await db.infEvents.where('patientId').equals(day.patientId).count();
    const nd = await readmitPatient(day.patientId, 'АК', { hospitalDay: '2', copyRxIds: [a.id], copyInfIds: ['inf-1'] });
    expect(nd.hospitalDay).toBe('2');
    const copied = await db.prescriptions.where('patientDayId').equals(nd.id).toArray();
    expect(copied.map(r => r.drug)).toEqual(['Амоксициллин']);
    expect(copied[0]).toMatchObject({ awaitingDoctorConfirm: true, needsReview: 'перенесено — сверьте вес и дозу', cancelledAt: null });
    expect(copied[0].id).not.toBe(a.id);
    expect(await db.events.where('patientDayId').equals(nd.id).count()).toBe(0);
    expect(nd.plannedInfusions?.map(i => i.solution)).toEqual(['NaCl 0,9%']);
    expect(nd.plannedInfusions?.[0].needsReview).toBe('перенесено — сверьте дозу');
    expect(await db.infEvents.where('patientId').equals(day.patientId).count()).toBe(infBefore);
    void b;
  });

  it('«С чистого листа» не переносит назначений', async () => {
    const { day } = await discharged('Чистый');
    await rx(day.id, 'Амоксициллин');
    await close(day.patientId, day.id, 'discharged');
    const nd = await readmitPatient(day.patientId, 'АК', { hospitalDay: '1' });
    expect(await db.prescriptions.where('patientDayId').equals(nd.id).count()).toBe(0);
    expect(nd.plannedInfusions).toBeUndefined();
    expect(nd.problems).toBe('');
  });
});
void currentOutcome;
