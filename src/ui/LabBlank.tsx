// Бланк анализов в стиле IDEXX: один компонент для экрана (тёмная/светлая тема) и PDF (всегда светлый).
// Красный разрешён только здесь: отклонение = тёмно-красный + жирный + стрелка (читается и на ч/б принтере).
import { ERROR_TEXT, NO_REF_TEXT, type LabBlankModel, type LabBlankRow } from '../core/labBlank';
import type React from 'react';
import './labBlank.css';

function Scale({ r }: { r: LabBlankRow }) {
  if (r.status === 'error' || r.status === 'text') return null;
  if (r.pos == null) return <span className="lb-noref">{r.refText ? '' : NO_REF_TEXT}</span>;
  const out = r.status === 'high' || r.status === 'low';
  return (
    <div className="lb-scale" role="img" aria-label={r.word || 'в норме'}>
      <span /><span /><span />
      <i className={out ? 'lb-mark out' : 'lb-mark'} style={{ ['--p' as string]: r.pos!.toFixed(4) } as React.CSSProperties} />
    </div>
  );
}

function Row({ r }: { r: LabBlankRow }) {
  if (r.status === 'error') return <tr className="lb-err"><td className="lb-code">{r.code}</td><td colSpan={4}>{ERROR_TEXT}</td></tr>;
  const out = r.status === 'high' || r.status === 'low';
  return (
    <tr className={out ? 'lb-out' : ''}>
      <td className="lb-code">{r.code}</td>
      <td className="lb-val">{r.value}{r.arrow ? <span className="lb-arr"> {r.arrow}</span> : null}</td>
      <td className="lb-unit">{r.unit}</td>
      <td className="lb-ref">
        {r.word ? <b className="lb-word">{r.word}</b> : null}
        {r.refText ? <span>{r.refText}{r.refSource === 'clinic' ? '*' : ''}</span> : <span className="lb-noref">—</span>}
      </td>
      <td className="lb-ind"><Scale r={r} /></td>
    </tr>
  );
}

export function LabBlank({ m }: { m: LabBlankModel }) {
  return (
    <div className="lb">
      <div className="lb-head">
        <span className="lb-name">{m.patientName}</span>
        {[m.species, m.age, m.takenAt].filter(Boolean).map((x, i) => <span key={i}>{x}</span>)}
      </div>
      <table className="lb-t">
        <colgroup><col className="c1" /><col className="c2" /><col className="c3" /><col className="c4" /><col className="c5" /></colgroup>
        <thead><tr><th>Тест</th><th className="lb-val">Результат</th><th>Единицы</th><th>Референс</th><th className="lb-indh"><span>LOW</span><span>NORMAL</span><span>HIGH</span></th></tr></thead>
        {m.sections.map(s => (
          <tbody key={s.title}>
            <tr className="lb-sec"><td colSpan={5}><b>{s.title}</b>{s.device ? <span className="lb-dev">{s.device}</span> : null}</td></tr>
            {s.rows.map((r, i) => <Row key={i} r={r} />)}
          </tbody>
        ))}
      </table>
      {m.clinicNorms ? <div className="lb-foot">* норма из утверждённой таблицы клиники; без звёздочки — с бланка прибора</div> : null}
    </div>
  );
}
