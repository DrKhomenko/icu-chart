import { getSyncSettings, updateSyncSettings, type SyncSettings } from '../db/syncSettings';
import { db } from '../db/db';
import type { Session } from './client';
import { transports } from './transport';
import { syncOnce, type SyncResult } from './engine';
import { explainSyncError, needsRelogin, normalizeUrl, validServerUrl, ruRecords, serverKeyOf, DEFAULT_ICU_URL, SyncStepError, UserInputError, type Provider } from './core';
import { notifyLocalChange, onLocalChange } from './bus';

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
  if (!s.url?.trim() || (s.provider === 'supabase' && !s.anonKey?.trim())) return 'не указан адрес сервера';
  if (!online) return 'нет сети';
  return null;
}

export interface ServerChoice { provider: Provider; url: string; anonKey: string }

/**
 * Настройки от версии до переезда (нет поля provider): устройство было подключено к Supabase.
 * Основным становится сервер клиники; прежний вход снимается, чтобы показать «Войдите на новый сервер клиники».
 * Данные на устройстве не трогаются; при входе на новый сервер все записи встанут в очередь на отправку.
 */
export async function migrateSyncSettings(d = db): Promise<SyncSettings> {
  const s = await getSyncSettings(d);
  if (s.provider) return s;
  const hadLogin = !!s.refreshToken?.trim();
  const next = await updateSyncSettings(hadLogin
    ? { provider: 'icu', url: DEFAULT_ICU_URL, anonKey: '', refreshToken: '', enabled: true, needsLogin: true, migratedFrom: 'supabase', cursor: null, cursorId: null, serverKey: '', lastError: null, lastErrorTech: null }
    : { provider: 'icu', url: DEFAULT_ICU_URL, anonKey: '', serverKey: '' }, d);
  emit();
  return next;
}

/** Вход пользователем клиники. Пароль не хранится: сохраняется только токен обновления. Остальные настройки не затираются.
 *  Если сервер другой, чем в прошлый раз: курсор забора сбрасывается, все локальные записи ставятся в очередь на отправку. */
export async function syncSignIn(email: string, password: string, choice?: Partial<ServerChoice>): Promise<void> {
  const provider: Provider = choice?.provider ?? 'icu';
  const tr = transports[provider];
  const url = normalizeUrl(choice?.url?.trim() || tr.defaults.url);
  const anonKey = (choice?.anonKey ?? tr.defaults.anonKey).trim();
  if (!validServerUrl(url)) throw new UserInputError('Адрес сервера должен начинаться с https://');
  if (provider === 'supabase' && !anonKey) throw new UserInputError('Для Supabase нужен публичный ключ (anon)');
  const s = await tr.signIn(url, anonKey, email.trim(), password);
  session = s;
  const key = serverKeyOf(provider, url);
  const cur = await getSyncSettings();
  if (cur.serverKey !== key) {
    await db.syncSent.clear();
    await updateSyncSettings({ cursor: null, cursorId: null, lastPushed: 0, lastPulled: 0, lastReceived: 0, lastConflicts: 0, lastFailedCount: 0, lastFailedDetail: null, lastOkAt: null });
  }
  await updateSyncSettings({ provider, url, anonKey, serverKey: key, email: email.trim(), refreshToken: s.refreshToken, enabled: true, needsLogin: false, migratedFrom: null, lastError: null, lastErrorTech: null });
  notifyLocalChange();
  emit();
}
/** Выход: убирает только вход. Данные на устройстве, адрес сервера и почта остаются. */
export async function syncSignOut(): Promise<void> {
  session = null;
  await updateSyncSettings({ refreshToken: '', enabled: false, lastError: null, lastErrorTech: null, needsLogin: false });
  emit();
}

function partialNote(r: SyncResult): string | null {
  if (!r.failed.length) return null;
  const n = r.failed.length;
  const sample = r.failed.slice(0, 3).map(f => `${f.key}: ${f.error}`).join('; ');
  return `Не удалось обработать ${ruRecords(n)} (${r.failed[0].step === 'apply' ? 'применение' : 'отправка'}). ${sample}`;
}

/** Один проход синхронизации. Ошибки не ломают работу листа — попадают в статус с причиной. */
export function runSync(opts: { manual?: boolean } = {}): Promise<SyncResult | null> {
  if (running) return running;
  const p: Promise<SyncResult | null> = (async () => {
    const st = await migrateSyncSettings();
    const provider: Provider = st.provider ?? 'icu';
    const tr = transports[provider];
    const skip = syncSkipReason(st, navigator.onLine);
    if (skip) { if (opts.manual && st.enabled) await updateSyncSettings({ lastError: `Не выполнено: ${skip}`, lastErrorTech: null, lastAttemptAt: new Date().toISOString() }); return null; }
    await updateSyncSettings({ lastAttemptAt: new Date().toISOString() });
    try {
      if (!session || session.expiresAt - Date.now() < 60_000) {
        try {
          session = await tr.refresh(st.url!, st.anonKey ?? '', st.refreshToken!);
        } catch (e) { throw e instanceof SyncStepError ? e : new SyncStepError('refresh', e); }
        await updateSyncSettings({ refreshToken: session.refreshToken });
      }
      const r = await syncOnce(tr.client(st.url!, st.anonKey ?? '', session.accessToken), st.cursor ?? null, db, st.cursorId ?? null);
      const part = partialNote(r);
      await updateSyncSettings({
        cursor: r.cursor, cursorId: r.cursorId,
        lastOkAt: new Date().toISOString(),
        lastError: part, lastErrorTech: part ? r.failed.map(f => `${f.step} ${f.key}: ${f.error}`).join(' · ').slice(0, 400) : null,
        needsLogin: false,
        lastPushed: r.pushed, lastPulled: r.pulled, lastReceived: r.received, lastConflicts: r.conflicts,
        lastFailedCount: r.failed.length, lastFailedDetail: r.failed[0] ? `${r.failed[0].key}: ${r.failed[0].error}` : null,
        localSaveFailed: false,
      });
      await db.kv.put({ key: 'syncTick', value: Date.now() });
      notifyLocalChange();
      return r;
    } catch (e) {
      session = null;
      const x = explainSyncError(e, { online: navigator.onLine, provider });
      await updateSyncSettings({ lastError: x.message, lastErrorTech: x.tech, needsLogin: needsRelogin(e) ? true : undefined, localSaveFailed: false });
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
  void migrateSyncSettings().then(kick, kick);
  return () => { clearInterval(iv); if (timer) clearTimeout(timer); window.removeEventListener('online', kick); document.removeEventListener('visibilitychange', vis); off(); };
}
