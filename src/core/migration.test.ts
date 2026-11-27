import 'fake-indexeddb/auto';
import Dexie from 'dexie';
import { describe, expect, it } from 'vitest';

describe('миграция базы v4 → v6 (v5: исходы и инфузии; v6: служебные таблицы синхронизации)', () => {
  it('старые данные (без новых полей) открываются, новые таблицы работают, возраст/исход/инфузии по умолчанию пусты', async () => {
    // база как была до обновления: версии 1–4
    const old = new Dexie('icu-chart');
    old.version(1).stores({ patients: 'id, code', days: 'id, patientId, date', prescriptions: 'id, patientDayId', events: 'id, patientDayId, [patientDayId+kind], createdAt', edits: 'id, patientDayId, entityId, at' });
    old.version(2).stores({ normSets: 'id, version' });
    old.version(3).stores({ refSets: 'id, kind, version' });
    old.version(4).stores({ photos: 'id, patientId, patientDayId' });
    await old.open();
    await old.table('patients').add({ id: 'p1', code: 'Л1', name: 'Старый', species: 'кошка', createdAt: '2026-11-01T10:00:00Z', deviceId: 'd' });
    await old.table('days').add({ id: 'd1', patientId: 'p1', date: '2026-11-01', hospitalDay: '1', doctor: '', problems: '', status: '', attention: '', catheter: { type: '', size: '', placedOn: '' }, rowFreq: {},
      infusion: { solution: 'NaCl', rate: '10', rateUnit: 'мл/ч', additives: '' }, diet: { diet: 'обычная', dailyVolume: '', feedings: '', portion: '', percentRer: '', water: '' }, createdAt: '', deviceId: 'd' });
    await old.table('prescriptions').add({ id: 'r1', patientDayId: 'd1', drug: 'Х', concentration: '10', concUnit: 'мг/мл', doseMgKg: '2', route: 'в/в', frequency: 'BID', slots: [0, 12], windowMin: null, prescribedBy: 'А', createdAt: '', deviceId: 'd', cancelledAt: null, cancelledBy: null });
    old.close();

    const m = await import('../db/db');
    const { ageText } = await import('./age');
    const { rxLine } = await import('./lists');
    const { buildInfusions } = await import('./infusion');
    await m.db.open();
    expect(m.db.verno).toBe(6);
    const p = (await m.db.patients.get('p1'))!, d = (await m.db.days.get('d1'))!, r = (await m.db.prescriptions.get('r1'))!;
    expect(p.name).toBe('Старый'); expect(p.birthDate).toBeUndefined(); expect(ageText(p, d.date)).toBe('');
    expect(d.chronic).toBeUndefined(); expect(d.closedAt).toBeUndefined(); expect(d.infusion.solution).toBe('NaCl');
    expect(rxLine(r)).toBe('2 мг/кг · 10 мг/мл · в/в · BID');
    expect(await m.db.outcomes.count()).toBe(0); expect(buildInfusions(await m.db.infEvents.toArray())).toEqual([]);
    // старые записи не переписаны (метки правки не добавлены задним числом), но синхронизация их видит как неотправленные
    expect(p.updatedAt).toBeUndefined(); expect(await m.db.syncSent.count()).toBe(0); expect(await m.db.kv.count()).toBe(0);
    const { pendingRows } = await import('../sync/engine');
    expect((await pendingRows()).map(x => `${x.t}:${x.row.id}`)).toEqual(expect.arrayContaining(['patients:p1', 'days:d1', 'prescriptions:r1']));
    // новые сутки из старой карточки: хронические/аллергии появляются пустыми строками, диета переносится
    const n = await m.createNextDay(d, '2026-11-02');
    expect(n.chronic).toBe(''); expect(n.allergies).toBe(''); expect(n.diet.diet).toBe('обычная');
    // отметка на старых сутках по-прежнему добавляется
    await m.addEvent({ patientDayId: 'd1', kind: 'rx', rowId: 'r1', slot: 0, time: '2026-11-01T12:10:00Z', value: '1 мл', status: 'done', authorInitials: 'АК' });
    expect(await m.db.events.count()).toBe(1);
  });
});
