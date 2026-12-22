import { getSyncSettings, updateSyncSettings, type SyncSettings } from '../db/syncSettings';
import { db } from '../db/db';
import type { Session } from './client';
import { transport } from './transport';
import { syncOnce, type SyncResult } from './engine';
import { explainSyncError, needsRelogin, normalizeUrl, validServerUrl, ruRecords, serverKeyOf, DEFAULT_ICU_URL, SyncStepError, UserInputError } from './core';
import { notifyLocalChange, onLocalChange } from './bus';
import { ensureCoursesForActiveDays } from '../db/courseApply';
import { clockIso, syncClockFromHeader } from '../core/clock';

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
  if (!s.url?.trim()) return 'не указан адрес сервера';
  if (!online) return 'нет сети';
  return null;
}

export interface ServerChoice { url: string }

/**
 * Настройки со старого сервера (нет поля provider или выбран запасной вариант): переводим на сервер клиники.
 * Прежний вход снимается, чтобы показать «Войдите на новый сервер клиники».
 * Локальные записи и очередь отправки не трогаются; при входе на сервер клиники все записи уйдут заново.
 */
export async function migrateSyncSettings(d = db): Promise<SyncSettings> {
  const s = await getSyncSettings(d);
  if (s.provider === 'icu') return s;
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
  const url = normalizeUrl(choice?.url?.trim() || transport.defaults.url);
  if (!validServerUrl(url)) throw new UserInputError('Адрес сервера должен начинаться с https://');
  const s = await transport.signIn(url, email.trim(), password);
  session = s;
  const key = serverKeyOf('icu', url);
  const cur = await getSyncSettings();
  if (cur.serverKey !== key) {
    await db.syncSent.clear();
    await updateSyncSettings({ cursor: null, cursorId: null, lastPushed: 0, lastPulled: 0, lastReceived: 0, lastConflicts: 0, lastFailedCount: 0, lastFailedDetail: null, lastOkAt: null });
  }
  await updateSyncSettings({ provider: 'icu', url, anonKey: '', serverKey: key, email: email.trim(), refreshToken: s.refreshToken, enabled: true, needsLogin: false, migratedFrom: null, lastError: null, lastErrorTech: null });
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
    const skip = syncSkipReason(st, navigator.onLine);
    if (skip) { if (opts.manual && st.enabled) await updateSyncSettings({ lastError: `Не выполнено: ${skip}`, lastErrorTech: null, lastAttemptAt: clockIso() }); return null; }
    await updateSyncSettings({ lastAttemptAt: clockIso() });
    try {
      if (!session || session.expiresAt - Date.now() < 60_000) {
        try {
          session = await transport.refresh(st.url!, st.refreshToken!);
        } catch (e) { throw e instanceof SyncStepError ? e : new SyncStepError('refresh', e); }
        await updateSyncSettings({ refreshToken: session.refreshToken });
      }
      // Курсор сохраняется после каждой страницы: оборванная загрузка продолжится с места, а не с начала.
      const r = await syncOnce(transport.client(st.url!, session.accessToken), st.cursor ?? null, db, st.cursorId ?? null,
        (cursor, cursorId) => updateSyncSettings({ cursor, cursorId }).then(() => undefined));
      const part = partialNote(r);
      await updateSyncSettings({
        cursor: r.cursor, cursorId: r.cursorId,
        lastOkAt: clockIso(),
        lastError: part, lastErrorTech: part ? r.failed.map(f => `${f.step} ${f.key}: ${f.error}`).join(' · ').slice(0, 400) : null,
        needsLogin: false,
        lastPushed: r.pushed, lastPulled: r.pulled, lastReceived: r.received, lastConflicts: r.conflicts,
        lastFailedCount: r.failed.length, lastFailedDetail: r.failed[0] ? `${r.failed[0].key}: ${r.failed[0].error}` : null,
        localSaveFailed: false,
      });
      if (r.pulled > 0) await ensureCoursesForActiveDays();
      // Экран обновляется по syncTick. notifyLocalChange здесь не зовём: он означает «локальная правка» и запускал бы новую синхронизацию через 8 с — бесконечный цикл pull.
      await db.kv.put({ key: 'syncTick', value: Date.now() });
      return r;
    } catch (e) {
      session = null;
      const x = explainSyncError(e, { online: navigator.onLine, provider: 'icu' });
      await updateSyncSettings({ lastError: x.message, lastErrorTech: x.tech, needsLogin: needsRelogin(e) ? true : undefined, localSaveFailed: false });
      return null;
    }
  })().finally(() => { running = null; emit(); });
  running = p;
  emit();
  return p;
}

/** Автосинхронизация: при запуске, раз в 15 секунд, при возвращении сети и на экран, и через 8 секунд после правки. Вернуть функцию остановки. */
export function startAutoSync(): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const kick = () => { void runSync(); };
  const later = () => { if (timer) clearTimeout(timer); timer = setTimeout(kick, 8000); };
  const iv = setInterval(kick, 15_000);
  const vis = () => { if (document.visibilityState === 'visible') kick(); };
  window.addEventListener('online', kick);
  document.addEventListener('visibilitychange', vis);
  const off = onLocalChange(later);
  if (typeof fetch === 'function' && typeof location !== 'undefined') void fetch(location.href, { method: 'HEAD', cache: 'no-store' }).then(r => syncClockFromHeader(r.headers.get('date'))).catch(() => {});
  void migrateSyncSettings().then(kick, kick);
  return () => { clearInterval(iv); if (timer) clearTimeout(timer); window.removeEventListener('online', kick); document.removeEventListener('visibilitychange', vis); off(); };
}

/** Для уведомлений: адрес сервера и свежий токен входа (null — синхронизация не настроена или вход не удался). */
export async function syncAuthForPush(): Promise<{ url: string; token: string } | { url: string; token: null; reason: string }> {
  const st = await migrateSyncSettings();
  const url = st.url?.trim() || DEFAULT_ICU_URL;
  if (!st.enabled || !st.refreshToken?.trim()) return { url, token: null, reason: 'Сначала войдите на сервер клиники: Настройки → Синхронизация' };
  try {
    if (!session || session.expiresAt - Date.now() < 60_000) {
      session = await transport.refresh(url, st.refreshToken);
      await updateSyncSettings({ refreshToken: session.refreshToken });
    }
    return { url, token: session.accessToken };
  } catch { return { url, token: null, reason: 'Не удалось войти на сервер клиники — проверьте сеть и вход в синхронизации' }; }
}
