import { useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { db } from '../db/db';
import { analyzerLabel } from '../core/lab';
import { labKindShort } from '../core/labCatalog';
import { clockNowMs } from '../core/clock';
import { changeText, ocrCsv, ocrHasProblem, statusText, type LabOcrLog } from '../core/labOcrLog';
import { OCR_LOG_ENTITY, ocrLogFailed } from './labOcrLog';
import { Sheet } from './common';

function Entry({ l }: { l: LabOcrLog }) {
  const [open, setOpen] = useState(false);
  const problem = ocrHasProblem(l);
  const total = l.recognizedCount + l.unparsed.length;
  const date = new Date(l.at).toLocaleString('ru-RU', { timeZone: 'Europe/Moscow', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
  return (
    <div className="card" style={{ padding: '0 12px', marginBottom: 8, overflowWrap: 'anywhere' }}>
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} style={{ display: 'block', width: '100%', textAlign: 'left', background: 'none', border: 0, color: 'inherit', cursor: 'pointer', minHeight: 44, minWidth: 44, padding: '10px 0', boxSizing: 'border-box' }}>
        <div>
          {date} · {l.code ? 'карта ' + l.code : 'карта без кода'} · {labKindShort(l.kind)}{l.analyzer ? ' / ' + analyzerLabel(l.analyzer) : ''} ·{' '}
          {l.status === 'saved' ? (l.accepted ?? 0) : 0}/{total} принято <span aria-hidden="true">{open ? '▲' : '▼'}</span>
        </div>
        <div className="small muted" style={{ marginTop: 4 }}>
          {l.initials || 'без инициалов'} · распознано {l.recognizedCount} · исправлено врачом {l.changes.length} · {statusText(l.status)}
          {problem && <> · <b style={{ color: 'var(--txt)', fontSize: 13 }}>
            {[l.error || l.unparsed.some(x => x !== '[данные пациента или владельца скрыты]') ? 'не принято' : '',
              l.changes.length ? 'исправлено' : ''].filter(Boolean).join(', ')}
          </b></>}
        </div>
      </button>
{open && (
      <div className="small" style={{ padding: '0 0 12px', display: 'grid', gap: 6 }}>
        {l.error && <div><b>не принято:</b> {l.error}</div>}
        {l.changes.map((c, i) => <div key={'c' + i}><b>{changeText(c)}</b></div>)}
        {l.unparsed.length > 0 && <div><b>не принято — не распознано или отброшено:</b>
          <div style={{ whiteSpace: 'pre-wrap' }}>{l.unparsed.join(String.fromCharCode(10))}</div></div>}
        {l.discarded.length > 0 && <div className="muted"><div>Заголовки и строки без значений:</div>
          <div style={{ whiteSpace: 'pre-wrap' }}>{l.discarded.join(String.fromCharCode(10))}</div></div>}
        {!problem && !l.discarded.length && <div className="muted">Расхождений нет.</div>}
        {!problem && l.discarded.length > 0 && <div className="muted">Расхождений в показателях нет.</div>}
      </div>
)}
    </div>
  );
}

export function LabOcrLogSheet({ onClose }: { onClose: () => void }) {
  const [error, setError] = useState('');
  const logs = useLiveQuery(async () => {
    try {
      const rows = await db.edits.orderBy('at').reverse().filter(e => e.entity === OCR_LOG_ENTITY && !!e.labOcr).toArray();
      return rows.map(e => e.labOcr!);
    } catch {
      setError('Не удалось прочитать журнал распознавания.');
      return [] as LabOcrLog[];
    }
  }, []);

  const since = clockNowMs() - 7 * 24 * 3600000;
  const all = logs ?? [];
  const recent = all.filter(l => ocrHasProblem(l) && Date.parse(l.at) >= since);
  const older = all.filter(l => ocrHasProblem(l) && Date.parse(l.at) < since);
  const success = all.filter(l => !ocrHasProblem(l));

  const download = () => {
    try {
      const url = URL.createObjectURL(new Blob([ocrCsv(all, analyzerLabel)], { type: 'text/csv;charset=utf-8' }));
      const a = document.createElement('a');
      a.href = url; a.download = 'lab-ocr-log.csv';
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 2000);
    } catch { setError('Не удалось скачать CSV.'); }
  };

  return (
    <Sheet title="Журнал распознавания анализов" onClose={onClose} draft={false} wide>
      <div className="actions" style={{ marginTop: 0, marginBottom: 12 }}>
        <button className="btn sec" style={{ minHeight: 44, minWidth: 44 }} disabled={!all.length} onClick={download}>Скачать CSV</button>
      </div>
      {(error || ocrLogFailed) && <div className="info" style={{ marginBottom: 10 }}>{error || 'На этом устройстве не удалось записать часть журнала. Сохранение анализов от этого не зависело.'}</div>}
      {!logs ? <div className="muted">Загружаю…</div> : !all.length ? <div className="muted">Попыток распознавания пока нет.</div> : <>
        <div className="h" style={{ marginBottom: 8 }}><span>Сбои за 7 дней ({recent.length})</span></div>
        {recent.length ? recent.map(l => <Entry key={l.attemptId} l={l} />) : <div className="muted" style={{ marginBottom: 8 }}>Сбоев нет.</div>}
        {success.length > 0 && <details>
          <summary style={{ cursor: 'pointer', minHeight: 44, padding: '12px 0', boxSizing: 'border-box' }}>Без расхождений ({success.length})</summary>
          {success.map(l => <Entry key={l.attemptId} l={l} />)}
        </details>}
        {older.length > 0 && <details>
          <summary style={{ cursor: 'pointer', minHeight: 44, padding: '12px 0', boxSizing: 'border-box' }}>Более ранние сбои ({older.length})</summary>
          {older.map(l => <Entry key={l.attemptId} l={l} />)}
        </details>}
      </>}
    </Sheet>
  );
}
