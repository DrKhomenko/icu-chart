import { getSyncSettings, updateSyncSettings, type SyncSettings } from '../db/syncSettings';
import { db } from '../db/db';
import type { Session, SyncClient } from './client';
import { transport } from './transport';
import { syncOnce, type SyncResult } from './engine';
import { explainSyncError, needsRelogin, normalizeUrl, validServerUrl, ruRecords, serverKeyOf, DEFAULT_ICU_URL, SyncStepError, UserInputError, SyncHttpError } from './core';
import { notifyLocalChange, onLocalChange, setUnsavedSyncError } from './bus';
import { isStorageError } from './core';
import { reportStorageError } from '../db/db';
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
  try {
    session = s;
    const key = serverKeyOf('icu', url);
    const cur = await getSyncSettings();
    if (cur.serverKey !== key) {
      await db.syncSent.clear();
      await updateSyncSettings({ cursor: null, cursorId: null, lastPushed: 0, lastPulled: 0, lastReceived: 0, lastConflicts: 0, lastFailedCount: 0, lastFailedDetail: null, lastOkAt: null });
    }
    await updateSyncSettings({ provider: 'icu', url, anonKey: '', serverKey: key, email: email.trim(), refreshToken: s.refreshToken, enabled: true, needsLogin: false, migratedFrom: null, lastError: null, lastErrorTech: null });
    setUnsavedSyncError(null);
    notifyLocalChange();
    emit();
  } catch (e) {
    if (typeof e === 'object' && e !== null) localSignInErrors.add(e);
    rememberSyncError(e);
    emit();
    throw e;
  }
}
/** Выход: убирает только вход. Данные на устройстве, адрес сервера и почта остаются. */
export async function syncSignOut(): Promise<void> {
  session = null;
  await updateSyncSettings({ refreshToken: '', enabled: false, lastError: null, lastErrorTech: null, needsLogin: false });
  setUnsavedSyncError(null);
  emit();
}

function partialNote(r: SyncResult): string | null {
  if (!r.failed.length) return null;
  const n = r.failed.length;
  const sample = r.failed.slice(0, 3).map(f => `${f.key}: ${f.error}`).join('; ');
  return `Не удалось обработать ${ruRecords(n)} (${r.failed[0].step === 'apply' ? 'применение' : 'отправка'}). ${sample}`;
}

let refreshing: Promise<Session> | null = null;
/** Один общий refresh для синхронизации и уведомлений. Сервер не отзывает прежние refresh-токены других устройств. */
function ensureSession(url: string, rejectedAccess?: string): Promise<Session> {
  if (session && session.expiresAt - Date.now() >= 60_000 && (rejectedAccess === undefined || session.accessToken !== rejectedAccess)) return Promise.resolve(session);
  if (refreshing) return refreshing;
  const p = (async () => {
    const cur = await getSyncSettings();
    const used = cur.refreshToken;
    if (!used?.trim()) throw new UserInputError('нет входа — войдите почтой и паролем');
    let next: Session;
    try {
      next = await transport.refresh(url, used);
    } catch (e) {
      const latest = await getSyncSettings();
      // Пока шёл запрос, пользователь или другая вкладка могли обновить вход.
      if (!(needsRelogin(e) && latest.enabled && latest.url === cur.url && latest.refreshToken && latest.refreshToken !== used))
        throw e instanceof SyncStepError ? e : new SyncStepError('refresh', e);
      try { next = await transport.refresh(url, latest.refreshToken); }
      catch (e2) { throw e2 instanceof SyncStepError ? e2 : new SyncStepError('refresh', e2); }
    }
    if (!next?.accessToken?.trim() || !next?.refreshToken?.trim())
      throw new SyncHttpError(502, 'Сервер вернул неожиданный ответ при проверке входа', '', '', 'refresh');
    const saved = await db.transaction('rw', db.kv, async () => {
      const latest = await getSyncSettings();
      if (latest.refreshToken !== used || latest.url !== cur.url) return false;
      await updateSyncSettings({ refreshToken: next.refreshToken });
      return true;
    });
    if (!saved) {
      const latest = await getSyncSettings();
      if (session && latest.enabled && latest.refreshToken && latest.url === cur.url) return session;
      throw new UserInputError('Вход изменён — повторите синхронизацию');
    }
    session = next;
    return next;
  })();
  refreshing = p;
  const clear = () => { if (refreshing === p) refreshing = null; };
  void p.then(clear, clear);
  return p;
}

function rememberSyncError(e: unknown): void {
  reportStorageError(e);
  const x = explainSyncError(e, { provider: 'icu' });
  setUnsavedSyncError({ message: x.message, tech: x.tech });
}

const localSignInErrors = new WeakSet<object>();
export const isLocalSignInError = (e: unknown): boolean => typeof e === 'object' && e !== null && localSignInErrors.has(e);

/** Один проход синхронизации. Ошибки не ломают работу листа — попадают в статус с причиной. */
export function runSync(opts: { manual?: boolean; full?: boolean } = {}): Promise<SyncResult | null> {
  if (running) return opts.full ? running.then(() => runSync(opts)) : running;
  const p: Promise<SyncResult | null> = (async () => {
    const st = await migrateSyncSettings();
    const skip = syncSkipReason(st, navigator.onLine);
    if (opts.full && st.enabled && st.refreshToken?.trim()) {
      await updateSyncSettings({ cursor: null, cursorId: null });
      st.cursor = null; st.cursorId = null;
    }
    if (skip) { if (opts.manual && st.enabled) await updateSyncSettings({ lastError: `Не выполнено: ${skip}`, lastErrorTech: null, lastAttemptAt: clockIso() }); return null; }
    // Один раз после обновления забираем записи, которые прежняя версия могла пропустить.
    if (!st.reconciledV1) {
      await updateSyncSettings({ cursor: null, cursorId: null, reconciledV1: true });
      st.cursor = null; st.cursorId = null;
    }
    await updateSyncSettings({ lastAttemptAt: clockIso() });
    try {
      await ensureSession(st.url!);
      const withAuth = async <T,>(fn: (c: SyncClient) => Promise<T>): Promise<T> => {
        const used = await ensureSession(st.url!);
        try { return await fn(transport.client(st.url!, used.accessToken)); }
        catch (e) {
          if (!(e instanceof SyncHttpError) || e.status !== 401) throw e;
          const fresh = await ensureSession(st.url!, used.accessToken);
          return fn(transport.client(st.url!, fresh.accessToken));
        }
      };
      const client: SyncClient = { push: rows => withAuth(c => c.push(rows)), pull: opts => withAuth(c => c.pull(opts)) };
      // Курсор сохраняется после каждой страницы: оборванная загрузка продолжится с места, а не с начала.
      const r = await syncOnce(client, st.cursor ?? null, db, st.cursorId ?? null,
        (cursor, cursorId) => updateSyncSettings({ cursor, cursorId }).then(() => undefined));
      const diskFail = r.failed.find(f => isStorageError(f.error));
      if (diskFail) reportStorageError(diskFail.error);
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
      // Экран обновляется по syncTick. notifyLocalChange здесь не зовём: он означает «локальная правка» и запускал бы новую синхронизацию — бесконечный цикл pull.
      setUnsavedSyncError(null);
      if (r.pulled > 0) {
        try { await ensureCoursesForActiveDays(); }
        finally { await db.kv.put({ key: 'syncTick', value: Date.now() }); }
      }
      return r;
    } catch (e) {
      // Сетевые ошибки и сбои сервера не сбрасывают действующую сессию.
      if ((e instanceof SyncHttpError && e.status === 401) || needsRelogin(e)) session = null;
      const x = explainSyncError(e, { online: navigator.onLine, provider: 'icu' });
      try {
        await updateSyncSettings({ lastError: x.message, lastErrorTech: x.tech, needsLogin: needsRelogin(e) ? true : undefined, localSaveFailed: false });
        setUnsavedSyncError(null);
      } catch (storeErr) {
        // Ошибку не удалось записать на диск — оставляем её в памяти и показываем пользователю.
        rememberSyncError(isStorageError(e) ? e : isStorageError(storeErr) ? storeErr : e);
      }
      return null;
    }
  })().catch((e): null => {
    rememberSyncError(e);
    throw e;
  }).finally(() => { running = null; emit(); });
  running = p;
  emit();
  return p;
}

/** Автосинхронизация: при запуске, раз в минуту, при возвращении сети и на экран, и через 2,5 секунды после правки. В скрытой вкладке таймеров нет. */
export function startAutoSync(): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let poll: ReturnType<typeof setTimeout> | undefined;
  let failures = 0, lastStart = -Infinity, dirty = false, stopped = false;
  const hidden = () => document.hidden;
  const clearTimers = () => { if (timer) clearTimeout(timer); if (poll) clearTimeout(poll); timer = poll = undefined; };
  const schedule = () => {
    if (poll) clearTimeout(poll);
    poll = undefined;
    if (stopped || hidden()) return;
    const delay = Math.min(60_000 * 2 ** failures, 5 * 60_000);
    poll = setTimeout(() => { poll = undefined; void kick(); }, delay);
  };
  const kick = async () => {
    if (stopped || hidden()) return;
    if (poll) clearTimeout(poll);
    poll = undefined;
    lastStart = Date.now();
    dirty = false;
    const r = await runSync().catch(() => null);
    if (r) failures = 0;
    else {
      const s = await getSyncSettings().catch(() => null);
      failures = s?.enabled && s.refreshToken ? failures + 1 : 0;
    }
    schedule();
  };
  const later = () => {
    if (stopped) return;
    dirty = true;
    if (hidden()) return;
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = undefined;
      if (stopped || hidden()) return;
      // Текущий проход мог уже отправить свою очередь: дождёмся его и отправим новую правку.
      if (running) { void running.then(later, later); return; }
      void kick();
    }, 2500);
  };
  const online = () => { if (!hidden()) void kick(); };
  const vis = () => {
    if (hidden()) { clearTimers(); return; }
    const elapsed = Date.now() - lastStart;
    if (dirty) later();
    if (elapsed >= 0 && elapsed < 5000) { if (!poll) schedule(); return; }
    if (!dirty) void kick();
    else if (!poll) schedule();
  };
  window.addEventListener('online', online);
  document.addEventListener('visibilitychange', vis);
  const off = onLocalChange(later);
  if (!hidden() && typeof fetch === 'function' && typeof location !== 'undefined') void fetch(location.href, { method: 'HEAD', cache: 'no-store' }).then(r => syncClockFromHeader(r.headers.get('date'))).catch(() => {});
  void migrateSyncSettings().then(kick, kick);
  return () => { stopped = true; clearTimers(); window.removeEventListener('online', online); document.removeEventListener('visibilitychange', vis); off(); };
}

/** Для уведомлений: адрес сервера и свежий токен входа (null — синхронизация не настроена или вход не удался). */
export async function syncAuthForPush(): Promise<{ url: string; token: string } | { url: string; token: null; reason: string }> {
  const st = await migrateSyncSettings();
  const url = st.url?.trim() || DEFAULT_ICU_URL;
  if (!st.enabled || !st.refreshToken?.trim()) return { url, token: null, reason: 'Сначала войдите на сервер клиники: Настройки → Синхронизация' };
  try {
    const s = await ensureSession(url);
    return { url, token: s.accessToken };
  } catch { return { url, token: null, reason: 'Не удалось войти на сервер клиники — проверьте сеть и вход в синхронизации' }; }
}
