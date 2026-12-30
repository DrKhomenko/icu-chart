import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import { DEFAULT_FREQS, freqByLabel, freqSlots } from '../core/freq';
import { courseCopyId } from '../core/course';
import { nextRxInHour, stateOf } from '../core/compute';
import { buildPrintSheet } from '../core/print';
import { applyCourseEdit, confirmRxByDoctor, ensureCoursesOnDay, setRxBilled } from './courseApply';
import { AWAITING_DOCTOR_ERR, addEvent, createNextDay, createPatientDay, db, uuid, type Prescription } from './db';

const F = (l: string) => freqByLabel(DEFAULT_FREQS, l)!;
const D0 = '2026-12-20', D1 = '2026-12-21';

async function makePatient(tag: string, date = D0) {
  return createPatientDay({ code: 'T-' + tag, name: 'Пациент ' + tag, species: 'собака' }, date, { doctor: 'ВР' });
}

function makeCourseRx(day: { id: string; date: string }, over: Partial<Prescription> = {}): Prescription {
  const id = over.id ?? uuid();
  const first = over.courseFirstHour ?? 14;
  return {
    patientDayId: day.id, drug: 'Цефтриаксон', concentration: '100', concUnit: 'мг/мл',
    doseMgKg: '25', route: 'в/в', frequency: 'BID', freqKind: 'timed',
    slots: over.slots ?? freqSlots(F('BID'), first), windowMin: null, prescribedBy: 'АК',
    createdAt: new Date().toISOString(), deviceId: 'd', cancelledAt: null, cancelledBy: null,
    courseLen: 3, courseStartDate: day.date, courseDate: day.date, courseFirstHour: first,
    ...over, id, courseOriginId: over.courseOriginId ?? id,
  };
}

describe('назначения: «Свой», «Списан» и «Перенести, но ждать врача»', () => {
  it('«Свой» переносится на следующие сутки курса и взаимоисключаем со «Списан»', async () => {
    const d0 = await makePatient('Own1');
    const origin = makeCourseRx(d0, { drug: 'Ветмедин', ownerSupply: true });
    await db.prescriptions.add(origin);

    await expect(setRxBilled(origin, d0.id, true, 'АК')).rejects.toThrow('Свой препарат не списывается');

    const d1 = await createNextDay(d0, D1);
    const copy = (await db.prescriptions.get(courseCopyId(origin.id, D1)))!;
    expect(copy.ownerSupply).toBe(true);
    expect(copy.billed).toBeFalsy();

    // Если обычный препарат списали, а потом включили «Свой» — отметка списания снимается.
    const clinic = makeCourseRx(d0, { drug: 'Марфлоксин' });
    await db.prescriptions.add(clinic);
    await setRxBilled(clinic, d0.id, true, 'АК');
    expect((await db.prescriptions.get(clinic.id))!.billed).toBe(true);
    await applyCourseEdit(clinic, d0, { ownerSupply: true }, 'АК');
    const updated = (await db.prescriptions.get(clinic.id))!;
    expect(updated.ownerSupply).toBe(true);
    expect(updated.billed).toBe(false);
    expect(updated.billedAt).toBeNull();
    expect(updated.billedBy).toBeNull();
    expect(d1.date).toBe(D1);
  });

  it('«Списан» сохраняет время/инициалы и НЕ переносится как списанный на следующие сутки', async () => {
    const d0 = await makePatient('Bill1');
    const origin = makeCourseRx(d0, { drug: 'Омепразол' });
    await db.prescriptions.add(origin);

    await setRxBilled(origin, d0.id, true, 'МП');
    const billed0 = (await db.prescriptions.get(origin.id))!;
    expect(billed0.billed).toBe(true);
    expect(billed0.billedBy).toBe('МП');
    expect(billed0.billedAt).toBeTruthy();

    await createNextDay(d0, D1);
    const copy = (await db.prescriptions.get(courseCopyId(origin.id, D1)))!;
    expect(copy.billed).toBeFalsy();
    expect(copy.billedAt).toBeUndefined();
    expect(copy.billedBy).toBeUndefined();

    // Снятие списания работает на текущих сутках
    await setRxBilled(billed0, d0.id, false, 'АК');
    const unbilled0 = (await db.prescriptions.get(origin.id))!;
    expect(unbilled0.billed).toBe(false);
    expect(unbilled0.billedAt).toBeNull();
    expect(unbilled0.billedBy).toBeNull();
  });

  it('«Перенести, но ждать врача»: копия получает awaitingDoctorConfirm, блокирует выполнение и разблокируется после подтверждения', async () => {
    const d0 = await makePatient('Doc1');
    const origin = makeCourseRx(d0, { drug: 'Преднизолон', courseRequireDoctorConfirm: true, slots: [2, 14] });
    await db.prescriptions.add(origin);

    // На первых сутках подтверждение не требуется — выполнение работает сразу.
    expect(origin.awaitingDoctorConfirm).toBeFalsy();
    await addEvent({ patientDayId: d0.id, kind: 'rx', rowId: origin.id, slot: 2, time: D0 + 'T14:05:00', value: '1 мл', status: 'done', authorInitials: 'МП' });

    // На вторых сутках (включая досрочно созданный лист) копия ждёт врача.
    const d1 = await createNextDay(d0, D1);
    await ensureCoursesOnDay(d1);
    const copy = (await db.prescriptions.get(courseCopyId(origin.id, D1)))!;
    expect(copy.courseRequireDoctorConfirm).toBe(true);
    expect(copy.awaitingDoctorConfirm).toBe(true);
    expect(copy.confirmedAt).toBeUndefined();
    expect(copy.confirmedBy).toBeUndefined();

    // Выполнение заблокировано на уровне БД.
    await expect(
      addEvent({ patientDayId: d1.id, kind: 'rx', rowId: copy.id, slot: 2, time: D1 + 'T14:05:00', value: '1 мл', status: 'done', authorInitials: 'МП' }),
    ).rejects.toThrow(AWAITING_DOCTOR_ERR);

    // Нет ложной просрочки и автопереход по часу пропускает строку до подтверждения.
    const lateNow = new Date(D1 + 'T18:00:00' + '+03:00');
    expect(stateOf({ kind: 'rx', rowId: copy.id, slot: 2 }, d1, [copy], [], lateNow, null)).toBe('planned');
    const other = makeCourseRx(d1, { drug: 'Спазган', slots: [2] });
    expect(nextRxInHour({ kind: 'rx', rowId: other.id, slot: 2 }, d1, [other, copy], [], lateNow, null)).toBeNull();

    // Подтверждение врачом снимает блокировку, пишет инициалы/время и разрешает выполнение.
    await confirmRxByDoctor(copy, d1.id, 'АК');
    const confirmed = (await db.prescriptions.get(copy.id))!;
    expect(confirmed.awaitingDoctorConfirm).toBe(false);
    expect(confirmed.confirmedBy).toBe('АК');
    expect(confirmed.confirmedAt).toBeTruthy();

    expect(stateOf({ kind: 'rx', rowId: confirmed.id, slot: 2 }, d1, [confirmed], [], lateNow, null)).toBe('overdue');
    await addEvent({ patientDayId: d1.id, kind: 'rx', rowId: confirmed.id, slot: 2, time: D1 + 'T14:10:00', value: '1 мл', status: 'done', authorInitials: 'МП' });
    const evs = await db.events.where('patientDayId').equals(d1.id).toArray();
    expect(stateOf({ kind: 'rx', rowId: confirmed.id, slot: 2 }, d1, [confirmed], evs, lateNow, null)).toBe('done');
  });

  it('PDF-модель включает метки «Свой», «Списан» и «Ждёт врача»', async () => {
    const d0 = await makePatient('Pdf1');
    const p = (await db.patients.get(d0.patientId))!;
    const rOwn = makeCourseRx(d0, { drug: 'Ветмедин', ownerSupply: true });
    const rBill = makeCourseRx(d0, { drug: 'Серения', billed: true, billedBy: 'АК', billedAt: D0 + 'T15:00:00Z' });
    const rWait = makeCourseRx(d0, { drug: 'Дексаметазон', awaitingDoctorConfirm: true });
    const m = buildPrintSheet({
      day: d0, patient: p, rxs: [rOwn, rBill, rWait], events: [], infEvents: [], outcome: null,
      now: new Date(D0 + 'T16:00:00' + '+03:00'), generatedAt: new Date(D0 + 'T16:00:00' + '+03:00'), defaultWindow: null,
    });
    const rows = m.gridRows.filter(r => r.kind === 'rx');
    expect(rows.find(r => r.id === 'rx-' + rOwn.id)?.sub).toContain('Свой');
    expect(rows.find(r => r.id === 'rx-' + rBill.id)?.sub).toContain('Списан');
    expect(rows.find(r => r.id === 'rx-' + rWait.id)?.sub).toContain('Ждёт врача');
  });
});
