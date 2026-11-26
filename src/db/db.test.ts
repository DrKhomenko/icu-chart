import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import { addEvent, createPatientDay, db, updateWithLog } from './db';

describe('хранение', () => {
  it('отметки только добавляются, правки шапки пишутся в журнал', async () => {
    const day = await createPatientDay({ code: 'К-1', name: 'Честер', species: 'кошка' }, '2026-11-25', { doctor: 'ВР' });
    await addEvent({ patientDayId: day.id, kind: 'rx', rowId: 'r1', slot: 4, time: '2026-11-25T13:05:00Z', value: '0,47 мл', status: 'done', authorInitials: 'АК' });
    await addEvent({ patientDayId: day.id, kind: 'rx', rowId: 'r1', slot: 4, time: '2026-11-25T13:10:00Z', value: null, status: 'void', authorInitials: 'АК' });
    expect(await db.events.where('patientDayId').equals(day.id).count()).toBe(2);
    const n = await updateWithLog(db.days, 'сутки', day.id, day, { doctor: 'ИП', problems: 'В. cat' }, 'АК');
    expect(n).toBe(2);
    const log = await db.edits.where('patientDayId').equals(day.id).toArray();
    expect(log.find(l => l.field === 'doctor')).toMatchObject({ oldValue: 'ВР', newValue: 'ИП', authorInitials: 'АК' });
    expect((await db.days.get(day.id))?.doctor).toBe('ИП');
    expect(await updateWithLog(db.days, 'сутки', day.id, (await db.days.get(day.id))!, { doctor: 'ИП' }, 'АК')).toBe(0);
  });
});
