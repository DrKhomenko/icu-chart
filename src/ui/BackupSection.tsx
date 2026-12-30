import { clinicLocale } from '../core/day';
import { useRef, useState } from 'react';
import { applyImport, downloadBackup, getLastBackupAt, previewImport } from '../db/backup';
import { getCurrentInitials } from '../db/db';
import { TABLE_LABELS, type BackupFile, type ImportPlan } from '../core/backup';

const fmt = (d: Date | string) => clinicLocale(new Date(d), { dateStyle: 'short', timeStyle: 'short' });
const ruCount = (n: number, one: string, few: string, many: string) => { const n10 = n % 10, n100 = n % 100; return n10 === 1 && n100 !== 11 ? one : n10 >= 2 && n10 <= 4 && (n100 < 12 || n100 > 14) ? few : many; };
const brief = (c: BackupFile['counts']) => `пациентов ${c.patients ?? 0}, суток ${c.days ?? 0}, отметок ${c.events ?? 0}, назначений ${c.prescriptions ?? 0}${c.photos != null ? `, фото ${c.photos}` : ''}`;

/** Настройки → «Резервная копия»: выгрузка всей базы модуля в JSON и восстановление «только добавить недостающее». */
export function BackupSection() {
  const [photos, setPhotos] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [last, setLast] = useState<Date | null>(() => getLastBackupAt());
  const [pv, setPv] = useState<{ file: BackupFile; plan: ImportPlan; warnings: string[]; name: string } | null>(null);
  const input = useRef<HTMLInputElement>(null);

  const doExport = async () => {
    setBusy(true); setMsg(null);
    try { const r = await downloadBackup(photos); setLast(getLastBackupAt()); setMsg({ ok: true, text: `Файл ${r.name} сохранён: ${brief(r.counts)}.` }); }
    catch (e) { setMsg({ ok: false, text: `Не удалось выгрузить: ${e instanceof Error ? e.message : String(e)}` }); }
    finally { setBusy(false); }
  };
  const pick = async (f?: File) => {
    if (!f) return;
    setMsg(null); setPv(null);
    try {
      const r = await previewImport(await f.text());
      if (!r.ok) setMsg({ ok: false, text: r.error }); else setPv({ file: r.file, plan: r.plan, warnings: r.warnings, name: f.name });
    } catch (e) { setMsg({ ok: false, text: `Файл не прочитан: ${e instanceof Error ? e.message : String(e)}` }); }
  };
  const doImport = async () => {
    if (!pv) return;
    setBusy(true);
    try { const r = await applyImport(pv.file, getCurrentInitials()); setMsg({ ok: true, text: r.added ? `Добавлено записей: ${r.added}. Существующие не менялись.` : 'Всё из файла уже есть на этом устройстве — ничего не добавлено.' }); setPv(null); }
    catch (e) { setMsg({ ok: false, text: `Не удалось восстановить: ${e instanceof Error ? e.message : String(e)}. Ничего не изменено.` }); }
    finally { setBusy(false); }
  };

  return (
    <section className="setcard" aria-label="Резервная копия">
      <h3>Резервная копия</h3>
      <div className="muted small">Вся база модуля одним файлом: пациенты, сутки, назначения, отметки, инфузии, исходы, журнал правок, нормы и справочники. В файле есть версия схемы и дата.</div>
      <label className="chkrow"><input type="checkbox" checked={photos} onChange={e => setPhotos(e.target.checked)} /><span>Добавить фото (файл станет большим)</span></label>
      <div className="actions" style={{ marginTop: 8 }}>
        <button className="btn pri" disabled={busy} onClick={() => void doExport()}>Выгрузить базу в файл</button>
        <button className="btn sec" disabled={busy} onClick={() => input.current?.click()}>Восстановить из файла…</button>
      </div>
      <input ref={input} type="file" accept="application/json,.json" style={{ display: 'none' }} onChange={e => { void pick(e.target.files?.[0]); e.target.value = ''; }} />
      <div className="muted small" style={{ marginTop: 6 }}>{last ? `Последняя копия на этом устройстве: ${fmt(last)}` : 'На этом устройстве копии ещё не делали'}</div>
      {msg && <div className="info" role="status" style={{ marginTop: 8, borderLeft: `4px solid ${msg.ok ? 'var(--green)' : 'var(--txt)'}` }}>{msg.text}</div>}
      {pv && (
        <div className="info" style={{ marginTop: 8 }} aria-label="Предпросмотр восстановления">
          <div><b>{pv.name}</b></div>
          <div className="muted small">Копия от {pv.file.exportedAt ? fmt(pv.file.exportedAt) : '—'} · схема {pv.file.schemaVersion}{pv.file.includesPhotos ? ' · с фото' : ' · без фото'}</div>
          <table className="pvtab"><tbody>
            <tr className="muted small"><td></td><td>в файле</td><td>добавится</td><td>уже есть</td></tr>
            {pv.plan.rows.map(r => <tr key={r.table}><td>{TABLE_LABELS[r.table]}</td><td>{r.total}</td><td><b>{r.add}</b></td><td className="muted">{r.have}</td></tr>)}
          </tbody></table>
          {pv.warnings.map(w => <div key={w} className="muted small">{w}</div>)}
          <div className="muted small" style={{ marginTop: 6 }}>Будут добавлены только записи, которых нет на этом устройстве. Существующие не перезаписываются и не удаляются.</div>
          <div className="actions">
            <button className="btn pri" disabled={busy || pv.plan.totalAdd === 0} onClick={() => void doImport()}>{pv.plan.totalAdd ? `Добавить ${pv.plan.totalAdd} ${ruCount(pv.plan.totalAdd, 'запись', 'записи', 'записей')}` : 'Добавлять нечего'}</button>
            <button className="btn sec" disabled={busy} onClick={() => setPv(null)}>Отмена</button>
          </div>
        </div>
      )}
    </section>
  );
}
