import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import { addEvent, addInfEvent, assertDayWeightForRx, closeDayDocs, createPatientDay, db } from './db';
import { WEIGHT_REQUIRED_MSG } from '../core/docChecks';

describe('проверки документации: сохранение', () => {
  it('назначение без веса суток не проходит проверку; старые сутки без новых полей открываются', async () => {
    const day = await createPatientDay({ code: 'Д-1', name: 'Бим', species: 'собака' }, '2026-12-20', { problems: 'старое' });
    expect((await db.days.get(day.id))?.diary).toBeUndefined();
    expect((await db.patients.get(day.patientId))?.sex).toBeUndefined();
    await expect(assertDayWeightForRx(day.id)).rejects.toThrow(WEIGHT_REQUIRED_MSG);
    await addEvent({ patientDayId: day.id, kind: 'weight', rowId: 'dayWeight', slot: 0, time: '2026-12-20T12:10:00Z', value: '0', status: 'done', authorInitials: 'АК' });
    await expect(assertDayWeightForRx(day.id)).rejects.toThrow(WEIGHT_REQUIRED_MSG);
    await addEvent({ patientDayId: day.id, kind: 'weight', rowId: 'dayWeight', slot: 0, time: '2026-12-20T12:20:00Z', value: '8.4', status: 'done', authorInitials: 'АК' });
    await expect(assertDayWeightForRx(day.id)).resolves.toBeUndefined();
  });

  it('отметка «сделано» пишет снимок препарата, дозы, пути', async () => {
    const day = await createPatientDay({ code: 'Д-2', name: 'Муся', species: 'кошка' }, '2026-12-20', {});
    await db.prescriptions.add({
      id: 'rx-snap', patientDayId: day.id, drug: 'Маропитант', concentration: '10', concUnit: 'мг/мл', doseMgKg: '1',
      route: 'п/к', frequency: 'SID', slots: [2], windowMin: null, prescribedBy: 'АК', createdAt: '2026-12-20T12:00:00Z',
      deviceId: 't', cancelledAt: null, cancelledBy: null,
    });
    const ev = await addEvent({ patientDayId: day.id, kind: 'rx', rowId: 'rx-snap', slot: 2, time: '2026-12-20T14:05:00Z', value: '0,4 мл', status: 'done', authorInitials: 'АК' });
    expect(ev.rxGiven).toMatchObject({ drug: 'Маропитант', dose: '1', doseUnit: 'мг/кг', route: 'п/к' });
  });

  it('скорость ИПС без единицы не сохраняется; старт с единицей проходит', async () => {
    const day = await createPatientDay({ code: 'Д-3', name: 'Рекс', species: 'собака' }, '2026-12-20', {});
    await expect(addInfEvent({
      patientId: day.patientId, patientDayId: day.id, infusionId: 'inf-u', kind: 'start', time: '2026-12-20T12:00:00Z',
      solution: 'NaCl', additives: '', rate: '10', rateUnit: '', authorInitials: 'АК',
    })).rejects.toThrow(/единиц/);
    const ok = await addInfEvent({
      patientId: day.patientId, patientDayId: day.id, infusionId: 'inf-u', kind: 'start', time: '2026-12-20T12:00:00Z',
      solution: 'NaCl', additives: '', rate: '10', rateUnit: 'мл/ч', authorInitials: 'АК',
    });
    expect(ok.rateUnit).toBe('мл/ч');
  });

  it('закрытие суток с пропусками записывается и не блокирует карту', async () => {
    const day = await createPatientDay({ code: 'Д-4', name: 'Лада', species: 'собака' }, '2026-12-20', {});
    await closeDayDocs(day, 'АК');
    const fresh = (await db.days.get(day.id))!;
    expect(fresh.docClosedAt).toBeTruthy();
    expect(fresh.closedAt).toBeUndefined();
    await addEvent({ patientDayId: day.id, kind: 'note', rowId: 'status', slot: 0, time: '2026-12-20T13:00:00Z', value: null, status: 'done', authorInitials: 'АК', note: 'после закрытия' });
    expect(await db.events.where('patientDayId').equals(day.id).count()).toBe(1);
  });
});
