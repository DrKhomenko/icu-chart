import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import { createPatientDay, db } from '../db/db';
import { wardOf } from './ward';

beforeEach(async () => { await Promise.all(db.tables.map(t => t.clear())); });

describe('палаты', () => {
  it('старая карта без палаты: кошка и собака по виду, другое — пока не назначена, инфекция только явно', () => {
    expect(wardOf({ species: 'кошка' })).toBe('cats');
    expect(wardOf({ species: 'Кошка' })).toBe('cats');
    expect(wardOf({ species: 'собака' })).toBe('dogs');
    expect(wardOf({ species: 'другое' })).toBe('');
    expect(wardOf({})).toBe('');
    expect(wardOf({ species: 'кошка', ward: 'infectious' })).toBe('infectious');
    expect(wardOf({ species: 'собака', ward: '' })).toBe('dogs');
  });

  it('поле необязательное: без палаты его нет, назначенная сохраняется', async () => {
    const a = await createPatientDay({ code: 'К-1', name: 'Честер', species: 'кошка' }, '2026-12-01', {});
    expect('ward' in (await db.patients.get(a.patientId))!).toBe(false);
    const b = await createPatientDay({ code: 'С-1', name: 'Бакс', species: 'собака', ward: 'infectious' }, '2026-12-01', {});
    expect((await db.patients.get(b.patientId))!.ward).toBe('infectious');
    const old = await db.patients.get(a.patientId);
    expect(wardOf(old!)).toBe('cats');
  });
});
