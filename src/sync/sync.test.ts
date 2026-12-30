import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { IcuDb, db as A, installStampHooks } from '../db/db';
import { getSyncSettings, updateSyncSettings } from '../db/syncSettings';
import { syncOnce, pendingRows, countPending } from './engine';
import { SyncHttpError, compareVersions, decideMerge, describeSyncError, needsRelogin, stampOf, toRemote, fromRemote, normalizeRemote, jsonSafe, cursorBack, ruRecords, SYNC_TABLES, DEFAULT_ICU_URL, type RemoteRow } from './core';
import type { SyncClient } from './client';
import { syncSkipReason } from './run';

/** Сервер в памяти: те же правила, что в SQL-функции icu_sync_push (принимает только более новую версию; удалений нет). */
function fakeServer() {
  const rows = new Map<string, RemoteRow & { server_updated_at: string }>(); let tick = 0;
  const client: SyncClient & { failWith?: Error; pushed: number } = {
    pushed: 0,
    async push(batch) {
      if (this.failWith) throw this.failWith;
      const rejected: string[] = [];
      for (const r of batch) {
        const k = `${r.tbl}:${r.id}`, cur = rows.get(k);
        if (cur && compareVersions({ ms: Date.parse(cur.updated_at), dev: cur.device_id }, { ms: Date.parse(r.updated_at), dev: r.device_id }) >= 0) {
          if (compareVersions({ ms: Date.parse(cur.updated_at), dev: cur.device_id }, { ms: Date.parse(r.updated_at), dev: r.device_id }) > 0) rejected.push(k);
          continue;
        }
        rows.set(k, { ...r, server_updated_at: new Date(Date.UTC(2026, 10, 27) + (++tick) * 1000).toISOString().replace('Z', '+00:00') });
        this.pushed++;
      }
      return rejected;
    },
    async pull({ since, limit, afterId }) {
      if (this.failWith) throw this.failWith;
      const all = [...rows.values()].sort((a, b) => a.server_updated_at.localeCompare(b.server_updated_at) || a.id.localeCompare(b.id));
      const filtered = all.filter(r => {
        if (!since) return true;
        const cmp = r.server_updated_at.localeCompare(since);
        if (afterId) {
          if (cmp > 0) return true;
          if (cmp === 0) return r.id > afterId;
          return false;
        }
        return Date.parse(r.server_updated_at) > Date.parse(since);
      });
      return filtered.slice(0, limit);
    },
  };
  return { rows, client };
}
const B = new IcuDb('icu-b'); installStampHooks(B);
const mkPatient = (id: string, name: string, dev: string) => ({ id, code: '', name, species: 'кошка', createdAt: '2026-11-27T05:00:00.000Z', deviceId: dev });
const mkDay = (id: string, pid: string, dev: string) => ({ id, patientId: pid, date: '2026-11-27', hospitalDay: '1', doctor: '', problems: '', status: '', attention: '', catheter: { type: '', size: '', placedOn: '' }, rowFreq: {}, infusion: { solution: '', rate: '', additives: '' }, diet: { diet: '', dailyVolume: '', feedings: '', portion: '', percentRer: '', water: '' }, createdAt: '2026-11-27T05:00:00.000Z', deviceId: dev });

beforeEach(async () => { await Promise.all([...A.tables, ...B.tables].map(t => t.clear())); vi.useRealTimers(); });

describe('ядро синхронизации', () => {
  it('сравнение: время, затем устройство; решение слияния', () => {
    expect(compareVersions({ ms: 2, dev: 'a' }, { ms: 1, dev: 'z' })).toBe(1);
    expect(compareVersions({ ms: 1, dev: 'b' }, { ms: 1, dev: 'a' })).toBe(1);
    expect(compareVersions({ ms: 1, dev: 'a' }, { ms: 1, dev: 'a' })).toBe(0);
    const local = { id: 'x', updatedAt: '2026-11-27T10:00:00.000Z', deviceId: 'a' };
    const ms = Date.parse(local.updatedAt);
    expect(decideMerge(undefined, { ms, dev: 'a' }, undefined)).toBe('insert');
    expect(decideMerge(local, { ms, dev: 'a' }, ms)).toBe('same');
    expect(decideMerge(local, { ms: ms - 1, dev: 'a' }, ms)).toBe('keepLocal');
    expect(decideMerge(local, { ms: ms + 1, dev: 'a' }, ms)).toBe('apply');
    expect(decideMerge(local, { ms: ms + 1, dev: 'a' }, undefined)).toBe('conflict');
    expect(decideMerge(local, { ms: ms + 1, dev: 'a' }, ms - 5)).toBe('conflict');
  });
  it('запись без updatedAt (старая) получает время создания; туда-обратно без потерь', () => {
    const old = { id: 'o', createdAt: '2026-11-01T10:00:00.000Z', deviceId: 'd', name: 'Старый' };
    expect(stampOf(old)).toBe('2026-11-01T10:00:00.000Z');
    const r = toRemote('patients', old);
    expect(r.updated_at).toBe('2026-11-01T10:00:00.000Z');
    expect(fromRemote({ ...r, updated_at: '2026-11-01T10:00:00.000000+00:00' })).toMatchObject({ id: 'o', name: 'Старый', updatedAt: '2026-11-01T10:00:00.000Z' });
    expect(cursorBack(null)).toBeNull();
    expect(cursorBack('2026-11-27T10:02:00.000Z')).toBe('2026-11-27T10:00:00.000Z');
  });
  it('причины ошибок названы по-русски и с техническим текстом', () => {
    expect(describeSyncError(new SyncHttpError(400, 'Invalid login credentials', 'invalid_credentials'))).toMatch(/Неверная почта или пароль/);
    expect(describeSyncError(new SyncHttpError(404, 'Could not find the function public.icu_sync_push'))).toMatch(/Сервер клиники не нашёл нужный адрес/);
    expect(describeSyncError(new SyncHttpError(401, 'JWT expired'))).toMatch(/Нет доступа.*JWT expired/);
    expect(describeSyncError(new SyncHttpError(503, 'down'))).toMatch(/временно не отвечает/);
    expect(describeSyncError(new TypeError('Failed to fetch'), { online: false, step: 'push' })).toMatch(/Нет связи/);
    expect(describeSyncError(new TypeError('Failed to fetch'), { online: false, step: 'push' })).toMatch(/отправка/);
    expect(describeSyncError(new TypeError('Failed to fetch'), { online: true, step: 'pull' })).toMatch(/блокировк/);
    expect(describeSyncError(new TypeError('Failed to fetch'), { online: true })).not.toMatch(/Нет связи с сервером/);
    expect(describeSyncError(new TypeError('x.at is not a function'), { step: 'push' })).toMatch(/x\.at is not a function/);
    expect(describeSyncError(new TypeError('x.at is not a function'), { step: 'push' })).toMatch(/отправка/);
    expect(describeSyncError(new TypeError('x.at is not a function'))).not.toMatch(/Нет связи/);
    expect(describeSyncError(new SyncHttpError(401, 'permission denied for table icu_records', '42501', '{"code":"42501"}', 'pull'))).toMatch(/Нет доступа/);
    expect(describeSyncError(new SyncHttpError(401, 'permission denied for table icu_records', '42501', '{"code":"42501"}', 'pull'))).toMatch(/HTTP 401/);
    expect(needsRelogin(new SyncHttpError(400, 'Invalid Refresh Token: Refresh Token Not Found', 'refresh_token_not_found'))).toBe(true);
    expect(needsRelogin(new SyncHttpError(503, 'down'))).toBe(false);
  });
  it('сервер по умолчанию — сервер клиники', () => {
    expect(DEFAULT_ICU_URL).toBe('https://icu.152-234-212-35.sslip.io');
  });
  it('причины пропуска: выключено, нет входа, нет сети', () => {
    expect(syncSkipReason({}, true)).toMatch(/выключена/);
    expect(syncSkipReason({ enabled: true }, true)).toMatch(/нет входа/);
    expect(syncSkipReason({ enabled: true, refreshToken: 't', url: 'https://x', anonKey: 'k' }, false)).toBe('нет сети');
    expect(syncSkipReason({ enabled: true, refreshToken: 't', url: 'https://x', anonKey: 'k' }, true)).toBeNull();
  });
});

describe('настройки синхронизации сохраняются слиянием', () => {
  it('частичное сохранение не стирает вход, адрес и курсор (прошлый баг)', async () => {
    await updateSyncSettings({ url: 'https://p.supabase.co', anonKey: 'k', email: 'c@x.ru', refreshToken: 'tok', enabled: true, cursor: '2026-11-27T10:00:00.000Z' });
    await updateSyncSettings({ lastOkAt: '2026-11-27T11:00:00.000Z' });
    await updateSyncSettings({ lastError: 'сбой', refreshToken: undefined, url: undefined, enabled: undefined });
    await updateSyncSettings({});
    expect(await getSyncSettings()).toMatchObject({ url: 'https://p.supabase.co', anonKey: 'k', email: 'c@x.ru', refreshToken: 'tok', enabled: true, cursor: '2026-11-27T10:00:00.000Z', lastOkAt: '2026-11-27T11:00:00.000Z', lastError: 'сбой' });
    await updateSyncSettings({ refreshToken: '', enabled: false, lastError: null });   // «Выйти»: стирается только вход
    expect(await getSyncSettings()).toMatchObject({ url: 'https://p.supabase.co', email: 'c@x.ru', refreshToken: '', enabled: false, lastError: null });
  });
  it('параллельные сохранения разных полей не теряют друг друга', async () => {
    await Promise.all([updateSyncSettings({ email: 'a@x.ru' }), updateSyncSettings({ cursor: 'c1' }), updateSyncSettings({ lastOkAt: 't1' }), updateSyncSettings({ enabled: true })]);
    expect(await getSyncSettings()).toMatchObject({ email: 'a@x.ru', cursor: 'c1', lastOkAt: 't1', enabled: true });
  });
  it('служебные таблицы не входят в список синхронизации', () => {
    expect([...SYNC_TABLES]).toContain('photos'); expect([...SYNC_TABLES]).not.toContain('kv'); expect([...SYNC_TABLES]).not.toContain('syncSent');
  });
});

describe('обмен между двумя устройствами через сервер', () => {
  it('новая запись уходит на сервер и появляется на втором устройстве; повторный проход ничего не шлёт', async () => {
    const s = fakeServer();
    await A.patients.add(mkPatient('p1', 'Честер', 'devA')); await A.days.add(mkDay('d1', 'p1', 'devA'));
    await A.events.add({ id: 'e1', patientDayId: 'd1', kind: 'mon', rowId: 'temp', slot: 2, time: '2026-11-27T14:00:00Z', value: '38,6', status: 'done', authorInitials: 'АК', createdAt: '2026-11-27T14:00:00Z', deviceId: 'devA' });
    expect(await countPending(A)).toBe(3);
    const r1 = await syncOnce(s.client, null, A);
    expect(r1.pushed).toBe(3); expect(await countPending(A)).toBe(0);
    const r2 = await syncOnce(s.client, r1.cursor, B);
    expect(r2.pulled).toBe(3);
    expect(r2.received).toBeGreaterThanOrEqual(3);
    expect((await B.events.get('e1'))!.value).toBe('38,6');
    expect(await countPending(B)).toBe(0);
    const r3 = await syncOnce(s.client, r1.cursor, A);
    expect(r3.pushed).toBe(0);
    expect(s.rows.size).toBe(3);
  });

  it('разовые назначения (цепочка событий order) уходят на сервер и доходят до второго устройства', async () => {
    const s = fakeServer();
    await A.patients.add(mkPatient('p1', 'Честер', 'devA')); await A.days.add(mkDay('d1', 'p1', 'devA'));
    const base = { patientDayId: 'd1', kind: 'order' as const, rowId: 'o1', slot: 2, value: null, deviceId: 'devA' };
    await A.events.add({ ...base, id: 'o-place', time: '2026-11-27T14:00:00Z', status: 'done', authorInitials: 'АК', createdAt: '2026-11-27T13:00:00Z', order: { op: 'place', type: 'labs', note: 'газы' } });
    await A.events.add({ ...base, id: 'o-done', time: '2026-11-27T14:40:00Z', status: 'done', authorInitials: 'ИП', createdAt: '2026-11-27T14:41:00Z', order: { op: 'done' } });
    const r1 = await syncOnce(s.client, null, A);
    expect(r1.pushed).toBe(4);
    const r2 = await syncOnce(s.client, r1.cursor, B);
    expect(r2.pulled).toBe(4);
    expect(await B.events.get('o-place')).toMatchObject({ kind: 'order', order: { op: 'place', type: 'labs', note: 'газы' }, authorInitials: 'АК' });
    expect(await B.events.get('o-done')).toMatchObject({ order: { op: 'done' }, authorInitials: 'ИП' });
  });

  it('перевод в другой стационар (patients.ward + строка журнала edits) доходит до второго устройства', async () => {
    const s = fakeServer();
    await A.patients.add({ ...mkPatient('p1', 'Честер', 'devA'), ward: 'dogs' }); await A.days.add(mkDay('d1', 'p1', 'devA'));
    await syncOnce(s.client, null, A); await syncOnce(s.client, null, B);
    await A.patients.update('p1', { ward: 'infectious', updatedAt: '2026-11-27T15:00:00.000Z' });
    await A.edits.add({ id: 'w1', entity: 'пациент', entityId: 'p1', patientDayId: 'd1', field: 'ward', oldValue: 'dogs', newValue: 'infectious', authorInitials: 'АК', at: '2026-11-27T15:00:00.000Z', deviceId: 'devA' });
    const r = await syncOnce(s.client, null, A);
    expect(r.pushed).toBeGreaterThanOrEqual(2);
    await syncOnce(s.client, null, B);
    expect((await B.patients.get('p1'))!.ward).toBe('infectious');
    expect(await B.edits.get('w1')).toMatchObject({ field: 'ward', oldValue: 'dogs', newValue: 'infectious', authorInitials: 'АК' });
  });

  it('катетер (events kind catheter: постановка и снятие) и быстрая оценка боли доходят до второго устройства', async () => {
    const s = fakeServer();
    await A.patients.add(mkPatient('p1', 'Честер', 'devA')); await A.days.add(mkDay('d1', 'p1', 'devA'));
    const base = { patientDayId: 'd1', deviceId: 'devA', status: 'done' as const, authorInitials: 'АК', slot: 2 };
    await A.events.add({ ...base, id: 'c-place', kind: 'catheter', rowId: 'cat1', time: '2026-11-27T14:00:00Z', value: 'катетер 22G', createdAt: '2026-11-27T14:00:01Z', catheter: { op: 'place', mode: 'new', size: '22', site: 'cephalic', side: 'L', by: 'ПВ' } });
    await A.events.add({ ...base, id: 'c-rm', kind: 'catheter', rowId: 'cat1', time: '2026-11-28T09:00:00Z', value: 'катетер снят', createdAt: '2026-11-28T09:00:01Z', catheter: { op: 'remove', reason: 'флебит', by: 'АК' } });
    await A.events.add({ ...base, id: 'pain1', kind: 'scale', rowId: 'feline_grimace_scale', time: '2026-11-27T14:05:00Z', value: 'FGS 4/10', createdAt: '2026-11-27T14:05:01Z', scale: { scaleId: 'feline_grimace_scale', total: 4, totalMax: 10, answers: {}, quick: true } });
    await syncOnce(s.client, null, A); await syncOnce(s.client, null, B);
    expect((await B.events.get('c-place'))!.catheter).toEqual({ op: 'place', mode: 'new', size: '22', site: 'cephalic', side: 'L', by: 'ПВ' });
    expect((await B.events.get('c-rm'))!.catheter).toMatchObject({ op: 'remove', reason: 'флебит' });
    expect((await B.events.get('pain1'))!.scale).toMatchObject({ total: 4, totalMax: 10, quick: true });
  });

  it('анализы с бланка (labs: референс, метка, ошибка) доходят до второго устройства без потерь', async () => {
    const s = fakeServer();
    await A.patients.add(mkPatient('p1', 'Честер', 'devA')); await A.days.add(mkDay('d1', 'p1', 'devA'));
    const labs = [{ analyzer: 'easyra' as const, takenAt: '2026-11-27T13:05', confirmedBy: 'АК', items: [
      { code: 'GLU', value: '12.7', unit: 'mmol/L', ref: '3.3-6.1', flag: 'H', error: false, known: true },
      { code: 'ALT', value: '', unit: 'U/L', ref: '', flag: '', error: true, known: true }] }];
    await A.events.add({ id: 'lab1', patientDayId: 'd1', kind: 'lab', rowId: 'labs', slot: 1, time: '2026-11-27T13:10:00Z', value: 'easy RA', status: 'done', authorInitials: 'АК', createdAt: '2026-11-27T13:11:00Z', deviceId: 'devA', labs });
    const r1 = await syncOnce(s.client, null, A);
    expect(r1.pushed).toBe(3);
    await syncOnce(s.client, null, B);
    expect((await B.events.get('lab1'))!.labs).toEqual(labs);
  });

  it('правка на одном устройстве доходит до другого; позднейшая правка побеждает, ранняя сохраняется в журнале, ничего не удалено', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-11-27T10:00:00.000Z'));
    const s = fakeServer();
    await A.patients.add(mkPatient('p1', 'Честер', 'devA')); await A.days.add(mkDay('d1', 'p1', 'devA'));
    let ca = (await syncOnce(s.client, null, A)).cursor;
    let cb = (await syncOnce(s.client, null, B)).cursor;
    expect(await B.days.count()).toBe(1);
    // обе стороны правят одно поле без связи
    vi.setSystemTime(new Date('2026-11-27T10:10:00.000Z')); await A.days.update('d1', { doctor: 'Врач с A' });
    vi.setSystemTime(new Date('2026-11-27T10:20:00.000Z')); await B.days.update('d1', { doctor: 'Врач с B' });
    ca = (await syncOnce(s.client, ca, A)).cursor;                       // A отправляет раньше
    const rb = await syncOnce(s.client, cb, B); cb = rb.cursor;          // B (поздняя правка) принята сервером
    const ra = await syncOnce(s.client, ca, A);                          // A получает правку B
    expect((await A.days.get('d1'))!.doctor).toBe('Врач с B');
    expect((await B.days.get('d1'))!.doctor).toBe('Врач с B');
    expect(ra.pulled).toBeGreaterThanOrEqual(1);
    expect(await A.patients.count()).toBe(1); expect(await A.days.count()).toBe(1); expect(s.rows.size).toBe(2);
    // обратный случай: неотправленная правка старее серверной — берётся серверная, локальная остаётся в журнале
    vi.setSystemTime(new Date('2026-11-27T11:00:00.000Z')); await B.days.update('d1', { doctor: 'Позднее с B' });
    cb = (await syncOnce(s.client, cb, B)).cursor;
    vi.setSystemTime(new Date('2026-11-27T10:30:00.000Z')); await A.days.update('d1', { problem: 'x', doctor: 'Раннее с A' } as never);
    const a2 = await syncOnce(s.client, ra.cursor, A);
    expect(a2.conflicts).toBe(1);
    expect((await A.days.get('d1'))!.doctor).toBe('Позднее с B');
    const log = (await A.edits.toArray()).find(e => e.field === '*')!;
    expect(log.oldValue).toContain('Раннее с A');
    expect(log.reason).toMatch(/Конфликт/);
    expect(s.rows.get('edits:' + log.id)?.data.id).toBe(log.id);
    expect((await pendingRows(A)).map(p => p.row.id)).not.toContain(log.id);
  });

  it('старые записи без updatedAt уходят на сервер; ошибка сервера не теряет данные и очередь остаётся', async () => {
    await A.table('patients').add({ id: 'old1', code: '', name: 'Старый', species: 'кошка', createdAt: '2026-11-01T10:00:00.000Z', deviceId: 'd' });
    // записали «мимо Dexie»: без updatedAt
    const raw = (await A.patients.get('old1'))!; await A.patients.put({ ...raw, updatedAt: undefined }); // put поверх существующей тоже ставит метку
    const s = fakeServer();
    s.client.failWith = new SyncHttpError(404, 'Could not find the table public.icu_records');
    await expect(syncOnce(s.client, null, A)).rejects.toBeInstanceOf(SyncHttpError);
    expect(await countPending(A)).toBe(1);
    expect(await A.patients.count()).toBe(1);
    s.client.failWith = undefined;
    expect((await syncOnce(s.client, null, A)).pushed).toBe(1);
    expect(await countPending(A)).toBe(0);
  });

  it('сервер отклонил запись как более старую — она остаётся в очереди и ничего не затирает', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-11-27T12:00:00.000Z'));
    const s = fakeServer();
    await B.patients.add(mkPatient('p1', 'С сервера', 'devB')); await syncOnce(s.client, null, B);
    vi.setSystemTime(new Date('2026-11-27T09:00:00.000Z'));   // часы устройства A отстают
    await A.patients.add(mkPatient('p1', 'Локальная', 'devA'));
    const r = await syncOnce(s.client, null, A);
    expect(r.pushed).toBe(1); // отправлен только журнал конфликта
    expect((await A.patients.get('p1'))!.name).toBe('С сервера');   // пришла серверная, локальная версия в журнале
    expect(r.conflicts).toBe(1);
    expect(s.rows.get('patients:p1')!.data.name).toBe('С сервера');
  });

  it('фото уходят на сервер и приходят на другое устройство', async () => {
    const s = fakeServer();
    await A.photos.add({ id: 'ph1', patientId: 'p', patientDayId: 'd', scope: 'patient', caption: '', slot: 0, time: '', authorInitials: '', thumb: 't', full: 'f', createdAt: '2026-11-27T10:00:00.000Z', deviceId: 'a' });
    await syncOnce(s.client, null, A);
    expect(s.rows.has('photos:ph1')).toBe(true);
    expect((await pendingRows(A)).length).toBe(0);
    await syncOnce(s.client, null, B);
    expect((await B.photos.get('ph1'))!.full).toBe('f');
  });
});

import { syncLamp, syncStatus } from '../ui/SyncSection';
describe('статус в Настройках говорит правду', () => {
  const on = { enabled: true, refreshToken: 't', email: 'c@x.ru' };
  it('выключена, нужен вход, идёт, ошибка, нет сети, ещё не было, работает', () => {
    expect(syncStatus({}, false, true).level).toBe('off');
    expect(syncStatus({ needsLogin: true }, false, true).level).toBe('login');
    expect(syncStatus({ ...on, needsLogin: true }, false, true).level).toBe('login');
    expect(syncStatus(on, true, true).level).toBe('running');
    expect(syncStatus({ ...on, lastError: 'сбой', lastOkAt: '2026-11-27T10:00:00Z' }, false, true, 101).level).toBe('error');
    expect(syncStatus({ ...on, lastError: 'сбой' }, false, true, 101).text).toMatch(/Не синхронизировано · ждёт отправки 101 запись/);
    expect(syncStatus({ ...on, lastError: 'сбой' }, false, true, 101).tone).toBe('amber');
    expect(syncStatus({ ...on, lastError: 'сбой', localSaveFailed: true }, false, true, 0).tone).toBe('red');
    expect(syncStatus({ ...on, lastOkAt: '2026-11-27T10:00:00Z' }, false, false).level).toBe('wait');
    expect(syncStatus({ ...on, lastOkAt: '2999-01-01T00:00:00Z' }, false, true).tone).toBe('mut');
    expect(syncStatus(on, false, true).text).toMatch(/ещё не синхронизировалось/);
    expect(syncStatus({ ...on, lastOkAt: '2026-11-27T10:00:00Z', lastReceived: 322 }, false, true, 0)).toMatchObject({ level: 'ok', text: 'Синхронизировано · получено с сервера: 322', tone: 'green' });
    expect(syncStatus({ ...on, enabled: false }, false, true).level).toBe('off');
  });
});

import { createPatientDay, updateWithLog } from '../db/db';
describe('метка времени правки (updatedAt)', () => {
  it('ставится при создании и растёт при каждой правке, даже если часы отстали; чужие записи при получении не перештамповываются', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-11-27T10:00:00.000Z'));
    const day = await createPatientDay({ code: 'К-9', name: 'Метка', species: 'кошка' }, '2026-11-27', {});
    const d0 = (await A.days.get(day.id))!;
    expect(d0.updatedAt).toBe('2026-11-27T10:00:00.000Z');
    vi.setSystemTime(new Date('2026-11-27T10:05:00.000Z'));
    await updateWithLog(A.days, 'сутки', day.id, d0, { doctor: 'А' }, 'АК');
    const d1 = (await A.days.get(day.id))!; expect(d1.updatedAt).toBe('2026-11-27T10:05:00.000Z');
    vi.setSystemTime(new Date('2026-11-27T09:00:00.000Z'));   // часы ушли назад
    await updateWithLog(A.days, 'сутки', day.id, d1, { doctor: 'Б' }, 'АК');
    expect(Date.parse((await A.days.get(day.id))!.updatedAt!)).toBeGreaterThan(Date.parse(d1.updatedAt!));
  });
});

describe('ошибка показывает настоящую причину, а не общее «нет связи»', () => {
  it('TypeError программы не маскируется; сетевой сбой помечается отдельно', () => {
    const prog = describeSyncError(new TypeError("undefined is not an object (evaluating 'x.id')"), { step: 'apply', online: true });
    expect(prog).toMatch(/применение/);
    expect(prog).toMatch(/undefined is not an object/);
    expect(prog).not.toMatch(/Нет связи/);
    const netOff = describeSyncError(new TypeError('Failed to fetch'), { step: 'push', online: false });
    expect(netOff).toMatch(/Нет связи/);
    expect(netOff).toMatch(/Failed to fetch/);
  });
  it('нормализация строки data и jsonSafe для Date', () => {
    const n = normalizeRemote({ tbl: 'patients', id: 'p1', data: JSON.stringify({ id: 'p1', name: 'К' }), updated_at: '2026-11-27T10:00:00.000Z', device_id: 'd' });
    expect(n?.data).toMatchObject({ id: 'p1', name: 'К' });
    expect(normalizeRemote({ tbl: 'nope', id: 'x', data: {}, updated_at: '', device_id: '' })).toBeNull();
    expect(normalizeRemote({ tbl: 'patients', data: {}, updated_at: '', device_id: '' })).toBeNull();
    const d = new Date('2026-11-27T10:00:00.000Z');
    expect(jsonSafe({ at: d })).toEqual({ at: '2026-11-27T10:00:00.000Z' });
  });
  it('ruRecords', () => {
    expect(ruRecords(1)).toBe('1 запись');
    expect(ruRecords(2)).toBe('2 записи');
    expect(ruRecords(101)).toBe('101 запись');
  });
});

describe('одна плохая запись не блокирует остальные', () => {
  it('toRemote падает на циклической ссылке и не портит соседние записи при сериализации', () => {
    const ok = mkPatient('p1', 'Честер', 'devA');
    expect(toRemote('patients', ok).id).toBe('p1');
    const bad = mkPatient('pBad', 'Плохой', 'devA') as ReturnType<typeof mkPatient> & { loop?: unknown };
    bad.loop = bad;
    expect(() => toRemote('patients', bad)).toThrow();
  });

  it('ошибка сервера на одной записи в пачке не останавливает остальные', async () => {
    const s = fakeServer();
    const orig = s.client.push.bind(s.client);
    s.client.push = async (batch) => {
      if (batch.some(r => r.id === 'pBad')) {
        if (batch.length > 1) throw new Error('batch rejected');
        throw new Error('row pBad rejected');
      }
      return orig(batch);
    };
    await A.patients.add(mkPatient('p1', 'Честер', 'devA'));
    await A.patients.add(mkPatient('pBad', 'Плохой', 'devA'));
    await A.patients.add(mkPatient('p3', 'Мурка', 'devA'));
    const r = await syncOnce(s.client, null, A);
    expect(r.pushed).toBe(2);
    expect(r.failed.map(f => f.key)).toEqual(['patients:pBad']);
    expect(s.rows.has('patients:p1')).toBe(true);
    expect(s.rows.has('patients:p3')).toBe(true);
    expect(s.rows.has('patients:pBad')).toBe(false);
  });

  it('битая строка с сервера не откатывает остальные: пациент и сутки с другого устройства применяются', async () => {
    const s = fakeServer();
    await A.patients.add(mkPatient('p1', 'С компьютера', 'devA'));
    await A.days.add(mkDay('d1', 'p1', 'devA'));
    await syncOnce(s.client, null, A);
    const orig = s.client.pull.bind(s.client);
    s.client.pull = async (opts) => {
      const rows = await orig(opts);
      return [{ tbl: 'patients', id: '', data: null as never, updated_at: '2026-11-27T10:00:00.000Z', device_id: 'x' } as RemoteRow, ...rows];
    };
    const r = await syncOnce(s.client, null, B);
    expect(r.failed.length).toBeGreaterThanOrEqual(1);
    expect(r.pulled).toBe(2);
    expect((await B.patients.get('p1'))!.name).toBe('С компьютера');
    expect((await B.days.get('d1'))!.patientId).toBe('p1');
  });

  it('повторный проход считает полученные с сервера строки, даже если все уже есть (same)', async () => {
    const s = fakeServer();
    await A.patients.add(mkPatient('p1', 'Честер', 'devA'));
    const r1 = await syncOnce(s.client, null, A);
    expect(r1.received).toBeGreaterThanOrEqual(1);
    expect(r1.pulled).toBe(0); // свои только что отправленные — same
    const r2 = await syncOnce(s.client, r1.cursor, B);
    expect(r2.pulled).toBe(1);
    expect(r2.received).toBe(1);
    const r3 = await syncOnce(s.client, r2.cursor, B);
    expect(r3.pulled).toBe(0);
    expect(r3.received).toBeGreaterThanOrEqual(1); // cursorBack повторно забирает недавние
    expect((await B.patients.get('p1'))!.name).toBe('Честер');
  });
});

describe('скорость и надёжность забора (страницы)', () => {
  it('курсор отдаётся после каждой страницы; после обрыва забор продолжается с места, без повторов', async () => {
    const s = fakeServer();
    for (let i = 0; i < 1100; i++) await B.patients.add(mkPatient('p' + String(i).padStart(4, '0'), 'К' + i, 'devB'));
    await syncOnce(s.client, null, B);
    const pages: string[] = [];
    const orig = s.client.pull.bind(s.client); let calls = 0;
    s.client.pull = async (q) => { if (++calls === 3) throw new Error('обрыв'); return orig(q); };
    await expect(syncOnce(s.client, null, A, null, async (c) => { pages.push(c); })).rejects.toBeTruthy();
    expect(pages.length).toBe(2);
    expect(await A.patients.count()).toBe(1000);
    s.client.pull = orig; const seen: (string | null)[] = [];
    s.client.pull = async (q) => { seen.push(q.since); return orig(q); };
    const r = await syncOnce(s.client, pages[1], A);
    expect(await A.patients.count()).toBe(1100);
    expect(r.received).toBeLessThan(1100);
    expect(new Set(seen).size).toBe(seen.length); // ни один since не повторяется
  });
  it('входящие записи не считаются локальной правкой и не перезапускают синхронизацию', async () => {
    const s = fakeServer();
    await B.patients.add(mkPatient('p1', 'С сервера', 'devB')); await syncOnce(s.client, null, B);
    const { onLocalChange } = await import('./bus');
    let n = 0; const off = onLocalChange(() => { n++; });
    await syncOnce(s.client, null, A); off();
    expect(await A.patients.count()).toBe(1);
    expect(n).toBe(0);
  });
  it('плохая запись в странице не мешает остальным', async () => {
    const s = fakeServer();
    await B.patients.add(mkPatient('p1', 'Один', 'devB')); await B.patients.add(mkPatient('p2', 'Два', 'devB')); await syncOnce(s.client, null, B);
    const orig = s.client.pull.bind(s.client);
    s.client.pull = async (q) => (await orig(q)).map(r => r.id === 'p1' ? { ...r, data: { ...r.data, id: { bad: 1 } as never } } : r);
    const r = await syncOnce(s.client, null, A);
    expect(await A.patients.get('p2')).toBeTruthy();
    expect(r.pulled).toBeGreaterThanOrEqual(1);
  });
});


describe('лампочка синхронизации в шапке (syncLamp)', () => {
  const now = Date.parse('2026-12-22T10:00:00.000Z');
  const base = { enabled: true, refreshToken: 'tok', lastOkAt: new Date(now - 20_000).toISOString(), lastError: null, needsLogin: false };
  it('зелёная < 1 мин, жёлтая 1–5 мин, красная > 5 мин / ошибка / офлайн / не настроена', () => {
    expect(syncLamp(base, true, now).color).toBe('green');
    expect(syncLamp({ ...base, lastOkAt: new Date(now - 59_999).toISOString() }, true, now).color).toBe('green');
    expect(syncLamp({ ...base, lastOkAt: new Date(now - 60_000).toISOString() }, true, now).color).toBe('amber');
    expect(syncLamp({ ...base, lastOkAt: new Date(now - 120_000).toISOString() }, true, now).color).toBe('amber');
    expect(syncLamp({ ...base, lastOkAt: new Date(now - 5 * 60_000).toISOString() }, true, now).color).toBe('amber');
    expect(syncLamp({ ...base, lastOkAt: new Date(now - 5 * 60_000 - 1).toISOString() }, true, now).color).toBe('red');
    expect(syncLamp({ ...base, lastOkAt: null }, true, now).color).toBe('red');
    expect(syncLamp({ ...base, lastOkAt: new Date(now + 1).toISOString() }, true, now).color).toBe('mut');
    expect(syncLamp({ ...base, lastOkAt: new Date(now).toISOString() }, true, now).color).toBe('green');
    expect(syncLamp({ ...base, lastError: 'таймаут' }, true, now).color).toBe('red');
    expect(syncLamp(base, false, now).color).toBe('red');
    expect(syncLamp({ ...base, enabled: false }, true, now).color).toBe('red');
  });
});

describe('три устройства: сдвиг часов и восстановление пропущенных записей', () => {
  const C = new IcuDb('icu-c'); installStampHooks(C);
  beforeEach(async () => { await Promise.all(C.tables.map(t => t.clear())); });

  it('отложенные офлайн-отметки устройства с отстающими часами доходят до двух уже синхронизированных устройств', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const s = fakeServer();
    const ev = (id: string, dev: string) => ({ id, patientDayId: 'd1', kind: 'rx' as const, rowId: 'rx1', slot: 2, time: new Date().toISOString(), value: '1/6 таб', status: 'done' as const, authorInitials: 'ТТ', createdAt: new Date().toISOString(), deviceId: dev });
    vi.setSystemTime(new Date('2026-11-27T00:00:00Z'));
    await C.events.add(ev('offline-c', 'devC'));
    await C.infEvents.add({ id: 'inf-c', patientId: 'p1', patientDayId: 'd1', infusionId: 'i1', kind: 'start', time: new Date().toISOString(), solution: 'тест', additives: '', rate: '1', rateUnit: 'мл/ч', authorInitials: 'ТТ', createdAt: new Date().toISOString(), deviceId: 'devC' });

    vi.setSystemTime(new Date('2026-11-27T03:00:00Z'));
    await A.events.add(ev('a1', 'devA'));
    const a1 = await syncOnce(s.client, null, A);
    await B.events.add(ev('b1', 'devB'));
    const b1 = await syncOnce(s.client, null, B);
    const a2 = await syncOnce(s.client, a1.cursor, A, a1.cursorId);
    expect(await A.events.get('offline-c')).toBeUndefined();

    const c1 = await syncOnce(s.client, null, C);
    const a3 = await syncOnce(s.client, a2.cursor, A, a2.cursorId);
    const b2 = await syncOnce(s.client, b1.cursor, B, b1.cursorId);
    for (const d of [A, B, C]) {
      expect((await d.events.toArray()).map(e => e.id).sort()).toEqual(['a1', 'b1', 'offline-c']);
      expect(await d.infEvents.get('inf-c')).toBeTruthy();
      expect(await countPending(d)).toBe(0);
    }
    expect(c1.failed).toEqual([]); expect(a3.failed).toEqual([]); expect(b2.failed).toEqual([]);
  });

  it('сервер отклонил старую локальную правку, а курсор уже впереди — забираем серверную версию', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const s = fakeServer();
    vi.setSystemTime(new Date('2026-11-27T12:00:00Z'));
    await B.patients.add(mkPatient('p1', 'Серверная', 'devB'));
    await syncOnce(s.client, null, B);
    vi.setSystemTime(new Date('2026-11-27T09:00:00Z'));
    await A.patients.add(mkPatient('p1', 'Локальная', 'devA'));
    const r = await syncOnce(s.client, '2026-11-27T01:00:00.000Z', A);
    expect((await A.patients.get('p1'))!.name).toBe('Серверная');
    expect(r.conflicts).toBe(1);
    expect((await pendingRows(A)).map(p => p.t)).toEqual([]); // журнал конфликта отправлен в том же проходе
    expect((await A.edits.toArray()).some(e => e.oldValue.includes('Локальная'))).toBe(true);
  });

  it('ошибка применения записи не сдвигает курсор за неё; следующий проход забирает запись', async () => {
    const s = fakeServer();
    await B.patients.add(mkPatient('p1', 'Тест', 'devB'));
    await syncOnce(s.client, null, B);
    const spy = vi.spyOn(A.patients, 'put').mockRejectedValue(new Error('временная ошибка IndexedDB'));
    const pages: string[] = [];
    const r1 = await syncOnce(s.client, null, A, null, async c => { pages.push(c); });
    spy.mockRestore();
    expect(r1.failed.length).toBe(1);
    expect(r1.cursor).toBeNull();
    expect(pages).toEqual([]);
    await B.patients.add(mkPatient('p2', 'Тест 2', 'devB'));
    await syncOnce(s.client, null, B);
    s.rows.get('patients:p2')!.server_updated_at = '2026-11-27T02:00:00.000Z';
    const r2 = await syncOnce(s.client, r1.cursor, A, r1.cursorId);
    expect(await A.patients.get('p1')).toBeTruthy();
    expect(r2.failed).toEqual([]);
  });
});
