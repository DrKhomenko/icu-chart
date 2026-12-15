import { useEffect, useState } from 'react';
import { deviceId, getCurrentInitials, getDefaultWindow } from '../db/db';
import { syncAuthForPush } from '../sync/run';
import { fetchPushKey, pushFlagOn, pushSupport, readPushPrefs, savePushPrefs, sendSubscription, sendUnsubscribe, setPushFlag, b64uToBytes, PUSH_TYPES, type PushPrefs } from '../push/push';

const HINT = 'добавьте на экран «Домой» (iOS 16.4+)';

async function registration(): Promise<ServiceWorkerRegistration | null> {
  if (!('serviceWorker' in navigator)) return null;
  try { return await Promise.race([navigator.serviceWorker.ready, new Promise<null>(r => setTimeout(() => r(null), 8000))]); } catch { return null; }
}

export function PushSection() {
  const [on, setOn] = useState(false);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState('');
  const [prefs, setPrefs] = useState<PushPrefs>(() => readPushPrefs());
  const support = pushSupport();

  useEffect(() => {
    void (async () => {
      const reg = await registration();
      const sub = await reg?.pushManager?.getSubscription().catch(() => null);
      setOn(!!sub && pushFlagOn());
    })();
  }, []);

  const sync = async (p: PushPrefs, sub: PushSubscription): Promise<string> => {
    const a = await syncAuthForPush();
    if (!a.token) return 'reason' in a ? a.reason : '';
    const ok = await sendSubscription(a.url, a.token, { subscription: sub.toJSON(), deviceId: deviceId(), initials: getCurrentInitials(), prefs: p, windowMin: getDefaultWindow() });
    return ok ? '' : 'Не удалось передать подписку на сервер';
  };

  const enable = async () => {
    setBusy(true); setNote('');
    try {
      const perm = await Notification.requestPermission();
      if (perm !== 'granted') { setNote('Уведомления запрещены в настройках устройства'); return; }
      const a = await syncAuthForPush();
      if (!a.token) { setNote('reason' in a ? a.reason : ''); return; }
      const key = await fetchPushKey(a.url, a.token);
      if (key.kind === 'old-server') { setNote('сервер пока не поддерживает уведомления'); return; }
      if (key.kind === 'auth') { setNote('Войдите заново: Настройки → Синхронизация'); return; }
      if (key.kind === 'error') { setNote(key.message); return; }
      const reg = await registration();
      if (!reg) { setNote('Приложение ещё не готово к уведомлениям — откройте его снова'); return; }
      let sub = await reg.pushManager.getSubscription();
      if (sub) {
        const cur = sub.options?.applicationServerKey ? btoa(String.fromCharCode(...new Uint8Array(sub.options.applicationServerKey))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '') : '';
        if (cur && cur !== key.publicKey) { await sub.unsubscribe(); sub = null; }
      }
      if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64uToBytes(key.publicKey) });
      const err = await sync(prefs, sub);
      if (err) { setNote(err); return; }
      setPushFlag(true); setOn(true); setNote('Уведомления включены на этом устройстве');
    } catch (e) {
      setNote(`Не удалось включить уведомления: ${e instanceof Error ? e.message : String(e)}`);
    } finally { setBusy(false); }
  };

  const disable = async () => {
    setBusy(true); setNote('');
    try {
      const reg = await registration();
      const sub = await reg?.pushManager?.getSubscription().catch(() => null);
      if (sub) {
        const a = await syncAuthForPush();
        if (a.token) await sendUnsubscribe(a.url, a.token, sub.endpoint);
        await sub.unsubscribe().catch(() => false);
      }
      setPushFlag(false); setOn(false); setNote('Уведомления выключены');
    } finally { setBusy(false); }
  };

  const toggle = async (id: keyof PushPrefs) => {
    const next = { ...prefs, [id]: !prefs[id] };
    setPrefs(next); savePushPrefs(next);
    if (on) {
      const reg = await registration();
      const sub = await reg?.pushManager?.getSubscription().catch(() => null);
      if (sub) { const err = await sync(next, sub); if (err) setNote(err); }
    }
  };

  const grey = note === 'сервер пока не поддерживает уведомления';
  return (
    <div className="qe" style={{ marginTop: 8 }}>
      <div className="fl muted small">Уведомления</div>
      {!support.ok ? (
        <div className="muted small">{support.reason === 'ios-install' ? `Чтобы получать уведомления, ${HINT} и откройте «Лист ОРИТ» с этого значка.` : 'Этот браузер не поддерживает уведомления.'}</div>
      ) : (
        <>
          {on
            ? <button className="btn sec" disabled={busy} onClick={() => void disable()}>Выключить уведомления</button>
            : <button className="btn sec" disabled={busy} onClick={() => void enable()}>Включить уведомления</button>}
          <div className="muted small">{HINT}</div>
        </>
      )}
      {PUSH_TYPES.map(t => (
        <label key={t.id} className="small" style={{ display: 'flex', gap: 8, alignItems: 'center', padding: '4px 0' }}>
          <input type="checkbox" checked={prefs[t.id]} onChange={() => void toggle(t.id)} /> {t.label}
        </label>
      ))}
      <div className="muted small">Кормление: в листе нет планового времени кормления, поэтому уведомлений о нём нет.</div>
      {note && <div className={`small ${grey ? 'muted' : ''}`} style={grey ? { color: '#8e8e93' } : undefined}>{note}</div>}
    </div>
  );
}
