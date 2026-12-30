import 'fake-indexeddb/auto';
import { resetClockOffsetForTest } from '../core/clock';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { IcuDb } from '../db/db';
import { pendingRows, syncOnce } from './engine';
import { icuClient, type SyncClient } from './client';
import { decideMerge, normalizeRemote, remoteVersion, toRemote } from './core';

// Настоящий сервер icu-sync 1.5.2 (7b98205) в памяти, вымышленные данные.
import { pathToFileURL, fileURLToPath } from 'node:url';
import path from 'node:path';
// ICU_SYNC_SERVER — каталог репозитория icu-sync; по умолчанию соседний с репозиторием Листа ОРИТ.
const serverDir = process.env.ICU_SYNC_SERVER
  ? path.resolve(process.env.ICU_SYNC_SERVER)
  : fileURLToPath(new URL('../../../../icu-sync-server/', import.meta.url));
const SRV = pathToFileURL(path.join(serverDir, 'src')).href + '/';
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

describe('icu-sync 1.5.2: rejected, правка во время pull и перезагрузка', () => {
  async function setup(name: string) {
    now = NOW + 400000;
    const d = new IcuDb(name);
    const id = name;
    const t = at(400000 + 2 * H);
    await putRx(d, id, t);
    const win = store.push([{ tbl: 'prescriptions', id, data: { id, value: 'Победившая правка', deviceId: 'other' }, updated_at: at(400000 + 2 * H + 1000), device_id: 'other' }]);
    expect(win.results[0]).toMatchObject({ status: 'stored', effective_updated_at: at(400000) });
    const client = icuClient(base, 'test');
    const statuses: string[] = [];
    const tracked: SyncClient = {
      push: async rows => {
        const r = await client.push(rows);
        for (const x of r.results ?? []) if (x.id === id) statuses.push(x.status + ' ' + x.effective_updated_at);
        return r;
      },
      pull: o => client.pull(o),
    };
    return { d, id, t, key: 'prescriptions:' + id, tracked, statuses };
  }

  it('rejected: две правки получили одно серверное время — проигравший берёт серверную версию и сохраняет свою в истории', async () => {
    const { d, id, key, tracked, statuses } = await setup('rejected-icu');
    // Курсор уже после записи победителя: обычный pull её не вернёт.
    let checked = false;
    const client: SyncClient = {
      push: tracked.push,
      pull: async o => {
        if (!checked) {
          checked = true;
          expect(await val(d, id)).toMatchObject({ value: 'A', serverWins: true });
          expect((await pendingRows(d)).map(p => p.row.id)).toContain(id);
        }
        return tracked.pull(o);
      },
    };
    const res = await syncOnce(client, at(400000 + 10 * H), d);
    const serverRow = store.pull({ limit: 1000 }).find((r: any) => r.id === id);
    expect(statuses).toEqual(['rejected ' + at(400000)]);
    expect(await val(d, id)).toMatchObject({ value: 'Победившая правка', deviceId: serverRow.device_id, updatedAt: serverRow.updated_at });
    expect((await d.syncSent.get(key))?.ms).toBe(Date.parse(serverRow.updated_at));
    expect(res.conflicts).toBe(1);
    const history = (await d.edits.toArray() as any[]).filter(e => e.entityId === id);
    expect(history).toHaveLength(1);
    expect(JSON.parse(history[0].oldValue).value).toBe('A');
    const outgoing = toRemote('edits', history[0]);
    const saved = JSON.parse(String(outgoing.data.oldValue));
    expect(saved).toMatchObject({ id, value: 'A' });
    for (const k of ['serverUpdatedAt', 'serverSeenAt', 'serverWins']) expect(saved).not.toHaveProperty(k);
  });

  it('правка во время pull, между получением и применением, не затирается serverWins', async () => {
    const { d, id, tracked } = await setup('pull-edit-icu');
    let edited = false;
    const client: SyncClient = {
      push: tracked.push,
      pull: async o => {
        const rows = await tracked.pull(o);
        if (!edited && rows.some(r => r.id === id)) {
          edited = true;
          expect(await val(d, id)).toMatchObject({ serverWins: true });
          await d.prescriptions.update(id, { value: 'правка во время pull', updatedAt: at(400000 + 3 * H) } as never);
        }
        return rows;
      },
    };
    await syncOnce(client, null, d);
    expect(edited).toBe(true);
    expect(await val(d, id)).toMatchObject({ value: 'правка во время pull' });
    expect((await pendingRows(d)).map(p => p.row.id)).toContain(id);
    expect((await d.edits.toArray() as any[]).filter(e => e.entityId === id)).toHaveLength(0);
    await syncOnce(tracked, null, d);
    expect(store.pull({ limit: 1000 }).find((r: any) => r.id === id).data.value).toBe('правка во время pull');
    expect(await val(d, id)).toMatchObject({ value: 'правка во время pull' });
    expect((await pendingRows(d)).map(p => p.row.id)).not.toContain(id);
  });

  it('перезагрузка посреди очереди: после повторного открытия базы serverWins сохранён и срабатывает', async () => {
    const name = 'reload-icu';
    const { d, id, t, tracked } = await setup(name);
    await expect(syncOnce({ push: tracked.push, pull: async () => { throw new TypeError('Failed to fetch'); } }, null, d)).rejects.toThrow();
    d.close();

    const reopened = new IcuDb(name);
    await reopened.open();
    const local = await val(reopened, id);
    expect(local).toMatchObject({ value: 'A', updatedAt: t, serverWins: true });
    expect((await pendingRows(reopened)).map(p => p.row.id)).toContain(id);
    const serverRow = normalizeRemote(store.pull({ limit: 1000 }).find((r: any) => r.id === id))!;
    // Сохранённая отметка сама приводит к применению серверной версии.
    expect(decideMerge(local, remoteVersion(serverRow), undefined)).toBe('conflict');
    await syncOnce(tracked, null, reopened);
    expect(await val(reopened, id)).toMatchObject({ value: 'Победившая правка', deviceId: 'other', serverWins: false });
    expect((await pendingRows(reopened)).map(p => p.row.id)).not.toContain(id);
    expect((await reopened.edits.toArray() as any[]).filter(e => e.entityId === id)).toHaveLength(1);
    reopened.close();
  });
});

it('журнал конфликта при часах +2 ч не отправляется повторно после эха сервера', async () => {
  now = NOW + 900000;
  const d = new IcuDb('skew-icu-conflict-echo');
  const id = 'skew-conflict-echo';
  try {
    resetClockOffsetForTest(2 * H);
    store.push([{ tbl: 'prescriptions', id, data: { id, value: 'Победившая правка', deviceId: 'other' }, updated_at: at(900000), device_id: 'other' }]);
    await putRx(d, id, at(900000 - 1000));
    const client = icuClient(base, 'test');
    const logs: string[] = [];
    const tracked: SyncClient = {
      push: async rows => {
        const r = await client.push(rows);
        resetClockOffsetForTest(2 * H); // часы устройства по-прежнему на 2 часа впереди
        for (const x of r.results ?? []) if (x.tbl === 'edits') logs.push(x.status);
        return r;
      },
      pull: async o => {
        const r = await client.pull(o);
        resetClockOffsetForTest(2 * H);
        return r;
      },
    };
    let cur = await syncOnce(tracked, null, d);
    expect(cur.conflicts).toBe(1);
    expect(logs).toEqual(['stored']);
    const local = (await d.edits.toArray() as any[]).filter(e => e.entityId === id);
    expect(local).toHaveLength(1);
    expect(local[0].updatedAt).toBe(at(900000 + 2 * H));
    expect(await pendingRows(d)).toEqual([]);
    for (let i = 0; i < 2; i++) {
      now += 1000;
      cur = await syncOnce(tracked, cur.cursor, d, cur.cursorId);
      expect(await pendingRows(d)).toEqual([]);
    }
    expect(logs).toEqual(['stored']);
    expect((await d.edits.toArray() as any[]).filter(e => e.entityId === id)).toHaveLength(1);
    expect(store.pull({ limit: 1000 }).filter((r: any) => r.tbl === 'edits' && r.id === local[0].id)).toHaveLength(1);
  } finally {
    resetClockOffsetForTest();
    d.close();
  }
});
