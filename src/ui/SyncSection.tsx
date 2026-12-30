import { clinicLocale, ymd } from '../core/day';
import { BrandLoginLogo } from './brand';
import { clockNowMs } from '../core/clock';
import { Component, useEffect, useState, useSyncExternalStore, type ReactNode } from 'react';
import { db, reportStorageError } from '../db/db';
import { getStorageDetail, getUnsavedSyncError, restoreStorageDetail, setStorageDetail, subscribeFaults, type RuntimeSyncError } from '../sync/bus';
import { useFailedWrites } from './FailedWrites';
import { useLiveQuery } from 'dexie-react-hooks';
import { getSyncSettings, type SyncSettings } from '../db/syncSettings';
import { countPending } from '../sync/engine';
import { isLocalSignInError, isSyncRunning, migrateSyncSettings, onSyncChange, runSync, syncSignIn, syncSignOut } from '../sync/run';
import { explainSyncError, hostOf, SERVER_LABEL, ruRecords, isStorageError, STORAGE_ERROR, storageErrorDetail } from '../sync/core';
import { transport } from '../sync/transport';
import { onLocalChange } from '../sync/bus';

function useFaults() {
  const disk = useSyncExternalStore(subscribeFaults, getStorageDetail, getStorageDetail);
  const unsaved = useSyncExternalStore(subscribeFaults, getUnsavedSyncError, getUnsavedSyncError);
  return { disk, unsaved };
}

function memoryError(): RuntimeSyncError | null {
  const disk = getStorageDetail();
  return disk != null ? { message: STORAGE_ERROR, tech: disk } : getUnsavedSyncError();
}

function ErrorInfo({ text, tech }: { text: string; tech?: string | null }) {
  const storage = isStorageError(text) || isStorageError(tech);
  if (storage) {
    const detail = tech || (text.startsWith(STORAGE_ERROR) ? text.slice(STORAGE_ERROR.length).trim() : text);
    return <>
      <div>{STORAGE_ERROR}</div>
      {detail && <details className="sync-details"><summary>Подробнее</summary><div className="sync-tech">{detail}</div></details>}
    </>;
  }
  return <>
    <div>{text}</div>
    {tech && <details className="sync-details"><summary>Подробнее</summary><div className="sync-tech">{tech}</div></details>}
  </>;
}

function StorageScreen({ detail }: { detail: string }) {
  return <main className="main storage-screen" role="alert">
    <div className="sync-reason"><ErrorInfo text={STORAGE_ERROR} tech={detail} /></div>
    <button type="button" className="btn pri" style={{ marginTop: 16 }} onClick={() => location.reload()}>Перезагрузить страницу</button>
  </main>;
}

/** Проверка при запуске: нехватка места могла остаться с прошлого сеанса. */
export async function checkStorageSpace(): Promise<void> {
  try {
    if (typeof navigator === 'undefined' || !navigator.storage?.estimate) return;
    const { usage, quota } = await navigator.storage.estimate();
    if (typeof usage === 'number' && typeof quota === 'number' && quota > 0 && quota - usage <= Math.max(64 * 1024, quota * 0.05)) {
      setStorageDetail('QuotaExceededError: ' + usage + ' / ' + quota);
    }
  } catch { /* оценка недоступна; ошибка записи всё равно будет показана */ }
}

/** Предупреждение о диске видно и тогда, когда база не открылась и настройки недоступны. */
export function StorageNotice({ initial = false }: { initial?: boolean }) {
  const { disk } = useFaults();
  const [failedOpen, setFailedOpen] = useState(false);
  useEffect(() => {
    let alive = true;
    const rejected = (e: PromiseRejectionEvent) => reportStorageError(e.reason);
    window.addEventListener('unhandledrejection', rejected);
    if (initial) {
      restoreStorageDetail();
      void checkStorageSpace();
    }
    if (initial) void db.open().catch(e => {
      reportStorageError(e);
      if (alive && isStorageError(e)) setFailedOpen(true);
    });
    return () => { alive = false; window.removeEventListener('unhandledrejection', rejected); };
  }, [initial]);
  if (disk == null) return null;
  if (failedOpen) return <div className="storage-startup"><StorageScreen detail={disk} /></div>;
  return <div className="storage-notice no-print" role="alert"><div className="sync-reason"><ErrorInfo text={STORAGE_ERROR} tech={disk} /></div></div>;
}

export class StorageBoundary extends Component<{ children: ReactNode }, { error: unknown; failed: boolean }> {
  state: { error: unknown; failed: boolean } = { error: null, failed: false };
  static getDerivedStateFromError(error: unknown) { return { error, failed: true }; }
  render() {
    if (!this.state.failed) return this.props.children;
    if (!isStorageError(this.state.error)) throw this.state.error;
    return <StorageScreen detail={storageErrorDetail(this.state.error)} />;
  }
}

const fmt = (d: string) => clinicLocale(new Date(d), { dateStyle: 'short', timeStyle: 'short' });

export type SyncLevel = 'off' | 'login' | 'running' | 'error' | 'ok' | 'wait';
export type SyncTone = 'mut' | 'amber' | 'blue' | 'red' | 'green';

/** Одна строка статуса. Полоса янтарная, пока данные целы на устройстве; красная — только если запись не сохранилась. */
export function syncStatus(s: SyncSettings, running: boolean, online: boolean, pending: number | null = null): { level: SyncLevel; text: string; tone: SyncTone; reason: string | null } {
  const n = pending ?? 0;
  const wait = pending == null || n === 0 ? '' : ` · ждёт отправки ${ruRecords(n)}`;
  const received = s.lastReceived ?? s.lastPulled;
  const got = received != null ? ` · получено с сервера: ${received}` : '';
  const failN = s.lastFailedCount ?? 0;
  const problems = failN > 0 ? ` · проблемных: ${failN}` : '';
  const amber: SyncTone = s.localSaveFailed ? 'red' : 'amber';

  const moved = s.migratedFrom === 'supabase';
  const loginText = moved ? `Войдите на новый сервер клиники${wait}` : 'Нужно войти заново — данные не отправляются';
  const loginReason = moved ? 'Устройство было подключено к прежнему серверу. Войдите почтой и паролем клиники — все записи этого устройства уйдут на сервер клиники, данные на устройстве целы.' : null;
  if (s.lastError && (isStorageError(s.lastError) || isStorageError(s.lastErrorTech))) return { level: 'error', text: `Не синхронизировано${wait}`, tone: 'amber', reason: STORAGE_ERROR };
  if (!s.refreshToken?.trim()) return { level: s.needsLogin ? 'login' : 'off', text: s.needsLogin ? loginText : 'Выключена — данные только на этом устройстве', tone: s.needsLogin ? 'amber' : 'mut', reason: s.needsLogin ? loginReason : null };
  if (s.needsLogin) return { level: 'login', text: loginText, tone: 'amber', reason: loginReason };
  if (running) return { level: 'running', text: 'Идёт синхронизация…', tone: 'blue', reason: null };
  if (!s.enabled) return { level: 'off', text: 'Выключена — данные только на этом устройстве', tone: 'mut', reason: null };
  if (s.lastError) return { level: 'error', text: `Не синхронизировано${wait}`, tone: amber, reason: s.lastError };
  if (!online) return { level: 'wait', text: `Нет сети — отправим, когда появится${wait}`, tone: 'amber', reason: null };
  if (!s.lastOkAt) return { level: 'wait', text: `Включена, ещё не синхронизировалось${wait}`, tone: 'amber', reason: null };
  if (failN > 0) return { level: 'error', text: `Синхронизировано частично${got}${wait}${problems}`, tone: amber, reason: s.lastError ?? s.lastFailedDetail ?? null };
  if (Date.parse(s.lastOkAt) > clockNowMs()) return { level: 'wait', text: 'Время синхронизации неизвестно — проверьте часы', tone: 'mut', reason: null };
  return { level: 'ok', text: `Синхронизировано${got}${n > 0 ? wait : ''}`, tone: 'green', reason: null };
}

/** Настройки → «Синхронизация»: вход пользователем клиники (почта и пароль вводятся здесь), статус и причина ошибки. */
export function SyncSection() {
  const stored = useLiveQuery(() => getSyncSettings(), []) ?? null;
  const { disk, unsaved } = useFaults();
  const s: SyncSettings | null = disk != null ? { ...(stored ?? {}), lastError: STORAGE_ERROR, lastErrorTech: disk }
    : unsaved ? { ...(stored ?? {}), lastError: unsaved.message, lastErrorTech: unsaved.tech } : stored;
  const [email, setEmail] = useState(''); const [password, setPassword] = useState('');
  const [url, setUrl] = useState(transport.defaults.url);
  const [serverOpen, setServerOpen] = useState(false);
  const [busy, setBusy] = useState(false); const [msg, setMsg] = useState<string | RuntimeSyncError | null>(null);
  const [filled, setFilled] = useState(false);
  const [pending, setPending] = useState<number | null>(null);
  const [running, setRunning] = useState(isSyncRunning());
  const [online, setOnline] = useState(navigator.onLine);
  useEffect(() => { void migrateSyncSettings(); }, []);
  useEffect(() => { if (s && !filled && s.provider === 'icu') { setEmail(s.email ?? ''); if (s.url) setUrl(s.url); setFilled(true); } }, [s, filled]);
  useEffect(() => {
    let alive = true; let t: ReturnType<typeof setTimeout> | undefined;
    let stale = false;
    const refresh = () => {
      if (document.hidden) { stale = true; return; }
      stale = false;
      void countPending().then(n => { if (alive) setPending(n); }).catch(reportStorageError);
    };
    const later = () => { if (t) clearTimeout(t); t = setTimeout(refresh, 600); };
    const vis = () => { if (document.hidden) { if (t) { clearTimeout(t); t = undefined; stale = true; } } else if (stale) refresh(); };
    refresh();
    const off1 = onSyncChange(() => { const now = isSyncRunning(); setRunning(now); if (!now) later(); }); const off2 = onLocalChange(later);
    const on = () => setOnline(true), offl = () => setOnline(false);
    window.addEventListener('online', on); window.addEventListener('offline', offl);
    document.addEventListener('visibilitychange', vis);
    return () => { alive = false; if (t) clearTimeout(t); off1(); off2(); window.removeEventListener('online', on); window.removeEventListener('offline', offl); document.removeEventListener('visibilitychange', vis); };
  }, []);
  if (!s) return null;

  const st = syncStatus(s, running, online, pending);
  const signedIn = !!s.refreshToken?.trim();
  const colors: Record<SyncTone, string> = { mut: 'var(--mut)', amber: 'var(--mut)', blue: 'var(--brand)', red: 'var(--txt)', green: 'var(--green)' };

  const doSignIn = async () => {
    setBusy(true); setMsg(null);
    let entered = false;
    try {
      await syncSignIn(email, password, { url }); setPassword('');
      entered = true;
      const r = await runSync({ manual: true });
      const mem = memoryError();
      if (mem) { setMsg(mem); return; }
      const cur = await getSyncSettings();
      setMsg(r ? `Вход выполнен. Отправлено ${r.pushed}, получено с сервера: ${r.received}${r.failed.length ? `, проблемных: ${r.failed.length}` : ''}.` : (cur.lastError ?? 'Вход выполнен, но синхронизация не выполнена'));
    } catch (e) {
      const x = explainSyncError(e);
      if (isStorageError(e)) { reportStorageError(e); setMsg({ message: x.message, tech: x.tech }); }
      else {
        const prefix = entered ? 'Вход выполнен, но синхронизация не выполнена' : isLocalSignInError(e) ? 'Синхронизация не выполнена' : 'Не удалось войти';
        setMsg({ message: `${prefix}: ${x.message}`, tech: x.tech });
      }
    }
    finally { setBusy(false); }
  };
  const doNow = async () => {
    setBusy(true); setMsg(null);
    try {
      const r = await runSync({ manual: true });
      const mem = memoryError();
      if (mem) { setMsg(mem); return; }
      const cur = await getSyncSettings();
      setMsg(r
        ? `Отправлено ${r.pushed}, получено с сервера: ${r.received} (новых на устройстве: ${r.pulled})${r.conflicts ? `, конфликтов ${r.conflicts} (ранняя версия сохранена в журнале правок)` : ''}${r.failed.length ? `, проблемных: ${r.failed.length}` : ''}`
        : (cur.lastError ?? 'Синхронизация не выполнена'));
    } catch (e) {
      reportStorageError(e);
      const x = explainSyncError(e);
      setMsg({ message: x.message, tech: x.tech });
    } finally { setBusy(false); }
  };

  return (
    <section className="setcard" aria-label="Синхронизация">
      <h3>Синхронизация</h3>
      <div className="syncst" role="status" style={{ borderLeftColor: colors[st.tone] }}><b>{st.text}</b></div>
      {st.reason && (
        <div className="sync-reason" style={{ borderLeftColor: colors[st.tone] }}>
          <ErrorInfo text={st.reason} tech={s.lastErrorTech} />
        </div>
      )}
      <div className="muted small" style={{ marginTop: 6 }}>
        {s.lastOkAt ? `Последняя успешная: ${fmt(s.lastOkAt)}${s.lastPushed != null ? ` (отправлено ${s.lastPushed})` : ''}` : 'Успешной синхронизации ещё не было'}
        {s.lastAttemptAt && s.lastAttemptAt !== s.lastOkAt ? ` · последняя попытка: ${fmt(s.lastAttemptAt)}` : ''}
      </div>
      {!stored ? null : !signedIn ? <div className="brand-login">
        <BrandLoginLogo />
        <div className="muted small" style={{ margin: '8px 0' }}>Войдите почтой и паролем клиники. Они вводятся только здесь, пароль не сохраняется.</div>
        <div className="qe">
          <div className="field"><label>Почта</label><input type="email" value={email} autoComplete="username" autoCapitalize="none" onChange={e => setEmail(e.target.value)} /></div>
          <div className="field"><label>Пароль</label><input type="password" value={password} autoComplete="current-password" onChange={e => setPassword(e.target.value)} /></div>
          <details open={serverOpen} onToggle={e => setServerOpen((e.target as HTMLDetailsElement).open)}><summary className="muted small">Сервер синхронизации: {SERVER_LABEL} · {hostOf(url)}</summary>
            <div className="qe" style={{ marginTop: 8 }}>
              <div className="field"><label>Адрес сервера</label><input value={url} autoCapitalize="none" onChange={e => setUrl(e.target.value)} /></div>
              <div className="muted small">Если адрес другой, чем раньше, все записи этого устройства снова уйдут на него, а получение начнётся с начала. Ничего не удаляется.</div>
            </div>
          </details>
          <button className="btn pri" disabled={busy || !email.trim() || !password} onClick={() => void doSignIn()}>{busy ? 'Вхожу…' : 'Войти и включить'}</button>
        </div>
      </div> : <>
        <div className="actions">
          <button className="btn pri" disabled={busy || running} onClick={() => void doNow()}>{busy || running ? 'Синхронизирую…' : 'Синхронизировать сейчас'}</button>
        </div>
        <div className="sync-account muted small">вход: {s.email} · {SERVER_LABEL}: {hostOf(s.url ?? '')}{' · '}<button type="button" className="sync-out" disabled={busy} onClick={() => void syncSignOut().then(() => setMsg('Вы вышли. Данные на устройстве остались, отправка остановлена.'))}>Выйти</button>{' · '}<button type="button" className="sync-out" disabled={busy} onClick={() => void syncSignOut().then(() => { setServerOpen(true); setMsg('Выберите сервер и войдите заново. Данные на устройстве остались.'); })}>Сменить сервер</button></div>
      </>}
      {msg && (() => {
        const text = typeof msg === 'string' ? msg : msg.message;
        const tech = typeof msg === 'string' ? null : msg.tech;
        if (st.reason && (text === st.reason || (isStorageError(text) && st.reason === STORAGE_ERROR))) return null;
        return <div className="info" style={{ marginTop: 8 }}>{typeof msg === 'string' && !isStorageError(msg) ? msg : <ErrorInfo text={text} tech={tech} />}</div>;
      })()}
      <div className="muted small" style={{ marginTop: 8 }}>Записи только добавляются и сливаются по номеру и времени правки, ничего не удаляется. Фото не синхронизируются — они переносятся файлом резервной копии.</div>
    </section>
  );
}

export type LampColor = 'green' | 'amber' | 'red' | 'mut';

/** Цвет индикатора в шапке: зелёный < 1 мин, жёлтый 1–5 мин, красный > 5 мин / ошибка / офлайн / не настроена. */
export function syncLamp(s: SyncSettings | null, online: boolean, nowMs: number): { color: LampColor; label: string } {
  if (!s || !s.refreshToken?.trim() || !s.enabled) return { color: 'red', label: 'Синхронизация не настроена' };
  if (s.needsLogin) return { color: 'red', label: 'Нужен повторный вход' };
  if (s.lastError) return { color: 'red', label: 'Ошибка синхронизации' };
  if (!online) return { color: 'red', label: 'Нет сети' };
  if (!s.lastOkAt) return { color: 'red', label: 'Ещё не синхронизировано' };
  const age = nowMs - Date.parse(s.lastOkAt);
  if (age < 0) return { color: 'mut', label: 'Время синхронизации неизвестно — проверьте часы' };
  if (!Number.isFinite(age) || age > 5 * 60_000) return { color: 'red', label: 'Более 5 мин без обмена' };
  if (age >= 60_000) return { color: 'amber', label: 'Более 1 мин назад' };
  return { color: 'green', label: 'Синхронизировано' };
}

function fmtSyncTime(iso: string | null | undefined, nowMs: number): string {
  if (!iso) return 'ещё не было';
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return 'ещё не было';
  const t = clinicLocale(d, { hour: '2-digit', minute: '2-digit' }, 'time');
  const today = ymd(new Date(nowMs)) === ymd(d);
  return today ? t : `${clinicLocale(d, { day: '2-digit', month: '2-digit' }, 'date')} ${t}`;
}

/** Компактная лампочка синхронизации в шапке рабочего окна + поповер с последним обменом и кнопкой «Синхронизировать сейчас». */
export function SyncIndicator() {
  const stored = useLiveQuery(() => getSyncSettings(), []) ?? null;
  const { disk, unsaved } = useFaults();
  const s: SyncSettings | null = disk != null ? { ...(stored ?? {}), lastError: STORAGE_ERROR, lastErrorTech: disk }
    : unsaved ? { ...(stored ?? {}), lastError: unsaved.message, lastErrorTech: unsaved.tech } : stored;
   const [open, setOpen] = useState(false);
  const [running, setRunning] = useState(isSyncRunning());
  const [online, setOnline] = useState(navigator.onLine);
  const [nowMs, setNowMs] = useState(() => clockNowMs());
  const [pending, setPending] = useState(0);
  const failed = !!s && (!!s.lastError || (s.lastFailedCount ?? 0) > 0 || !!s.needsLogin || (!online && !!s.enabled && !!s.refreshToken?.trim()));

  useEffect(() => {
    const tick = () => setNowMs(clockNowMs());
    let iv: ReturnType<typeof setInterval> | undefined;
    const vis = () => {
      if (iv) clearInterval(iv);
      iv = undefined;
      if (!document.hidden) { tick(); iv = setInterval(tick, 10_000); }
    };
    vis();
    const off = onSyncChange(() => { setRunning(isSyncRunning()); if (!document.hidden) tick(); });
    const on = () => { setOnline(true); tick(); }, offl = () => { setOnline(false); tick(); };
    window.addEventListener('online', on); window.addEventListener('offline', offl);
    document.addEventListener('visibilitychange', vis);
    return () => { if (iv) clearInterval(iv); off(); window.removeEventListener('online', on); window.removeEventListener('offline', offl); document.removeEventListener('visibilitychange', vis); };
  }, []);

  useEffect(() => {
    if (!open && !failed) return;
    let alive = true;
    let t: ReturnType<typeof setTimeout> | undefined;
    const refresh = () => { if (!document.hidden) void countPending().then(n => { if (alive) setPending(n); }).catch(reportStorageError); };
    const later = () => { if (t) clearTimeout(t); t = setTimeout(refresh, 600); };
    const vis = () => { if (document.hidden) { if (t) clearTimeout(t); } else refresh(); };
    refresh();
    const off1 = onSyncChange(() => { if (!isSyncRunning()) later(); });
    const off2 = onLocalChange(later);
    document.addEventListener('visibilitychange', vis);
    return () => { alive = false; if (t) clearTimeout(t); off1(); off2(); document.removeEventListener('visibilitychange', vis); };
  }, [open, failed]);

  const unsavedWrites = useFailedWrites();
  const lamp: ReturnType<typeof syncLamp> = disk != null ? { color: 'red', label: 'Нет места на диске' } : syncLamp(s, online, clockNowMs());
  const canSync = !!s?.enabled && !!s?.refreshToken?.trim();
  const unsent = failed && pending > 0 ? 'Не отправлено: ' + ruRecords(pending) : disk != null && unsavedWrites.length === 0 ? 'Нет места на диске' : '';
  const warning = [unsavedWrites.length > 0 ? 'Не сохранено: ' + unsavedWrites.length : '', unsent].filter(Boolean).join(' · ');

  return (
    <>
      <button type="button" className={`icon sync-btn${warning ? ' sync-warn' : ''}`} aria-label={`Синхронизация: ${lamp.label}${warning ? '. ' + warning : ''}`} title={disk != null ? STORAGE_ERROR : lamp.label} onClick={() => { setNowMs(clockNowMs()); setOpen(v => !v); }}>
        <span className={`sync-lamp ${lamp.color}${running ? ' busy' : ''}`} />
        {warning && <span>{warning}</span>}
      </button>
      {open && (
        <>
          <div className="sync-pop-bg" onClick={() => setOpen(false)} />
          <div className="sync-pop" role="dialog" aria-label="Статус синхронизации">
            <div className="sync-pop-h">
              <span className={`sync-lamp ${lamp.color}${running ? ' busy' : ''}`} />
              <b>{running ? 'Идёт синхронизация…' : lamp.label}</b>
            </div>
            <div className="muted small" style={{ marginTop: 6 }}>
              Последний обмен: <b>{fmtSyncTime(s?.lastOkAt, nowMs)}</b>
            </div>
            {unsavedWrites.length > 0 && <div style={{ marginTop: 6 }}><b>Не сохранено: {unsavedWrites.length}</b></div>}
            {pending > 0 && <div style={{ marginTop: 6 }}><b>Не отправлено: {ruRecords(pending)}</b></div>}
            {s?.lastError && (isStorageError(s.lastError) || isStorageError(s.lastErrorTech)
              ? <div className="sync-reason"><ErrorInfo text={s.lastError} tech={s.lastErrorTech} /></div>
              : <div className="err" style={{ marginTop: 6 }}>{s.lastError}</div>)}
            {!canSync && <div className="muted small" style={{ marginTop: 6 }}>Вход — в Настройках → Синхронизация.</div>}
            <button type="button" className="btn pri full" style={{ marginTop: 12, minHeight: 44 }} disabled={running || !canSync} onClick={() => void runSync({ manual: true })}>
              {running ? 'Синхронизирую…' : 'Синхронизировать сейчас'}
            </button>
            <button type="button" className="btn sec full" style={{ marginTop: 8, minHeight: 44 }} disabled={running || !canSync} onClick={() => void runSync({ manual: true, full: true })}>
              Полная сверка
            </button>
          </div>
        </>
      )}
    </>
  );
}
