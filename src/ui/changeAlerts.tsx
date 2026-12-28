import { useEffect, useRef, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { addEvent, db, deviceId, nowIso, uuid } from '../db/db';
import { CHANGE_ACK, type ChangeAlert } from '../core/changeAlerts';
import { InitialsPicker, useInitials } from './common';

const SOUND_KEY = 'icu.changeSound';
export const changeSoundOn = () => { try { return localStorage.getItem(SOUND_KEY) !== 'off'; } catch { return true; } };

/** Мягкий двухнотный сигнал. Если Safari ещё не разрешил звук — молча ничего. */
export function playChangeChime(): void {
  try {
    const Ctx = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctx) return;
    const ctx = new Ctx();
    if (ctx.state === 'suspended') { ctx.close().catch(() => {}); return; }
    [880, 1175].forEach((hz, i) => {
      const o = ctx.createOscillator(), g = ctx.createGain();
      const t = ctx.currentTime + i * 0.16;
      o.frequency.value = hz; o.type = 'sine';
      g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.08, t + 0.02); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.15);
      o.connect(g).connect(ctx.destination); o.start(t); o.stop(t + 0.16);
    });
    setTimeout(() => ctx.close().catch(() => {}), 800);
  } catch { /* звук не критичен */ }
}

export function SoundToggle() {
  const [on, setOn] = useState(changeSoundOn);
  return <button type="button" className="btn sec" style={{ minWidth: 44, minHeight: 44, padding: '0 10px' }} aria-pressed={on}
    aria-label={on ? 'Звук оповещений включён' : 'Звук оповещений выключен'} title={on ? 'Звук: вкл' : 'Звук: выкл'}
    onClick={() => { const next = !on; setOn(next); try { localStorage.setItem(SOUND_KEY, next ? 'on' : 'off'); } catch { /* без localStorage */ } }}>{on ? '🔔' : '🔕'}</button>;
}

/** Сигнал, когда с другого устройства пришло новое непринятое изменение. Первый показ экрана не звенит. */
export function useRemoteChangeChime(alerts: readonly ChangeAlert[] | undefined): void {
  const seen = useRef<Set<string> | null>(null);
  const key = alerts ? alerts.map(a => a.id).sort().join('|') : '';
  useEffect(() => {
    if (!alerts) return;
    const me = deviceId();
    if (seen.current && changeSoundOn() && alerts.some(a => !seen.current!.has(a.id) && a.deviceId && a.deviceId !== me)) playChangeChime();
    seen.current = new Set([...(seen.current ?? []), ...alerts.map(a => a.id)]);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, alerts === undefined]);
}

/** Все непринятые изменения по листам: для карточек списка и доски и для звука. */
export function useChangeAlertData() {
  const syncTick = useLiveQuery(() => db.kv.get('syncTick'), []);
  return useLiveQuery(async () => {
    const [rxs, edits, infEvents, events] = await Promise.all([db.prescriptions.toArray(), db.edits.toArray(), db.infEvents.toArray(), db.events.toArray()]);
    return { rxs, edits, infEvents, events };
  }, [syncTick?.value]);
}

export function ChangeBanner({ dayId, alerts }: { dayId: string; alerts: readonly ChangeAlert[] }) {
  const [me] = useInitials();
  const [all, setAll] = useState(false);
  const [askMe, setAskMe] = useState(false);
  const [err, setErr] = useState('');
  if (!alerts.length) return null;
  const shown = all ? alerts : alerts.slice(0, 4);
  const accept = async () => {
    if (!me) { setAskMe(true); return; }
    try {
      const at = nowIso();
      await addEvent({ patientDayId: dayId, kind: CHANGE_ACK, rowId: CHANGE_ACK, slot: 0, time: at, value: null, status: 'done', authorInitials: me });
      await db.edits.add({ id: uuid(), entity: 'сутки', entityId: dayId, patientDayId: dayId, field: 'изменения приняты', oldValue: '', newValue: alerts.map(a => a.text).join('; '), authorInitials: me, at, deviceId: deviceId() });
      setErr('');
    } catch (e) { setErr(e instanceof Error ? e.message : String(e)); }
  };
  return (
    <div className="banner" role="status" style={{ display: 'flex', gap: 12, alignItems: 'center', flexWrap: 'wrap' }}>
      <div style={{ flex: '1 1 220px' }}>
        <b>Изменения — проверьте и примите</b>
        {shown.map(a => <div key={a.id} style={{ fontWeight: 400 }}>{a.text}</div>)}
        {alerts.length > 4 && <button type="button" className="link" onClick={() => setAll(!all)}>{all ? 'Свернуть' : `Ещё ${alerts.length - 4}`}</button>}
        {askMe && !me && <div style={{ marginTop: 6 }}><div className="err">Сначала выберите, кто принимает</div><InitialsPicker compact /></div>}
        {err && <div className="err" role="alert">{err}</div>}
      </div>
      <button type="button" className="btn pri" style={{ minHeight: 44, minWidth: 96 }} onClick={() => void accept()}>Принял</button>
    </div>
  );
}
