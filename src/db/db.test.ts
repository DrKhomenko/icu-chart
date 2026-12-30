import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import { addEvent, createNextDay, createPatientDay, db, updateWithLog } from './db';
import { eventVisibleOnDay } from '../core/audit';
import { admitOptions } from '../core/day';
import { isSeverity, severityLabel, severityOf } from '../core/severity';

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

  it('тяжесть: ставится вручную, пишется в журнал с автором и временем, редактируется', async () => {
    const day = await createPatientDay({ code: 'К-2', name: 'Бакс', species: 'собака' }, '2026-11-25', {});
    expect(severityOf(day)).toBe('');
    expect(await updateWithLog(db.days, 'тяжесть', day.id, day, { severity: 'red' }, 'АК')).toBe(1);
    let cur = (await db.days.get(day.id))!;
    expect(severityOf(cur)).toBe('red');
    expect(await updateWithLog(db.days, 'тяжесть', day.id, cur, { severity: 'yellow' }, 'ИП')).toBe(1);
    expect(await updateWithLog(db.days, 'тяжесть', day.id, (await db.days.get(day.id))!, { severity: 'yellow' }, 'ИП')).toBe(0);
    cur = (await db.days.get(day.id))!;
    const log = (await db.edits.where('patientDayId').equals(day.id).toArray()).filter(l => l.field === 'severity').sort((a, b) => (a.newValue === 'red' ? 0 : 1) - (b.newValue === 'red' ? 0 : 1));
    expect(log).toHaveLength(2);
    expect(log[1]).toMatchObject({ oldValue: 'red', newValue: 'yellow', authorInitials: 'ИП' });
    expect(log[1].at).toBeTruthy();
    await updateWithLog(db.days, 'тяжесть', day.id, cur, { severity: '' }, 'ИП');
    expect(severityOf((await db.days.get(day.id))!)).toBe('');
  });
  it('тяжесть: неизвестное значение нейтрально, новые сутки не наследуют цвет', async () => {
    expect(isSeverity('blue')).toBe(false);
    expect(severityOf({ severity: 'blue' })).toBe('');
    expect(severityOf(undefined)).toBe('');
    expect(severityLabel('green')).toBe('Стабильный');
    expect(severityLabel('red')).toBe('Критический');
    expect(severityLabel('yellow')).toBe('Нестабильный');
    const day = await createPatientDay({ code: 'К-3', name: 'Мурка', species: 'кошка' }, '2026-11-25', { severity: 'red' });
    expect(severityOf(await createNextDay(day, '2026-11-26'))).toBe('');
  });
});

describe('следующие сутки до 12:00', () => {
  it('лист создаётся на выбранную дату и принимает отметки, даже если час клетки ещё не наступил', async () => {
    const now = new Date(Date.UTC(2026, 10, 27, 9, 30) - 3 * 3600000);
    const key = admitOptions(now).find(o => o.id === 'next')!.key;
    const day = await createPatientDay({ code: 'С-1', name: 'Черныш', species: 'собака' }, key, { doctor: 'ВР' });
    expect(day.date).toBe('2026-11-27');
    const ev = await addEvent({ patientDayId: day.id, kind: 'mon', rowId: 'temp', slot: 0, time: now.toISOString(), value: '38,4', status: 'done', authorInitials: 'АК' });
    expect(ev.patientDayId).toBe(day.id);
    expect(eventVisibleOnDay(ev, day)).toBe(true);
    expect((await db.events.where('patientDayId').equals(day.id).toArray()).map(e => e.value)).toEqual(['38,4']);
  });
});
