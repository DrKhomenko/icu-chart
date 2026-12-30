import 'fake-indexeddb/auto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { IcuDb } from '../db/db';
import { syncOnce } from './engine';
import { icuClient, type SyncClient } from './client';
import { toRemote } from './core';

// Настоящий сервер icu-sync 1.5.2 (7b98205) в памяти, вымышленные данные.
const SRV = '/workspace/icu-sync-server/src/';
const NOW = Date.parse('2026-12-30T18:00:00.000Z'), H = 3600000;
const at = (ms: number) => new Date(NOW + ms).toISOString();
let now = NOW;
let store: any, server: any, base = '';
beforeAll(async () => {
  vi.spyOn(Date, 'now').mockImplementation(() => now);
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  const { openStore } = await import(SRV + 'db.js');
  const { createApp } = await import(SRV + 'app.js');
  store = openStore(':memory:');
  server = createApp({ store, auth: { checkAccess: () => true }, limiter: null, log: () => {} });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  base = 'http://127.0.0.1:' + server.address().port;
});
afterAll(() => { server.closeAllConnections(); server.close(); store.close(); vi.restoreAllMocks(); });

async function putRx(d: IcuDb, id: string, updatedAt: string, value = 'A') {
  await d.prescriptions.put({ id, value, updatedAt, createdAt: updatedAt, deviceId: 'ipad' } as never);
}
const val = async (d: IcuDb, id: string) => ((await d.prescriptions.get(id)) as any);

describe('icu-sync 1.5.2: ответ push с results', () => {
  it('сценарий Тестировщика: A из будущего, затем B с другого устройства, 10 повторов A — на iPad B', async () => {
    now = NOW;
    const d = new IcuDb('skew-icu-1');
    await putRx(d, 'rx-skew-1', at(2 * H));
    const client = icuClient(base, 'test');
    let cur = await syncOnce(client, null, d);
    now = NOW + 1000;
    store.push([{ tbl: 'prescriptions', id: 'rx-skew-1', data: { id: 'rx-skew-1', value: 'B' }, updated_at: at(1000), device_id: 'other' }]);
    for (let i = 0; i < 10; i++) {
      now = NOW + 2000 + i * 1000;
      await d.syncSent.delete('prescriptions:rx-skew-1');
      cur = await syncOnce(client, cur.cursor, d, cur.cursorId);
    }
    expect((await val(d, 'rx-skew-1')).value).toBe('B');
  });

  it('stored со сдвигом: исходное updatedAt остаётся, серверное время хранится отдельно, повтор уходит с исходным временем', async () => {
    now = NOW + 100000;
    const d = new IcuDb('skew-icu-2');
    const t = at(100000 + 2 * H);
    await putRx(d, 'rx-skew-2', t);
    const client = icuClient(base, 'test');
    const sent: string[] = [];
    const spy: SyncClient = { push: rows => { sent.push(...rows.map(r => r.updated_at)); return client.push(rows); }, pull: o => client.pull(o) };
    let cur = await syncOnce(spy, null, d);
    let local = await val(d, 'rx-skew-2');
    expect(local.updatedAt).toBe(t);
    expect(local.serverUpdatedAt).toBe(at(100000));
    await d.syncSent.delete('prescriptions:rx-skew-2');
    await syncOnce(spy, cur.cursor, d, cur.cursorId);
    expect(sent).toEqual([t, t]);
    expect((await val(d, 'rx-skew-2')).updatedAt).toBe(t);
  });

  it('свежая локальная правка после отправки не теряется при повторе с другой записью', async () => {
    now = NOW + 200000;
    const d = new IcuDb('skew-icu-3');
    await putRx(d, 'rx-skew-3', at(200000 + 2 * H));
    const client = icuClient(base, 'test');
    await syncOnce(client, null, d);
    now = NOW + 201000;
    store.push([{ tbl: 'prescriptions', id: 'rx-skew-3', data: { id: 'rx-skew-3', value: 'B' }, updated_at: at(201000), device_id: 'other' }]);
    const slow: SyncClient = { push: async rows => { const r = await client.push(rows); await d.prescriptions.update('rx-skew-3', { value: 'свежая правка', updatedAt: at(200000 + 3 * H) } as never); return r; }, pull: o => client.pull(o) };
    await d.syncSent.delete('prescriptions:rx-skew-3');
    await syncOnce(slow, null, d);
    expect((await val(d, 'rx-skew-3')).value).toBe('свежая правка');
  });

  it('старый сервер 1.5.1 без results: поведение прежнее', async () => {
    const d = new IcuDb('skew-icu-4');
    await putRx(d, 'rx-skew-4', at(0));
    const old: SyncClient = { push: async () => [], pull: async () => [] };
    await syncOnce(old, null, d);
    const local = await val(d, 'rx-skew-4');
    expect(local.serverUpdatedAt).toBeUndefined();
    expect(await d.syncSent.get('prescriptions:rx-skew-4')).toBeTruthy();
    expect(toRemote('prescriptions', local).data.serverUpdatedAt).toBeUndefined();
  });
});
