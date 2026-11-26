import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import approved from '../reference/approved-2026-11-26.json';
import { APPROVED_BY, APPROVED_LOG, APPROVED_ON, parseApproved, approvedText } from './approved';
import { parseReference } from './reference';
import { applyApprovedReference, applyReference, db, isReferenceStoreEmpty, saveNorms, seedApprovedReference, setApprovedRefFlag } from '../db/db';
import { emptyNorms } from './norms';
import { comparePatients } from './severity';
import { DEFAULT_FREQS, freqSlots, tapHour } from './freq';
import { HOURS } from './day';

beforeEach(async () => {
  setApprovedRefFlag('');
  await db.normSets.clear();
  await db.refSets.clear();
  await db.edits.clear();
});

describe('утверждённый справочник', () => {
  it('файл читается, дата утверждения и утвердивший на месте, цифры как в исходном файле', () => {
    const r = parseReference(approvedText());
    expect(r.ok).toBe(true);
    expect(approved.approvedOn).toBe(APPROVED_ON);
    expect(approved.approvedBy).toBe(APPROVED_BY);
    expect(approved.norms.dog.approvedOn).toBe(APPROVED_ON);
    expect(approved.norms.dog.limits.temp).toEqual({ min: '37.5', max: '39.2' });
    expect(approved.norms.cat.limits.temp).toEqual({ min: '38.1', max: '39.2' });
    expect(approved.norms.cat.limits.pulse).toEqual({ min: '150', max: '220' });
    expect(approved.drugs).toHaveLength(57);
    expect(approved.routes).toHaveLength(13);
    expect(approved.frequencies).toHaveLength(15);
    expect(approved.mucosa).toHaveLength(5);
    expect('staff' in approved).toBe(false);
    expect('stool' in approved).toBe(false);
    const data = parseApproved();
    expect(data.drugs!.map(d => d.name)).toEqual(approved.drugs.map(d => d.name));
    expect(data.routes).toEqual(approved.routes);
  });

  it('на пустом устройстве записывается сразу, журнал содержит строку импорта, значения совпадают с файлом', async () => {
    expect(await isReferenceStoreEmpty()).toBe(true);
    expect(await seedApprovedReference()).toBe('seeded');
    expect(await isReferenceStoreEmpty()).toBe(false);
    const cur = await (await import('../db/db')).currentReference();
    const data = parseApproved();
    expect(cur.drugs.map(d => d.name)).toEqual(data.drugs!.map(d => d.name));
    expect(cur.routes).toEqual(data.routes);
    expect(cur.frequencies.map(f => f.label)).toEqual(data.frequencies!.map(f => f.label));
    expect(cur.mucosa.map(m => m.name)).toEqual(data.mucosa!.map(m => m.name));
    expect(cur.norms.dog.limits).toEqual(data.norms!.dog!.limits);
    expect(cur.norms.cat.limits.temp).toEqual({ min: '38.1', max: '39.2' });
    expect(cur.norms.dog.approvedOn).toBe(APPROVED_ON);
    expect(cur.staff).toEqual([]);
    expect(cur.stool).toEqual([]);
    const log = await db.edits.toArray();
    expect(log.some(l => l.newValue === APPROVED_LOG && l.authorInitials === APPROVED_BY)).toBe(true);
    expect(log.filter(l => l.entity === 'нормы').length).toBeGreaterThan(0);
    expect(await seedApprovedReference()).toBe('done'); // уже применён, повторно не пишем
    expect(await db.normSets.count()).toBe(1);
  });

  it('если справочники уже есть, ничего не затирает, пока не подтвердят', async () => {
    await saveNorms({ ...emptyNorms(), dog: { source: 'мои', approvedOn: '', limits: { temp: { min: '1', max: '2' }, pulse: { min: '', max: '' }, rr: { min: '', max: '' }, sys: { min: '', max: '' }, dia: { min: '', max: '' }, map: { min: '', max: '' } } } } as never, 'ИП');
    await applyReference({ staff: [{ fullName: 'Иванов', initials: 'ИИ', role: 'врач' }], stool: ['оформленный'] }, 'ИП');
    const before = await (await import('../db/db')).currentReference();
    expect(await seedApprovedReference()).toBe('offered');
    const after = await (await import('../db/db')).currentReference();
    expect(after.norms.dog.source).toBe('мои');
    expect(after.norms.dog.limits.temp).toEqual({ min: '1', max: '2' });
    expect(after.staff).toEqual([{ fullName: 'Иванов', initials: 'ИИ', role: 'врач' }]);
    expect(after.stool).toEqual(['оформленный']);
    expect(after.drugs).toEqual(before.drugs);

    const res = await applyApprovedReference();
    expect(res.changes).toBeGreaterThan(0);
    const cur = await (await import('../db/db')).currentReference();
    expect(cur.norms.cat.limits.pulse).toEqual({ min: '150', max: '220' });
    expect(cur.drugs).toHaveLength(57);
    expect(cur.staff).toEqual([{ fullName: 'Иванов', initials: 'ИИ', role: 'врач' }]); // файл сотрудников не содержит — не трогаем
    expect(cur.stool).toEqual(['оформленный']);
    expect(await seedApprovedReference()).toBe('done');
  });
});

describe('сортировка пациентов и сетка часов', () => {
  it('критические первыми, затем нестабильные, стабильные, без тяжести; при равенстве — по просрочкам и имени', () => {
    const row = (name: string, severity: 'red' | 'yellow' | 'green' | '', overdue: number) => ({ name, severity, overdue });
    const list = [row('Честер', '', 0), row('Бакс', 'green', 0), row('Мурка', 'yellow', 2), row('Рекс', 'red', 0), row('Альфа', 'red', 3)].sort(comparePatients);
    expect(list.map(x => x.name)).toEqual(['Альфа', 'Рекс', 'Мурка', 'Бакс', 'Честер']);
  });
  it('первое касание расставляет кратность, следующее — добавляет или убирает час', () => {
    const bid = DEFAULT_FREQS.find(x => x.label === 'BID')!;
    const first = tapHour([], bid, 8);
    expect(first.slots).toEqual(freqSlots(bid, 8));
    expect(first.slots.map(i => HOURS[i]).sort((a, b) => a - b)).toEqual([8, 20]);
    const add = tapHour(first.slots, bid, 14);
    expect(add.slots.map(i => HOURS[i]).sort((a, b) => a - b)).toEqual([8, 14, 20]);
    const rm = tapHour(add.slots, bid, 8);
    expect(rm.slots.map(i => HOURS[i]).sort((a, b) => a - b)).toEqual([14, 20]);
  });
});
