import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import { addPhoto, createNextDay, createPatientDay, db, livePhotos, recordOutcome, voidPhoto, IcuDb, installStampHooks } from './db';
import { MAX_BATCH_BYTES, syncOnce } from '../sync/engine';
import type { SyncClient } from '../sync/client';
import type { RemoteRow } from '../sync/core';

describe('фото: очистка данных при удалении и автоудаление при выписке/исходе', () => {
  it('voidPhoto стирает thumb и full, не копируя base64 в журнал правок', async () => {
    const day = await createPatientDay({ code: 'Ф-10', name: 'Барсик', species: 'кошка' }, '2026-12-22', {});
    const ph = await addPhoto({
      patientId: day.patientId, patientDayId: day.id, scope: 'patient', caption: '', slot: 0,
      time: '2026-12-22T10:00:00Z', authorInitials: 'АК',
      thumb: 'data:image/jpeg;base64,THUMB_DATA', full: 'data:image/jpeg;base64,FULL_DATA',
    });
    await voidPhoto(ph, 'ИП');
    const saved = await db.photos.get(ph.id);
    expect(saved).toMatchObject({ thumb: '', full: '', voidedBy: 'ИП' });
    expect(saved!.voidedAt).toBeTruthy();
    const logs = await db.edits.where('entityId').equals(ph.id).toArray();
    expect(logs.some(l => l.oldValue.includes('FULL_DATA') || l.oldValue.includes('THUMB_DATA'))).toBe(false);
  });

  it('recordOutcome (выписка/исход) очищает фото пациента за все сутки и пишет пометку в журнал', async () => {
    const d1 = await createPatientDay({ code: 'Ф-11', name: 'Рекс', species: 'собака' }, '2026-12-21', {});
    const d2 = await createNextDay(d1, '2026-12-22');
    const p1 = await addPhoto({
      patientId: d1.patientId, patientDayId: d1.id, scope: 'patient', caption: '', slot: 0,
      time: '2026-12-21T13:00:00Z', authorInitials: 'АК',
      thumb: 'data:image/jpeg;base64,T1', full: 'data:image/jpeg;base64,F1',
    });
    const p2 = await addPhoto({
      patientId: d1.patientId, patientDayId: d2.id, scope: 'row', caption: 'Рана', slot: 2,
      time: '2026-12-22T14:00:00Z', authorInitials: 'АК',
      thumb: 'data:image/jpeg;base64,T2', full: 'data:image/jpeg;base64,F2',
    });
    await recordOutcome(d1.patientId, d2.id, { kind: 'discharged', time: '2026-12-22T10:00:00', doctor: 'Врач', ownerConsent: false, authorInitials: 'АК' });
    const all = await db.photos.where('patientId').equals(d1.patientId).toArray();
    expect(all).toHaveLength(2);
    expect(livePhotos(all)).toHaveLength(0);
    for (const ph of all) {
      expect(ph.thumb).toBe('');
      expect(ph.full).toBe('');
      expect(ph.voidedAt).toBeTruthy();
      expect(ph.voidedBy).toBe('АК');
    }
    const logs = await db.edits.where('entityId').anyOf([p1.id, p2.id]).toArray();
    expect(logs.filter(l => l.field === 'удалено исходом')).toHaveLength(2);
  });

  it('syncOnce разбивает отправку по байтовому лимиту MAX_BATCH_BYTES', async () => {
    const d = new IcuDb('test-batch-' + Math.random().toString(16).slice(2));
    installStampHooks(d);
    const big = 'x'.repeat(Math.floor(MAX_BATCH_BYTES * 0.6));
    await d.patients.add({ id: 'b1', code: '1', name: big, species: 'собака', createdAt: '2026-12-22T10:00:00.000Z', deviceId: 'dev' });
    await d.patients.add({ id: 'b2', code: '2', name: big, species: 'собака', createdAt: '2026-12-22T10:00:01.000Z', deviceId: 'dev' });
    const batchSizes: number[] = [];
    const client: SyncClient = {
      async push(rows: RemoteRow[]) { batchSizes.push(rows.length); return []; },
      async pull() { return []; },
    };
    const r = await syncOnce(client, null, d);
    expect(r.pushed).toBe(2);
    expect(batchSizes).toEqual([1, 1]);
    await d.delete();
  });
});
