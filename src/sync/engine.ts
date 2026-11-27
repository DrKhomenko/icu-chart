import type { Table } from 'dexie';
import { db as defaultDb, markRaw, nowIso, uuid, deviceId, type IcuDbType } from '../db/db';
import { SYNC_TABLES, cursorBack, decideMerge, fromRemote, keyOf, remoteVersion, stampMs, toRemote, type Row, type SyncTable } from './core';
import type { SyncClient } from './client';

export interface SyncResult { pushed: number; pulled: number; conflicts: number; cursor: string | null }
const BATCH = 200, PAGE = 500;
const tbl = (d: IcuDbType, t: SyncTable) => (d as unknown as Record<string, Table<Row, string>>)[t];

async function sentMap(d: IcuDbType): Promise<Map<string, number>> {
  return new Map((await d.syncSent.toArray()).map(r => [r.key, r.ms]));
}
/** Записи, которых ещё нет на сервере или которые правились после отправки. */
export async function pendingRows(d: IcuDbType = defaultDb): Promise<{ t: SyncTable; row: Row }[]> {
  const sent = await sentMap(d);
  const out: { t: SyncTable; row: Row }[] = [];
  for (const t of SYNC_TABLES) for (const row of await tbl(d, t).toArray()) if (sent.get(keyOf(t, row.id)) !== stampMs(row)) out.push({ t, row });
  return out;
}
export async function countPending(d: IcuDbType = defaultDb): Promise<number> { return (await pendingRows(d)).length; }

/** Один проход: отправить всё неотправленное, затем забрать новое с сервера. Ничего не удаляется. */
export async function syncOnce(client: SyncClient, cursor: string | null, d: IcuDbType = defaultDb): Promise<SyncResult> {
  let pushed = 0, pulled = 0, conflicts = 0;
  const pending = await pendingRows(d);
  for (let i = 0; i < pending.length; i += BATCH) {
    const chunk = pending.slice(i, i + BATCH);
    const rejected = new Set(await client.push(chunk.map(c => toRemote(c.t, c.row))));
    // Отметка хранит именно отправленное время правки: если запись изменилась во время отправки, она останется в очереди.
    await d.syncSent.bulkPut(chunk.filter(c => !rejected.has(keyOf(c.t, c.row.id))).map(c => ({ key: keyOf(c.t, c.row.id), ms: stampMs(c.row) })));
    pushed += chunk.filter(c => !rejected.has(keyOf(c.t, c.row.id))).length;
  }
  let newest = cursor;
  let since = cursorBack(cursor);
  for (;;) {
    const rows = await client.pull(since, PAGE);
    if (!rows.length) break;
    await d.transaction('rw', [...SYNC_TABLES.map(t => tbl(d, t)), d.syncSent], async () => {
      markRaw();
      for (const r of rows) {
        if (!(SYNC_TABLES as readonly string[]).includes(r.tbl)) continue;
        const table = tbl(d, r.tbl);
        const local = await table.get(r.id);
        const sent = (await d.syncSent.get(keyOf(r.tbl, r.id)))?.ms;
        const dec = decideMerge(local, remoteVersion(r), sent);
        const remote = fromRemote(r);
        if (dec === 'insert' || dec === 'apply' || dec === 'conflict') {
          await table.put(remote);
          if (dec === 'conflict') {
            conflicts++;
            const at = nowIso();
            await tbl(d, 'edits').put({ id: uuid(), entity: r.tbl, entityId: r.id, patientDayId: String((local as Row).patientDayId ?? ''), field: '*', oldValue: JSON.stringify(local), newValue: JSON.stringify(r.data),
              authorInitials: 'синхронизация', at, deviceId: deviceId(), updatedAt: at, reason: 'Конфликт: на другом устройстве правка позже — взята она, локальная версия сохранена здесь' } as Row);
          }
          pulled++;
        }
        if (dec !== 'keepLocal') await d.syncSent.put({ key: keyOf(r.tbl, r.id), ms: Date.parse(r.updated_at) || 0 });
      }
    });
    const last = rows[rows.length - 1].server_updated_at ?? null;
    if (last && (!newest || Date.parse(last) >= Date.parse(newest))) newest = last;
    if (rows.length < PAGE || !last || last === since) break;
    since = last;
  }
  return { pushed, pulled, conflicts, cursor: newest };
}
