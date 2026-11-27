import { getSyncSettings, updateSyncSettings, type SyncSettings } from '../db/syncSettings';
import { httpClient, refreshSession, signIn, type Session } from './client';
import { syncOnce, type SyncResult } from './engine';
import { describeSyncError, needsRelogin, normalizeUrl, validSupabaseUrl, DEFAULT_ANON_KEY, DEFAULT_SUPABASE_URL } from './core';
import { onLocalChange } from './bus';

let session: Session | null = null;
let running: Promise<SyncResult | null> | null = null;
const listeners = new Set<() => void>();
export const onSyncChange = (f: () => void) => { listeners.add(f); return () => { listeners.delete(f); }; };
const emit = () => listeners.forEach(f => f());
export const isSyncRunning = () => running !== null;

/** Почему синхронизация сейчас не пойдёт (null — можно). */
export function syncSkipReason(s: SyncSettings, online: boolean): string | null {
  if (!s.enabled) return 'синхронизация выключена';
  if (!s.refreshToken?.trim()) return 'нет входа — войдите почтой и паролем';
  if (!s.url?.trim() || !s.anonKey?.trim()) return 'не указан адрес проекта';
  if (!online) return 'нет сети';
  return null;
}

/** Вход пользователем клиники. Пароль не хранится: сохраняется только токен обновления. Остальные настройки не затираются. */
export async function syncSignIn(email: string, password: string, url = DEFAULT_SUPABASE_URL, anonKey = DEFAULT_ANON_KEY): Promise<void> {
  if (!validSupabaseUrl(url)) throw new Error('Адрес проекта должен начинаться с https://');
  const s = await signIn(url, anonKey, email.trim(), password);
  session = s;
  await updateSyncSettings({ url: normalizeUrl(url), anonKey: anonKey.trim(), email: email.trim(), refreshToken: s.refreshToken, enabled: true, needsLogin: false, lastError: null });
  emit();
}
/** Выход: убирает только вход. Данные на устройстве, адрес проекта и почта остаются. */
export async function syncSignOut(): Promise<void> {
  session = null;
  await updateSyncSettings({ refreshToken: '', enabled: false, lastError: null, needsLogin: false });
  emit();
}

/** Один проход синхронизации. Ошибки не ломают работу листа — попадают в статус с причиной. */
export function runSync(opts: { manual?: boolean } = {}): Promise<SyncResult | null> {
  if (running) return running;
  const p: Promise<SyncResult | null> = (async () => {
    const st = await getSyncSettings();
    const skip = syncSkipReason(st, navigator.onLine);
    if (skip) { if (opts.manual && st.enabled) await updateSyncSettings({ lastError: `Не выполнено: ${skip}`, lastAttemptAt: new Date().toISOString() }); return null; }
    await updateSyncSettings({ lastAttemptAt: new Date().toISOString() });
    try {
      if (!session || session.expiresAt - Date.now() < 60_000) {
        session = await refreshSession(st.url!, st.anonKey!, st.refreshToken!);
        await updateSyncSettings({ refreshToken: session.refreshToken });
      }
      const r = await syncOnce(httpClient(st.url!, st.anonKey!, session.accessToken), st.cursor ?? null);
      await updateSyncSettings({ cursor: r.cursor, lastOkAt: new Date().toISOString(), lastError: null, needsLogin: false, lastPushed: r.pushed, lastPulled: r.pulled, lastConflicts: r.conflicts });
      return r;
    } catch (e) {
      session = null;
      await updateSyncSettings({ lastError: describeSyncError(e), needsLogin: needsRelogin(e) ? true : undefined });
      return null;
    }
  })().finally(() => { running = null; emit(); });
  running = p;
  emit();
  return p;
}

/** Автосинхронизация: при запуске, раз в 2 минуты, при возвращении сети и на экран, и через 8 секунд после правки. Вернуть функцию остановки. */
export function startAutoSync(): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const kick = () => { void runSync(); };
  const later = () => { if (timer) clearTimeout(timer); timer = setTimeout(kick, 8000); };
  const iv = setInterval(kick, 120_000);
  const vis = () => { if (document.visibilityState === 'visible') kick(); };
  window.addEventListener('online', kick);
  document.addEventListener('visibilitychange', vis);
  const off = onLocalChange(later);
  kick();
  return () => { clearInterval(iv); if (timer) clearTimeout(timer); window.removeEventListener('online', kick); document.removeEventListener('visibilitychange', vis); off(); };
}
