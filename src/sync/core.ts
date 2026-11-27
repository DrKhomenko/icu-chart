// Логика синхронизации без сети и без базы. Модель: записи только добавляются и сливаются по id; при расхождении побеждает более поздняя правка
// (updatedAt, затем id устройства). Удалений нет ни здесь, ни на сервере.
export const SYNC_TABLES = ['patients', 'days', 'prescriptions', 'events', 'edits', 'normSets', 'refSets', 'outcomes', 'infEvents'] as const;
export type SyncTable = typeof SYNC_TABLES[number];
/** Фото в синхронизацию не входят: тяжёлые, остаются на своём устройстве (переносятся файлом резервной копии). */
export const REMOTE_TABLE = 'icu_records';
export const DEFAULT_SUPABASE_URL = 'https://zaunkcdfafctqmyqmnhv.supabase.co';
/** Публичный (anon) ключ проекта — не секрет; доступ к данным даёт только вход пользователя клиники и RLS. */
export const DEFAULT_ANON_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InphdW5rY2RmYWZjdHFteXFtbmh2Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTU2ODI1MDIsImV4cCI6MjExMTI1ODUwMn0.3QMDxaDqKvyzXlLJRX1CyCoJTLo175IzZim1-0et6iA';

export interface Row { id: string; updatedAt?: string; createdAt?: string; at?: string; deviceId?: string; [k: string]: unknown }
export interface RemoteRow { tbl: SyncTable; id: string; data: Record<string, unknown>; updated_at: string; device_id: string; server_updated_at?: string }

const EPOCH = '1970-01-01T00:00:00.000Z';
/** Время последней правки записи. У записей, созданных до синхронизации, поля updatedAt нет — берём время создания. */
export function stampOf(r: Row): string { return r.updatedAt || r.createdAt || r.at || EPOCH; }
export function stampMs(r: Row): number { const t = Date.parse(stampOf(r)); return Number.isFinite(t) ? t : 0; }
export const isoOf = (s: string): string => { const t = Date.parse(s); return new Date(Number.isFinite(t) ? t : 0).toISOString(); };
export const keyOf = (t: SyncTable, id: string) => `${t}:${id}`;

/** >0: a новее b. Сначала время, при равенстве — id устройства (одинаково на всех устройствах). */
export function compareVersions(a: { ms: number; dev: string }, b: { ms: number; dev: string }): number {
  if (a.ms !== b.ms) return a.ms > b.ms ? 1 : -1;
  return a.dev === b.dev ? 0 : a.dev > b.dev ? 1 : -1;
}
export type MergeDecision = 'insert' | 'apply' | 'conflict' | 'keepLocal' | 'same';
/** Что делать с пришедшей строкой. conflict — локальная неотправленная правка старее серверной: берём серверную, локальную сохраняем в журнале. */
export function decideMerge(local: Row | undefined, remote: { ms: number; dev: string }, sentMs: number | undefined): MergeDecision {
  if (!local) return 'insert';
  const cmp = compareVersions(remote, { ms: stampMs(local), dev: String(local.deviceId ?? '') });
  if (cmp === 0) return 'same';
  if (cmp < 0) return 'keepLocal';
  return sentMs !== stampMs(local) ? 'conflict' : 'apply';
}

export function toRemote(tbl: SyncTable, rec: Row): RemoteRow {
  const data: Record<string, unknown> = { ...rec, updatedAt: stampOf(rec) };
  return { tbl, id: rec.id, data, updated_at: isoOf(stampOf(rec)), device_id: String(rec.deviceId ?? '') };
}
export function fromRemote(r: RemoteRow): Row {
  return { ...(r.data as Row), id: r.id, updatedAt: isoOf(r.updated_at) };
}
export const remoteVersion = (r: RemoteRow) => ({ ms: Date.parse(r.updated_at) || 0, dev: r.device_id ?? '' });

export const cursorBack = (cursor: string | null): string | null => (cursor ? new Date((Date.parse(cursor) || 0) - 120_000).toISOString() : null);

export class SyncHttpError extends Error {
  constructor(public status: number, msg: string, public code = '') { super(msg); }
}
/** Человеческое объяснение ошибки + технический текст, чтобы причина была видна. */
export function describeSyncError(e: unknown): string {
  if (e instanceof SyncHttpError) {
    const raw = `${e.message}${e.status ? ` (HTTP ${e.status})` : ''}`;
    if (/invalid login|invalid_credentials/i.test(e.message) || e.code === 'invalid_credentials') return `Неверная почта или пароль. ${raw}`;
    if (/refresh_token|invalid refresh|session.*(expired|not found)/i.test(e.message) || e.code === 'refresh_token_not_found') return `Вход устарел — войдите заново. ${raw}`;
    if (/invalid api key/i.test(e.message)) return `Неверный публичный ключ проекта (раздел «Адрес проекта и ключ»). ${raw}`;
    if (e.status === 404 || /icu_records|icu_sync_push|PGRST20[25]|42P01|42883|could not find the (table|function)/i.test(e.message)) return `В Supabase не найдены таблицы ОРИТ (icu_) — не применена миграция. ${raw}`;
    if (e.status === 401 || e.status === 403) return `Нет доступа (вход не принят сервером или запрещено правилами доступа). ${raw}`;
    if (e.status >= 500) return `Сервер Supabase временно не отвечает. ${raw}`;
    return raw;
  }
  if (e instanceof TypeError || /failed to fetch|networkerror|load failed/i.test(String((e as Error)?.message))) return 'Нет связи с сервером Supabase — проверьте интернет. Данные сохранены на устройстве и уйдут при следующей синхронизации.';
  return e instanceof Error ? e.message : String(e);
}
/** Ошибка, после которой нужен новый вход (токен недействителен). */
export const needsRelogin = (e: unknown): boolean => e instanceof SyncHttpError && (/refresh_token|invalid refresh|session.*(expired|not found)/i.test(e.message) || e.code === 'refresh_token_not_found' || (e.status === 400 && /refresh/i.test(e.message)));

export function normalizeUrl(u: string): string { return u.trim().replace(/\/+$/, ''); }
export function validSupabaseUrl(u: string): boolean { return /^https:\/\/[^\s/]+$/i.test(normalizeUrl(u)); }
