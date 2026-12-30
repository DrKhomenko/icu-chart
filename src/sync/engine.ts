import type { Table } from 'dexie';
import { db as defaultDb, markRaw, markRemoteSync, nowIso, uuid, deviceId, type IcuDbType } from '../db/db';
import { SYNC_TABLES, cursorBack, decideMerge, fromRemote, keyOf, normalizeRemote, remoteVersion, stampMs, toRemote, isNetworkError, isStorageError, storageErrorDetail, needsRelogin, SyncHttpError, SyncStepError, type Row, type SyncTable, type RemoteRow } from './core';
import type { SyncClient } from './client';

export interface SyncFail { key: string; error: string; step: 'push' | 'apply' }
export interface SyncResult { pushed: number; pulled: number; received: number; conflicts: number; failed: SyncFail[]; cursor: string | null; cursorId: string | null }
const BATCH = 200, PAGE = 500;
/** Ограничение размера одной пачки отправки (~2 МБ, при серверном лимите 8 МБ), чтобы несколько фото в очереди не упёрлись в 413. */
export const MAX_BATCH_BYTES = 2 * 1024 * 1024;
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

function failOf(key: string, e: unknown, step: 'push' | 'apply'): SyncFail {
  return { key, error: isStorageError(e) ? storageErrorDetail(e) : e instanceof Error ? e.message : String(e), step };
}

function isolatable(e: unknown): boolean {
  if (isNetworkError(e)) return false;
  if (needsRelogin(e)) return false;
  if (e instanceof SyncHttpError && ([401, 403, 408, 429, 502, 503, 504].includes(e.status))) return false;
  return true;
}

function prepare(t: SyncTable, row: Row): { ok: RemoteRow } | { fail: SyncFail } {
  try { return { ok: toRemote(t, row) }; }
  catch (e) { return { fail: failOf(keyOf(t, row?.id ?? '?'), e, 'push') }; }
}

/** Отправить пачку; при ошибке делить пополам, одну плохую запись пометить и не останавливать остальные. */
async function pushIsolating(client: SyncClient, items: { t: SyncTable; row: Row; remote: RemoteRow }[]): Promise<{ rejected: Set<string>; failed: SyncFail[] }> {
  const rejected = new Set<string>();
  const failed: SyncFail[] = [];
  const run = async (chunk: typeof items): Promise<void> => {
    if (!chunk.length) return;
    try {
      for (const k of await client.push(chunk.map(c => c.remote))) rejected.add(k);
    } catch (e) {
      if (chunk.length === 1 || !isolatable(e)) throw e;
      const mid = Math.ceil(chunk.length / 2);
      try { await run(chunk.slice(0, mid)); }
      catch (e1) {
        if (isolatable(e1) && (mid === 1 || chunk.length === 1)) failed.push(failOf(keyOf(chunk[0].t, chunk[0].row.id), e1, 'push'));
        else throw e1;
      }
      try { await run(chunk.slice(mid)); }
      catch (e2) {
        if (isolatable(e2) && chunk.length - mid === 1) failed.push(failOf(keyOf(chunk[mid].t, chunk[mid].row.id), e2, 'push'));
        else throw e2;
      }
    }
  };
  await run(items);
  return { rejected, failed };
}

/** Применить одну строку с сервера внутри уже открытой транзакции синхронизации. Конфликт: локальная версия уходит в журнал правок. */
async function applyRow(d: IcuDbType, r: RemoteRow): Promise<{ pulled: number; conflict: number }> {
  const table = tbl(d, r.tbl);
  const local = await table.get(r.id);
  const sent = (await d.syncSent.get(keyOf(r.tbl, r.id)))?.ms;
  const dec = decideMerge(local, remoteVersion(r), sent);
  let pulled = 0, conflict = 0;
  if (dec === 'insert' || dec === 'apply' || dec === 'conflict') {
    await table.put(fromRemote(r));
    if (dec === 'conflict') {
      conflict = 1;
      const at = nowIso();
      await tbl(d, 'edits').put({ id: uuid(), entity: r.tbl, entityId: r.id, patientDayId: String((local as Row).patientDayId ?? ''), field: '*', oldValue: JSON.stringify(local), newValue: JSON.stringify(r.data),
        authorInitials: 'синхронизация', at, deviceId: deviceId(), updatedAt: at, reason: 'Конфликт: на другом устройстве правка позже — взята она, локальная версия сохранена здесь' } as Row);
    }
    pulled = 1;
  }
  if (dec !== 'keepLocal') await d.syncSent.put({ key: keyOf(r.tbl, r.id), ms: Date.parse(r.updated_at) || 0 });
  else if (local && sent === stampMs(local)) await d.syncSent.delete(keyOf(r.tbl, r.id)); // на сервере старая версия — отправить локальную повторно
  return { pulled, conflict };
}

/** Один проход: отправить всё неотправленное, затем забрать новое с сервера. Ничего не удаляется. Одна плохая запись не блокирует остальные. */
export async function syncOnce(client: SyncClient, cursor: string | null, d: IcuDbType = defaultDb, cursorId: string | null = null, onPage?: (cursor: string, cursorId: string | null) => Promise<void>): Promise<SyncResult> {
  let pushed = 0, pulled = 0, received = 0, conflicts = 0;
  const failed: SyncFail[] = [];
  const pending = await pendingRows(d);
  const allReady: { t: SyncTable; row: Row; remote: RemoteRow; bytes: number }[] = [];
  for (const c of pending) {
    const p = prepare(c.t, c.row);
    if ('fail' in p) failed.push(p.fail);
    else allReady.push({ ...c, remote: p.ok, bytes: JSON.stringify(p.ok).length });
  }
  const batches: typeof allReady[] = [];
  let curBatch: typeof allReady = [], curBytes = 0;
  for (const item of allReady) {
    if (curBatch.length && (curBatch.length >= BATCH || curBytes + item.bytes > MAX_BATCH_BYTES)) {
      batches.push(curBatch); curBatch = []; curBytes = 0;
    }
    curBatch.push(item); curBytes += item.bytes;
  }
  if (curBatch.length) batches.push(curBatch);
  let anyRejected = false;
  for (const ready of batches) {
    let rejected = new Set<string>();
    try {
      const r = await pushIsolating(client, ready);
      rejected = r.rejected;
      if (rejected.size) anyRejected = true;
      failed.push(...r.failed);
    } catch (e) {
      throw e instanceof SyncStepError || e instanceof SyncHttpError ? e : new SyncStepError('push', e);
    }
    const failedKeys = new Set(failed.filter(f => f.step === 'push').map(f => f.key));
    const ok = ready.filter(c => !rejected.has(keyOf(c.t, c.row.id)) && !failedKeys.has(keyOf(c.t, c.row.id)));
    // Отметка хранит именно отправленное время правки: если запись изменилась во время отправки, она останется в очереди.
    if (ok.length) await d.syncSent.bulkPut(ok.map(c => ({ key: keyOf(c.t, c.row.id), ms: stampMs(c.row) })));
    pushed += ok.length;
  }
  let newest = cursor;
  let newestId = cursorId;
  // Отклонённая отправка: серверная версия новее и могла остаться позади курсора — забираем всё заново.
  let since = anyRejected ? null : cursorBack(cursor);
  let afterId: string | null = null; // после отступа на 120 с идём по времени, без id
  let held = false;
  for (;;) {
    let rows: RemoteRow[];
    try { rows = await client.pull({ since, limit: PAGE, afterId }); }
    catch (e) { throw e instanceof SyncStepError || e instanceof SyncHttpError ? e : new SyncStepError('pull', e); }
    if (!rows.length) break;
    received += rows.length;
    // Вся страница — одна транзакция (быстро на iPad); если она не прошла, та же страница по одной записи, чтобы одна плохая запись не блокировала остальные.
    const failedBefore = failed.length;
    const good: RemoteRow[] = [];
    for (const raw of rows) {
      const r = normalizeRemote(raw);
      if (r) good.push(r);
      else failed.push(failOf(String((raw as RemoteRow)?.tbl ?? '?') + ':' + String((raw as RemoteRow)?.id ?? '?'), new Error('запись с сервера пропущена: неизвестная таблица или нет id'), 'apply'));
    }
    const applyTx = (list: RemoteRow[]) => d.transaction('rw', [...SYNC_TABLES.map(t => tbl(d, t)), d.syncSent], async () => {
      markRaw();
      markRemoteSync();
      let p = 0, c = 0;
      for (const r of list) { const x = await applyRow(d, r); p += x.pulled; c += x.conflict; }
      return { p, c };
    });
    try { const x = await applyTx(good); pulled += x.p; conflicts += x.c; }
    catch {
      for (const r of good) {
        try { const x = await applyTx([r]); pulled += x.p; conflicts += x.c; }
        catch (e) { failed.push(failOf(keyOf(r.tbl, r.id), e, 'apply')); }
      }
    }
    const last = rows[rows.length - 1];
    const lastAt = last.server_updated_at ?? null;
    // Непрочитанная запись должна прийти снова при следующей синхронизации.
    if (failed.length > failedBefore) held = true;
    if (!held && lastAt && (!newest || Date.parse(lastAt) >= Date.parse(newest))) { newest = lastAt; newestId = last.id ?? newestId; await onPage?.(newest, newestId ?? null); }
    if (rows.length < PAGE || !lastAt || (lastAt === since && last.id === afterId)) break;
    since = lastAt;
    afterId = last.id ?? null;
  }
  return { pushed, pulled, received, conflicts, failed, cursor: newest, cursorId: newestId ?? null };
}
