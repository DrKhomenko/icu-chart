import { clockNow } from '../core/clock';
import { useEffect, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { db } from '../db/db';
import { dismissBackupBanner, downloadBackup, getDismissedShift, getLastBackupAt } from '../db/backup';
import { bannerVisible } from '../core/backup';

/** Плашка сверху: «Сделать резервную копию». Одно нажатие скачивает файл. Скрыть можно до следующей смены (12:00). */
export function BackupBanner() {
  const patients = useLiveQuery(() => db.patients.count(), []) ?? 0;
  const [tick, setTick] = useState(0);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => { const i = setInterval(() => setTick(t => t + 1), 60_000); const v = () => setTick(t => t + 1); document.addEventListener('visibilitychange', v); return () => { clearInterval(i); document.removeEventListener('visibilitychange', v); }; }, []);
  void tick;
  const last = getLastBackupAt();
  if (!bannerVisible({ last, now: clockNow(), dismissedShift: getDismissedShift(), hasData: patients > 0 })) return null;
  const since = last ? `Последняя копия: ${last.toLocaleString('ru-RU', { dateStyle: 'short', timeStyle: 'short' })}` : 'На этом устройстве копии ещё не было';
  return (
    <div className="backupbar" role="alert">
      <div className="bb-text"><b className="bb-title-full">Сделать резервную копию</b><b className="bb-title-short">Резервная копия</b><span className={err ? 'bb-err' : 'bb-since'}>{err || since}</span></div>
      <button className="btn pri sm" disabled={busy} onClick={async () => { setBusy(true); setErr(''); try { await downloadBackup(false); } catch (e) { setErr(`Не удалось: ${e instanceof Error ? e.message : String(e)}`); } finally { setBusy(false); setTick(t => t + 1); } }}>Скачать</button>
      <button className="bb-x" aria-label="Скрыть до следующей смены" title="Скрыть до следующей смены" onClick={() => { dismissBackupBanner(); setTick(t => t + 1); }}>×</button>
    </div>
  );
}
