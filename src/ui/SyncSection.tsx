import { useEffect, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { db } from '../db/db';
import { getSyncSettings, type SyncSettings } from '../db/syncSettings';
import { countPending } from '../sync/engine';
import { isSyncRunning, migrateSyncSettings, onSyncChange, runSync, syncSignIn, syncSignOut } from '../sync/run';
import { describeSyncError, hostOf, PROVIDER_LABEL, ruRecords, type Provider } from '../sync/core';
import { transports } from '../sync/transport';
import { onLocalChange } from '../sync/bus';

const fmt = (d: string) => new Date(d).toLocaleString('ru-RU', { dateStyle: 'short', timeStyle: 'short' });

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
  const loginReason = moved ? 'Устройство было подключено к прежнему серверу. Войдите почтой и паролем клиники — все записи этого устройства уйдут на новый сервер, данные на устройстве целы.' : null;
  if (!s.refreshToken?.trim()) return { level: s.needsLogin ? 'login' : 'off', text: s.needsLogin ? loginText : 'Выключена — данные только на этом устройстве', tone: s.needsLogin ? 'amber' : 'mut', reason: s.needsLogin ? loginReason : null };
  if (s.needsLogin) return { level: 'login', text: loginText, tone: 'amber', reason: loginReason };
  if (running) return { level: 'running', text: 'Идёт синхронизация…', tone: 'blue', reason: null };
  if (!s.enabled) return { level: 'off', text: 'Выключена — данные только на этом устройстве', tone: 'mut', reason: null };
  if (s.lastError) return { level: 'error', text: `Не синхронизировано${wait}`, tone: amber, reason: s.lastError };
  if (!online) return { level: 'wait', text: `Нет сети — отправим, когда появится${wait}`, tone: 'amber', reason: null };
  if (!s.lastOkAt) return { level: 'wait', text: `Включена, ещё не синхронизировалось${wait}`, tone: 'amber', reason: null };
  if (failN > 0) return { level: 'error', text: `Синхронизировано частично${got}${wait}${problems}`, tone: amber, reason: s.lastError ?? s.lastFailedDetail ?? null };
  return { level: 'ok', text: `Синхронизировано${got}${n > 0 ? wait : ''}`, tone: 'green', reason: null };
}

/** Настройки → «Синхронизация»: вход пользователем клиники (почта и пароль вводятся здесь), статус и причина ошибки. */
export function SyncSection() {
  const s = useLiveQuery(() => getSyncSettings(), []) ?? null;
  const [email, setEmail] = useState(''); const [password, setPassword] = useState('');
  const [provider, setProvider] = useState<Provider>('icu');
  const [url, setUrl] = useState(transports.icu.defaults.url); const [key, setKey] = useState('');
  const [serverOpen, setServerOpen] = useState(false);
  const [busy, setBusy] = useState(false); const [msg, setMsg] = useState<string | null>(null);
  const [filled, setFilled] = useState(false);
  const [pending, setPending] = useState<number | null>(null);
  const [running, setRunning] = useState(isSyncRunning());
  const [online, setOnline] = useState(navigator.onLine);
  const dbTick = useLiveQuery(() => db.syncSent.count(), []);

  useEffect(() => { void migrateSyncSettings(); }, []);
  useEffect(() => { if (s && !filled && s.provider) { setEmail(s.email ?? ''); setProvider(s.provider); if (s.url) setUrl(s.url); setKey(s.anonKey ?? ''); setFilled(true); } }, [s, filled]);
  const pickProvider = (p: Provider) => { setProvider(p); setUrl(transports[p].defaults.url); setKey(transports[p].defaults.anonKey); };
  useEffect(() => {
    let alive = true; let t: ReturnType<typeof setTimeout> | undefined;
    const refresh = () => { void countPending().then(n => { if (alive) setPending(n); }); };
    const later = () => { if (t) clearTimeout(t); t = setTimeout(refresh, 600); };
    refresh();
    const off1 = onSyncChange(() => { setRunning(isSyncRunning()); refresh(); }); const off2 = onLocalChange(later);
    const on = () => setOnline(true), offl = () => setOnline(false);
    window.addEventListener('online', on); window.addEventListener('offline', offl);
    return () => { alive = false; if (t) clearTimeout(t); off1(); off2(); window.removeEventListener('online', on); window.removeEventListener('offline', offl); };
  }, [dbTick]);
  if (!s) return null;

  const st = syncStatus(s, running, online, pending);
  const activeProvider: Provider = s.provider ?? 'icu';
  const signedIn = !!s.refreshToken?.trim();
  const colors: Record<SyncTone, string> = { mut: 'var(--mut)', amber: 'var(--amber)', blue: 'var(--blue)', red: 'var(--red)', green: 'var(--green)' };

  const doSignIn = async () => {
    setBusy(true); setMsg(null);
    try {
      await syncSignIn(email, password, { provider, url, anonKey: key }); setPassword('');
      const r = await runSync({ manual: true });
      const cur = await getSyncSettings();
      setMsg(r ? `Вход выполнен. Отправлено ${r.pushed}, получено с сервера: ${r.received}${r.failed.length ? `, проблемных: ${r.failed.length}` : ''}.` : (cur.lastError ?? 'Вход выполнен, но синхронизация не выполнена'));
    } catch (e) { setMsg(`Не удалось войти: ${describeSyncError(e)}`); }
    finally { setBusy(false); }
  };
  const doNow = async () => {
    setBusy(true); setMsg(null);
    const r = await runSync({ manual: true });
    const cur = await getSyncSettings();
    setMsg(r
      ? `Отправлено ${r.pushed}, получено с сервера: ${r.received} (новых на устройстве: ${r.pulled})${r.conflicts ? `, конфликтов ${r.conflicts} (ранняя версия сохранена в журнале правок)` : ''}${r.failed.length ? `, проблемных: ${r.failed.length}` : ''}`
      : (cur.lastError ?? 'Синхронизация не выполнена'));
    setBusy(false);
  };

  return (
    <section className="setcard" aria-label="Синхронизация">
      <h3>Синхронизация</h3>
      <div className="syncst" role="status" style={{ borderLeftColor: colors[st.tone] }}><b>{st.text}</b></div>
      {st.reason && (
        <div className="sync-reason" style={{ borderLeftColor: colors[st.tone] }}>
          <div>{st.reason}</div>
          {s.lastErrorTech && <div className="muted small sync-tech">{s.lastErrorTech}</div>}
        </div>
      )}
      <div className="muted small" style={{ marginTop: 6 }}>
        {s.lastOkAt ? `Последняя успешная: ${fmt(s.lastOkAt)}${s.lastPushed != null ? ` (отправлено ${s.lastPushed})` : ''}` : 'Успешной синхронизации ещё не было'}
        {s.lastAttemptAt && s.lastAttemptAt !== s.lastOkAt ? ` · последняя попытка: ${fmt(s.lastAttemptAt)}` : ''}
      </div>
      {!signedIn ? <>
        <div className="muted small" style={{ margin: '8px 0' }}>Войдите почтой и паролем клиники. Они вводятся только здесь, пароль не сохраняется.</div>
        <div className="qe">
          <div className="field"><label>Почта</label><input type="email" value={email} autoComplete="username" autoCapitalize="none" onChange={e => setEmail(e.target.value)} /></div>
          <div className="field"><label>Пароль</label><input type="password" value={password} autoComplete="current-password" onChange={e => setPassword(e.target.value)} /></div>
          <details open={serverOpen} onToggle={e => setServerOpen((e.target as HTMLDetailsElement).open)}><summary className="muted small">Сервер синхронизации: {PROVIDER_LABEL[provider]} · {hostOf(url)}</summary>
            <div className="qe" style={{ marginTop: 8 }}>
              <div className="seg">
                <button type="button" className={provider === 'icu' ? 'on' : ''} onClick={() => pickProvider('icu')}>Сервер клиники</button>
                <button type="button" className={provider === 'supabase' ? 'on' : ''} onClick={() => pickProvider('supabase')}>Supabase (запасной)</button>
              </div>
              <div className="field"><label>Адрес сервера</label><input value={url} autoCapitalize="none" onChange={e => setUrl(e.target.value)} /></div>
              {provider === 'supabase' && <div className="field"><label>Публичный ключ (anon)</label><input value={key} autoCapitalize="none" onChange={e => setKey(e.target.value)} /></div>}
              <div className="muted small">Если сервер другой, чем раньше, все записи этого устройства снова уйдут на него, а получение начнётся с начала. Ничего не удаляется.</div>
            </div>
          </details>
          <button className="btn pri" disabled={busy || !email.trim() || !password} onClick={() => void doSignIn()}>{busy ? 'Вхожу…' : 'Войти и включить'}</button>
        </div>
      </> : <>
        <div className="actions">
          <button className="btn pri" disabled={busy || running} onClick={() => void doNow()}>{busy || running ? 'Синхронизирую…' : 'Синхронизировать сейчас'}</button>
        </div>
        <div className="sync-account muted small">вход: {s.email} · {PROVIDER_LABEL[activeProvider]}: {hostOf(s.url ?? '')}{' · '}<button type="button" className="sync-out" disabled={busy} onClick={() => void syncSignOut().then(() => setMsg('Вы вышли. Данные на устройстве остались, отправка остановлена.'))}>Выйти</button>{' · '}<button type="button" className="sync-out" disabled={busy} onClick={() => void syncSignOut().then(() => { setServerOpen(true); setMsg('Выберите сервер и войдите заново. Данные на устройстве остались.'); })}>Сменить сервер</button></div>
      </>}
      {msg && <div className="info" style={{ marginTop: 8 }}>{msg}</div>}
      <div className="muted small" style={{ marginTop: 8 }}>Записи только добавляются и сливаются по номеру и времени правки, ничего не удаляется. Фото не синхронизируются — они переносятся файлом резервной копии.</div>
    </section>
  );
}
