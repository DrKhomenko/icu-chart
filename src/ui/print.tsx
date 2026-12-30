import { isDoneCell } from '../core/futureTime';
import { SEVERITIES } from '../core/severity';
import type { InfEvent, MarkEvent, Outcome, Patient, PatientDay, Prescription } from '../db/db';
import { buildPrintSheet, hourHeadLabels, paginatePrintSheet, type PrintBlock, type PrintCell, type PrintPage, type PrintSheetModel } from '../core/print';
import './print.css';
import { LabBlank } from './LabBlank';

const MARK = `${import.meta.env.BASE_URL}brand/mark.svg`;

export function buildPages(input: {
  day: PatientDay;
  patient: Patient | undefined;
  rxs: Prescription[];
  events: MarkEvent[];
  infEvents: InfEvent[];
  outcome: Outcome | null | undefined;
  now: Date;
  generatedAt: Date;
  defaultWindow: number | null;
  drugs?: { name: string; bolusUnit?: string; criUnit?: string }[];
  anesEvents?: MarkEvent[];
  edits?: import('../db/db').EditLog[];
  catheterEvents?: MarkEvent[];
  feedEvents?: MarkEvent[];
}): { model: PrintSheetModel; pages: PrintPage[] } {
  const model = buildPrintSheet(input);
  return { model, pages: paginatePrintSheet(model) };
}

function softWrap(s: string): string { return s.replace(/([,;])\s*/g, '$1\u200B'); }

function cellClass(c: PrintCell): string {
  const long = (c.text?.length ?? 0) > 8 || (c.sub?.length ?? 0) > 8;
  return [c.night ? 'night' : '', c.third ? 'third' : '', c.oor ? 'oor' : '', c.kind === 'ord-done' ? 'ofilled' : c.kind === 'anes' ? 'afilled' : '', long ? 'wrap' : 'nowrap'].filter(Boolean).join(' ');
}

function CellView(p: { c: PrintCell }) {
  const inner = CellBody(p);
  const late = p.c.late ? <>{inner}<span className="b plate">{p.c.late}</span></> : inner;
  return p.c.future ? <>{late}<span className="b pfuture">{p.c.future}</span></> : late;
}
function CellBody({ c }: { c: PrintCell }) {
  const late = c.late ? <span className="b plate">{c.late}</span> : null;
  const bang = c.bang ? <span className="bang">!</span> : null;
  if (c.kind === 'done' && !isDoneCell(c)) return <><span className="a">⚠ {c.text}</span>{c.sub && <span className="b">{c.sub}</span>}</>;
  if (c.kind === 'done') return <><span className="a">{c.text}</span>{c.sub && <span className="b">{c.sub}</span>}</>;
  if (c.kind === 'skipped') return <>{bang}{bang ? ' ' : ''}<span className="a">{c.text}</span><span className="b">{c.sub || 'проп.'}</span></>;
  if (c.kind === 'discontinued') return <s>отм.</s>;
  if (c.kind === 'overdue') return <span className="bang">!</span>;
  if (c.kind === 'planned') return <span>○</span>;
  if (c.kind === 'ord-open') return <span className="odash"><span className="a">{c.text}</span>{c.sub && <span className="b">{c.sub}</span>}</span>;
  if (c.kind === 'ord-overdue') return <span className="odash">{c.bang ? <span className="bang">!</span> : null}<span className="a">{c.text}</span>{c.sub && <span className="b">{c.sub}</span>}</span>;
  if (c.kind === 'ord-done') {
    const m = c.note ? /^(.*?)\s*(\d{1,2}:\d{2})$/.exec(c.note) : null;
    return <><span className="a">{c.text}</span>{c.note && (m ? <span className="b it">{m[1]}<br />{m[2]}</span> : <span className="b it">{c.note}</span>)}</>;
  }
  if (c.kind === 'ord-skipped') return <><span className="a"><s>{c.text}</s></span>{c.pencil ? <span className="b pen"><svg className="pensvg" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 20l1-4L16 5l3 3L8 19z" fill="none" stroke="#000" strokeWidth="2" strokeLinejoin="round"/><path d="M14 7l3 3" stroke="#000" strokeWidth="2"/></svg></span> : c.sub ? <span className="b">{c.sub}</span> : null}</>;
  if (c.kind === 'anes') return <>{c.text ? <span className="a">{c.text}</span> : null}{c.sub ? <span className="b">{c.sub}</span> : null}</>;
  if (c.kind === 'value') {
    return <>{c.carried ? '← ' : ''}{bang}{bang ? ' ' : ''}{softWrap(c.text)}{c.sub ? <span className="b">{softWrap(c.sub)}</span> : null}</>;
  }
  return bang;
}

function Blocks({ blocks }: { blocks: PrintBlock[] }) {
  if (!blocks.length) return null;
  return (
    <div className="print-blocks">
      {blocks.map((b, i) => {
        if (b.t === 'diet') return <div key={i}><h3>Диета</h3>{b.lines.map((l, j) => <p key={j}>{l}</p>)}</div>;
        if (b.t === 'infusions') return (
          <div key={i}>
            <h3>Инфузии</h3>
            {b.rows.length > 0 && (
              <table className="print-inf">
                <tbody>
                  {b.rows.map((r, j) => <tr key={j}><td>{r.solution}{r.detail ? ` · ${r.detail}` : ''}</td><td className="r">{r.mlText}</td></tr>)}
                  {b.sum ? <tr><td>Введено за сутки</td><td className="r">{b.sum}</td></tr> : null}
                </tbody>
              </table>
            )}
            {b.note ? <p>{b.note}</p> : null}
          </div>
        );
        if (b.t === 'scales') return (
          <div key={i}>
            <h3>Шкалы</h3>
            <ul>
              {b.rows.map((s, j) => (
                <li key={j}>
                  {s.time} · {s.author} · {s.name}{s.total ? `: ${s.total}` : ''}{s.meaning ? ` · ${s.meaning}` : ''}
                  {s.footnotes.length ? ` · ${s.footnotes.join(' · ')}` : ''}
                </li>
              ))}
            </ul>
          </div>
        );
        if (b.t === 'cath') return (
          <div key={i}>
            <h3>Катетеры</h3>
            <ul>{b.lines.map((l, j) => <li key={j}>{l}</li>)}</ul>
          </div>
        );
        if (b.t === 'fluids') return (
          <div key={i}>
            <h3>Жидкостная терапия</h3>
            <ul>{b.lines.map((l, j) => <li key={j}>{l}</li>)}</ul>
          </div>
        );
        if (b.t === 'wards') return (
          <div key={i}>
            <h3>Переводы между стационарами</h3>
            <ul>{b.lines.map((l, j) => <li key={j}>{l}</li>)}</ul>
          </div>
        );
        if (b.t === 'labs') return (
          <div key={i}>
            <h3>Анализы</h3>
            <LabBlank m={b.blank} />
          </div>
        );
        if (b.t === 'notes') return (
          <div key={i}>
            <h3>Заметки</h3>
            <ul>{b.rows.map((n, j) => <li key={j}>{[n.time, n.author, n.text].filter(Boolean).join(' · ')}</li>)}</ul>
          </div>
        );
        return <div key={i}><h3>Исход</h3><p>{b.text}</p></div>;
      })}
    </div>
  );
}

function passportLine(m: PrintSheetModel): string {
  const bits = [
    m.problems && `диагноз: ${m.problems}`,
    m.hospitalDay && `день стац. ${m.hospitalDay}`,
    m.status,
    m.doctor && `врач ${m.doctor}`,
    m.code,
    m.age,
    m.ownerName && `владелец: ${m.ownerName}`,
    m.catheter && `катетер ${m.catheter}`,
    m.chronic && `хронические: ${m.chronic}`,
    m.allergies && `аллергии: ${m.allergies}`,
  ].filter(Boolean);
  return bits.join(' · ');
}

function PageView({ page }: { page: PrintPage }) {
  const m = page.model;
  const hours = hourHeadLabels();
  return (
    <section className="print-page">
      <header className="print-strip">
        <img src={MARK} alt="" />
        <span className="clinic">{m.clinic}</span>
        <span className="bits">
          <span className="name">{m.patientName}</span>
          {m.species ? <span>{m.species}</span> : null}
          <span>{m.weightText}</span>
          <span>{m.dayRange}</span>
          <span className={m.severity === 'Критический' ? 'print-severity-critical' : undefined}>{m.severity}</span>
        </span>
      </header>
      {page.showPassport && (
        <>
          {passportLine(m) ? <div className="print-pass">{passportLine(m)}</div> : null}
          <div className="print-legend">! просрочено или пропущено · ○ запланировано · <s>отм.</s> отменено врачом или при закрытии карты · пунктир — разовое назначение ещё не выполнено (с «!» — просрочено) · <span className="lgfill" aria-hidden="true"></span>заливка — выполнено · <span className="lganes" aria-hidden="true"></span>тёмная полоса — анестезия (время начала и конца в крайних клетках) · <svg className="pensvg" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 20l1-4L16 5l3 3L8 19z" fill="none" stroke="#000" strokeWidth="2" strokeLinejoin="round"/><path d="M14 7l3 3" stroke="#000" strokeWidth="2"/></svg> — не выполнено, есть заметка · ← перенесено с прошлого часа · жирный и ↑↓ — вне нормы (только если нормы уже записаны при вводе) · * МАД вручную · тяжесть: {SEVERITIES.map((x, i) => <span key={x.id}>{i > 0 ? ' / ' : ''}{x.id === 'red' ? <span className="print-severity-critical">{x.label}</span> : x.label}</span>)}</div>
        </>
      )}
      {page.rows.length > 0 && (
        <table className="print-grid">
          {page.showHourHead && (
            <thead>
              <tr>
                <th className="lbl"> </th>
                {hours.map((h, i) => <th key={i} className={(page.rows[0]?.cells[i]?.night ? 'night' : '') + (page.rows[0]?.cells[i]?.third ? ' third' : '')}>{h}</th>)}
              </tr>
            </thead>
          )}
          <tbody>
            {page.rows.map(row => (
              <tr key={row.id} className={row.kind === 'section' ? 'sec' : row.kind === 'order' ? 'ord' : row.cancelled ? 'cx' : ''}>
                <th className="lbl"><div className="n">{row.label}</div>{row.sub ? <div className="s">{row.sub}</div> : null}</th>
                {row.cells.map((c, i) => <td key={i} className={cellClass(c)}>{row.kind === 'section' ? null : <CellView c={c} />}</td>)}
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <Blocks blocks={page.blocks} />
      <footer className="print-foot">
        <span>{page.footer}</span>
        <span className="sign">Врач ________ / Подпись ________</span>
      </footer>
    </section>
  );
}

export function DayPrintView({ pages }: { pages: PrintPage[] }) {
  return (
    <div className="print-root" aria-hidden="true" lang="ru">
      {pages.map(p => <PageView key={p.page} page={p} />)}
    </div>
  );
}
