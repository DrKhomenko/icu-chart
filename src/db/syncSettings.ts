import { db } from './db';

export interface SyncSettings {
  url?: string; anonKey?: string; email?: string; refreshToken?: string; enabled?: boolean;
  /** Курсор забора: «server_updated_at» последней полученной строки. */
  cursor?: string | null;
  lastOkAt?: string | null; lastAttemptAt?: string | null; lastError?: string | null; needsLogin?: boolean;
  lastPushed?: number; lastPulled?: number; lastConflicts?: number;
}
const KEY = 'sync';
export async function getSyncSettings(d = db): Promise<SyncSettings> {
  return ((await d.kv.get(KEY))?.value as SyncSettings | undefined) ?? {};
}
/** Сохранение СЛИЯНИЕМ: поля, которых нет в patch (или они undefined), остаются как были. Очистить поле можно только явным null/''. Читает и пишет в одной транзакции. */
export async function updateSyncSettings(patch: Partial<SyncSettings>, d = db): Promise<SyncSettings> {
  return d.transaction('rw', d.kv, async () => {
    const cur = ((await d.kv.get(KEY))?.value as SyncSettings | undefined) ?? {};
    const next: SyncSettings = { ...cur };
    for (const [k, v] of Object.entries(patch)) if (v !== undefined) (next as Record<string, unknown>)[k] = v;
    await d.kv.put({ key: KEY, value: next });
    return next;
  });
}
