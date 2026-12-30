import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { addEvent, createPatientDay, db, updateWithLog } from './db';
import { applyImport, exportBackup, previewImport } from './backup';
import { updateSyncSettings } from './syncSettings';
import { addPhoto } from './db';

let seq = 0;
async function seed() {
  const day = await createPatientDay({ code: 'К-1', name: 'Честер', species: 'кошка' }, '2026-11-26', { doctor: 'ВР' });
  await addEvent({ patientDayId: day.id, kind: 'mon', rowId: 'temp', slot: 3, time: '2026-11-26T15:00:00Z', value: '38,5', status: 'done', authorInitials: 'АК' });
  await db.prescriptions.add({ id: `rx${++seq}`, patientDayId: day.id, drug: 'Цефазолин', concentration: '1', concUnit: 'г/фл', doseMgKg: '20', route: 'в/в', frequency: 'q8h', slots: [0, 8], windowMin: null, prescribedBy: 'ВР', createdAt: '2026-11-26T12:00:00Z', deviceId: 'x', cancelledAt: null, cancelledBy: null });
  await addPhoto({ patientId: day.patientId, patientDayId: day.id, scope: 'patient', caption: 'Рана', slot: 0, time: '2026-11-26T13:00:00Z', authorInitials: 'АК', thumb: 'data:t', full: 'data:f' });
  return day;
}

describe('выгрузка и восстановление базы', () => {
  beforeEach(async () => { await Promise.all(db.tables.map(t => t.clear())); });
  it('выгружает все таблицы; фото только по галочке; служебные таблицы и токены не попадают', async () => {
    const day = await seed();
    await updateSyncSettings({ refreshToken: 'SECRET-TOKEN', email: 'clinic@example.com' });
    const a = await exportBackup(false, new Date(Date.UTC(2026, 10, 27, 9, 0) - 3 * 3600000));
    expect(a.file.schemaVersion).toBe(6);
    expect(a.file.tables.patients!.length).toBeGreaterThan(0);
    expect(a.file.tables.events!.some(e => e.patientDayId === day.id)).toBe(true);
    expect(a.file.tables.prescriptions!.some(r => r.id === `rx${seq}`)).toBe(true);
    expect(a.file.tables.edits).toBeDefined(); expect(a.file.tables.normSets).toBeDefined(); expect(a.file.tables.refSets).toBeDefined();
    expect(a.file.tables.photos).toBeUndefined();
    expect(a.text).not.toContain('SECRET-TOKEN');
    expect(a.name).toBe('icu-backup-2026-11-27-0900.json');
    const b = await exportBackup(true);
    expect(b.file.tables.photos!.length).toBe(1);
  });

  it('восстановление добавляет только недостающее и не перезаписывает существующее', async () => {
    const day = await seed();
    const snap = await exportBackup(true);
    // «Новое устройство»: стираем часть записей и меняем одну из оставшихся.
    const ev = (await db.events.toArray())[0];
    await db.events.delete(ev.id);
    await db.photos.clear();
    await updateWithLog(db.days, 'сутки', day.id, (await db.days.get(day.id))!, { doctor: 'Другой врач' }, 'АК');
    const pv = await previewImport(snap.text);
    expect(pv.ok).toBe(true); if (!pv.ok) return;
    expect(pv.plan.rows.find(r => r.table === 'events')!.add).toBe(1);
    expect(pv.plan.rows.find(r => r.table === 'photos')!.add).toBe(1);
    expect(pv.plan.rows.find(r => r.table === 'days')!.add).toBe(0);
    const before = await db.events.count();
    const r = await applyImport(pv.file, 'АК');
    expect(r.added).toBe(2);
    expect(await db.events.count()).toBe(before + 1);
    expect((await db.days.get(day.id))!.doctor).toBe('Другой врач');          // существующее не перезаписано
    expect(await db.photos.count()).toBe(1);
    // повтор — ничего нового
    const again = await previewImport(snap.text);
    expect(again.ok && again.plan.totalAdd).toBe(0);
    expect((await applyImport(snap.file, 'АК')).added).toBe(0);
    expect((await db.edits.toArray()).some(e => e.field === 'восстановление из файла')).toBe(true);
  });

  it('импортированные записи сохраняют свои метки времени правки', async () => {
    const f = { format: 'icu-backup', schemaVersion: 6, exportedAt: 'x', tables: { patients: [{ id: 'imp-1', code: '', name: 'Имп', species: '', createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-02-02T00:00:00.000Z', deviceId: 'z' }] } };
    const pv = await previewImport(JSON.stringify(f)); expect(pv.ok).toBe(true); if (!pv.ok) return;
    await applyImport(pv.file, 'АК');
    expect((await db.patients.get('imp-1'))!.updatedAt).toBe('2026-02-02T00:00:00.000Z');
  });

  it('метка updatedAt ставится при создании и растёт при каждой правке, даже если часы отстали', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(new Date('2026-11-27T10:00:00.000Z'));
      const day = await createPatientDay({ code: 'К-9', name: 'Метка', species: 'кошка' }, '2026-11-27', {});
      const d0 = (await db.days.get(day.id))!;
      expect(d0.updatedAt).toBe('2026-11-27T10:00:00.000Z');
      vi.setSystemTime(new Date('2026-11-27T10:05:00.000Z'));
      await updateWithLog(db.days, 'сутки', day.id, d0, { doctor: 'А' }, 'АК');
      const d1 = (await db.days.get(day.id))!; expect(d1.updatedAt).toBe('2026-11-27T10:05:00.000Z');
      vi.setSystemTime(new Date('2026-11-27T09:00:00.000Z')); // часы ушли назад
      await updateWithLog(db.days, 'сутки', day.id, d1, { doctor: 'Б' }, 'АК');
      expect(Date.parse((await db.days.get(day.id))!.updatedAt!)).toBeGreaterThan(Date.parse(d1.updatedAt!));
    } finally { vi.useRealTimers(); }
  });
});


import { SYNC_TABLES } from '../sync/core';
import { countPending, pendingRows, syncOnce } from '../sync/engine';
import { compareVersions, type RemoteRow } from '../sync/core';
import type { SyncClient } from '../sync/client';
import { BACKUP_TABLES } from '../core/backup';
import { onLocalChange } from '../sync/bus';

function fakeServer() {
  const rows = new Map<string, RemoteRow & { server_updated_at: string }>(); let tick = 0;
  const client: SyncClient & { pushed: string[] } = {
    pushed: [],
    async push(batch) {
      const rejected: string[] = [];
      for (const r of batch) {
        const k = `${r.tbl}:${r.id}`, cur = rows.get(k);
        if (cur && compareVersions({ ms: Date.parse(cur.updated_at), dev: cur.device_id }, { ms: Date.parse(r.updated_at), dev: r.device_id }) >= 0) {
          if (compareVersions({ ms: Date.parse(cur.updated_at), dev: cur.device_id }, { ms: Date.parse(r.updated_at), dev: r.device_id }) > 0) rejected.push(k);
          continue;
        }
        rows.set(k, { ...r, server_updated_at: new Date(Date.UTC(2026, 10, 27) + (++tick) * 1000).toISOString() });
        this.pushed.push(k);
      }
      return rejected;
    },
    async pull({ since, limit, afterId }) {
      return [...rows.values()].filter(r => {
        if (!since) return true;
        const cmp = r.server_updated_at.localeCompare(since);
        if (afterId) return cmp > 0 || (cmp === 0 && r.id > afterId);
        return Date.parse(r.server_updated_at) > Date.parse(since);
      }).sort((a, b) => a.server_updated_at.localeCompare(b.server_updated_at) || a.id.localeCompare(b.id)).slice(0, limit);
    },
  };
  return { rows, client };
}

describe('выгрузка покрывает синхронизацию; восстановление встаёт в очередь', () => {
  beforeEach(async () => { await Promise.all(db.tables.map(t => t.clear())); });
  it('в файле есть все таблицы синхронизации, служебные и токены не попадают', async () => {
    expect([...SYNC_TABLES].sort()).toEqual([...BACKUP_TABLES, 'photos'].sort());
    await seed();
    await updateSyncSettings({ refreshToken: 'SECRET-TOKEN', email: 'clinic@example.com', cursor: 'c1' });
    const a = await exportBackup(false);
    for (const t of BACKUP_TABLES) expect(a.file.tables[t], t).toBeDefined();
    expect(a.text).not.toContain('SECRET-TOKEN');
    expect(a.text).not.toMatch(/"kv"/);
    expect(a.text).not.toMatch(/syncSent/);
  });

  it('восстановленные записи сохраняют время правки, встают в очередь отправки и уходят на сервер', async () => {
    const day = await seed();
    const ev = (await db.events.toArray())[0];
    const snap = await exportBackup(true);
    const evStamp = ev.updatedAt ?? ev.createdAt;
    await db.events.delete(ev.id);
    await db.photos.clear();
    expect(await countPending()).toBeGreaterThan(0);
    // как будто уже всё отправили, кроме удалённой записи
    const s0 = fakeServer();
    await syncOnce(s0.client, null, db);
    const pendingBefore = await countPending();
    expect(pendingBefore).toBe(0);

    let notified = 0;
    const off = onLocalChange(() => { notified++; });
    const r = await applyImport(snap.file, 'АК');
    off();
    expect(r.added).toBeGreaterThanOrEqual(2); // отметка + фото (+ возможно только они)
    expect(notified).toBeGreaterThanOrEqual(1);
    const restored = (await db.events.get(ev.id))!;
    expect(restored.updatedAt ?? restored.createdAt).toBe(evStamp);
    const pend = await pendingRows();
    expect(pend.some(p => p.t === 'events' && p.row.id === ev.id)).toBe(true);
    const s = fakeServer();
    // сервер пустой — восстановленная отметка должна уйти
    // но в базе уже есть остальные записи, они тоже pending относительно нового «сервера»
    const res = await syncOnce(s.client, null, db);
    expect(s.client.pushed).toContain(`events:${ev.id}`);
    expect(s.client.pushed.some(k => k.startsWith('photos:'))).toBe(true);
    expect(res.pushed).toBeGreaterThan(0);
    expect((await pendingRows()).some(p => p.t === 'events' && p.row.id === ev.id)).toBe(false);
    expect((await db.photos.count())).toBe(1);
    expect((await db.days.get(day.id))!.doctor).not.toBe(''); // исходный врач на месте
  });

  it('восстановление не затирает более новую локальную правку; более новая версия на сервере не затирается старым файлом', async () => {
    await seed();
    const ev = (await db.events.toArray())[0];
    const snap = await exportBackup(false);
    // локально запись уже изменили (новее, чем в файле)
    await db.events.update(ev.id, { value: '39,9' });
    const newer = (await db.events.get(ev.id))!;
    const plan = await previewImport(snap.text);
    expect(plan.ok && plan.plan.rows.find(r => r.table === 'events')!.add).toBe(0);
    await applyImport(snap.file, 'АК');
    expect((await db.events.get(ev.id))!.value).toBe('39,9');
    expect((await db.events.get(ev.id))!.updatedAt).toBe(newer.updatedAt);

    // другой случай: записи локально нет, в файле старая, на сервере уже более новая
    await db.events.delete(ev.id);
    const s = fakeServer();
    await s.client.push([{ tbl: 'events', id: ev.id, data: { ...ev, value: 'с сервера', updatedAt: '2026-12-31T00:00:00.000Z' }, updated_at: '2026-12-31T00:00:00.000Z', device_id: 'other' }]);
    await applyImport(snap.file, 'АК');
    expect((await db.events.get(ev.id))!.value).not.toBe('с сервера'); // пока только из файла
    const r = await syncOnce(s.client, null, db);
    expect((await db.events.get(ev.id))!.value).toBe('с сервера');     // серверная новее — взята она
    expect(s.rows.get(`events:${ev.id}`)!.data.value).toBe('с сервера'); // файл не затёр сервер
    expect(r.conflicts + r.pulled).toBeGreaterThan(0);
  });
});

describe('резервная копия: анализы с бланка', () => {
  beforeEach(async () => { await Promise.all(db.tables.map(t => t.clear())); });
  it('labs (референс, метка, ошибка прибора) проходят выгрузку и восстановление', async () => {
    const day = await createPatientDay({ code: 'К-2', name: 'Мурка', species: 'кошка' }, '2026-11-26', { doctor: 'ВР' });
    const labs = [{ analyzer: 'hema' as const, takenAt: '2026-11-26T13:05', confirmedBy: 'АК', items: [
      { code: 'HCT', value: '24.3', unit: '%', ref: '30-45', flag: 'L', error: false, known: true },
      { code: 'PLT', value: '', unit: '', ref: '', flag: '', error: true, known: true }] }];
    await addEvent({ patientDayId: day.id, kind: 'lab', rowId: 'labs', slot: 1, time: '2026-11-26T13:10:00Z', value: 'Гематология', labs, status: 'done', authorInitials: 'АК' });
    const snap = await exportBackup(false);
    await db.events.clear();
    const pv = await previewImport(snap.text); expect(pv.ok).toBe(true); if (!pv.ok) return;
    await applyImport(pv.file, 'АК');
    const ev = (await db.events.toArray()).find(e => e.kind === 'lab');
    expect(ev!.labs).toEqual(labs);
  });
});
