import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { db, getDefaultWindow, updateWithLog } from '../db/db';
import { rxsOnDay } from '../db/courseApply';
import { buildCatheters } from '../core/catheter';
import { buildBoardPatient, overduePhrase, sortBoard, type BoardPatient } from '../core/board';
import { readBoardWard, saveBoardWard, wardCounts, wardGroups, wardTag, WARDS, type BoardWardFilter } from '../core/ward';
import { dayKeyFor, ruDate, ruDateShort } from '../core/day';
import { CLINIC_NAME, footerLine, formatGeneratedAt, MODULE_VERSION } from '../core/print';
import { activeOutcome } from '../core/outcome';
import { BrandMark } from './brand';
import { useInitials, useNow } from './common';
import { NeedInitials } from './sheets';
import './print.css';

const MARK = `${import.meta.env.BASE_URL}brand/mark-flat.svg`;

function useBoardRows(now: Date) {
  const syncTick = useLiveQuery(() => db.kv.get('syncTick'), []);
  const today = dayKeyFor(now);
  const win = getDefaultWindow();
  const data = useLiveQuery(async () => {
    const [patients, days, rxs, events, outcomes] = await Promise.all([
      db.patients.toArray(), db.days.toArray(), db.prescriptions.toArray(), db.events.toArray(), db.outcomes.toArray(),
    ]);
    return { patients, days, rxs, events, outcomes };
  }, [syncTick?.value]);
  const rows = useMemo(() => {
    if (!data) return [];
    const out: BoardPatient[] = [];
    for (const p of data.patients) {
      if (activeOutcome(data.outcomes.filter(o => o.patientId === p.id))) continue;
      const pdays = data.days.filter(d => d.patientId === p.id).sort((a, b) => b.date.localeCompare(a.date) || b.createdAt.localeCompare(a.createdAt));
      const day = pdays.find(d => d.date === today) ?? pdays[0];
      if (!day) continue;
      const ev = data.events.filter(e => e.patientDayId === day.id);
      const pIds = new Set(pdays.map(d => d.id));
      const catheters = buildCatheters(data.events.filter(e => e.kind === 'catheter' && pIds.has(e.patientDayId)));
      out.push(buildBoardPatient({ patient: p, day, rxs: rxsOnDay(day, data.rxs, data.days), events: ev, now, today, defaultWindow: win, catheters }));
    }
    return sortBoard(out);
  }, [data, now, today, win]);
  return { rows, today, loading: data === undefined };
}

function BoardCard({ r, onOpen }: { r: ReturnType<typeof useBoardRows>['rows'][number]; onOpen: (dayId: string) => void }) {
  const tag = wardTag(r.ward);
  return (
    <button className={'card pcard sev-' + (r.severity || 'none') + ' board-row'} style={{ textAlign: 'left' }} onClick={() => onOpen(r.dayId)}>
      <div className="row1">
        <b>{r.name}</b>
        <span className="muted">{r.species}</span>
        {r.overdue > 0 && <span className="ovd" style={{ marginLeft: 'auto' }}><b>⏱ {r.overdue} просрочено</b></span>}
        <span className="tag" style={{ marginLeft: r.overdue > 0 ? 8 : 'auto' }}>{r.severityText}</span>
        <span className={'wardtag' + (tag.strong ? ' inf' : '') + (tag.muted ? ' none' : '')}>{tag.icon ? <span aria-hidden="true">{tag.icon} </span> : null}{tag.text}</span>
      </div>
      <div className="board-meta">
        {!r.isToday && <span className="tag">лист {ruDateShort(r.dayDate)}</span>}
        {r.overdueList.length > 0 && <span>{overduePhrase(r.overdueList)}</span>}
        {r.soon ? <span>скоро: {r.soon.drug} {r.soon.time}</span> : <span className="muted">в ближайшие 2 ч введений нет</span>}
      </div>
      {r.catheter && <div className="board-cath">{r.catheter}</div>}
      {r.pain && <div className="muted board-pain">боль · {r.pain.time} · {r.pain.text}</div>}
      {r.handoverNote.trim() && <div className="board-note">{r.handoverNote}</div>}
      {!r.ward && <div className="muted small">Откройте шапку листа и выберите стационар.</div>}
    </button>
  );
}

export function BoardScreen({ onOpen, onList, onHandover, topRight }: {
  onOpen: (dayId: string) => void;
  onList: () => void;
  onHandover: () => void;
  topRight: ReactNode;
}) {
  const now = useNow();
  const { rows, today, loading } = useBoardRows(now);
  const [filter, setFilterRaw] = useState<BoardWardFilter>(() => readBoardWard());
  const setFilter = (v: BoardWardFilter) => { setFilterRaw(v); saveBoardWard(v); };
  const counts = useMemo(() => wardCounts(rows), [rows]);
  const groups = wardGroups(rows, filter);
  const wardName = filter === 'all' ? '' : WARDS.find(w => w.id === filter)?.label ?? '';
  const tabs: { id: BoardWardFilter; label: string }[] = [{ id: 'all', label: 'Все' }, ...WARDS];
  return (
    <>
      <div className="top"><BrandMark /><h1>Доска отделения</h1>{topRight}</div>
      <div className="main">
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', margin: '4px 4px 14px', gap: 8, flexWrap: 'wrap' }}>
          <span className="muted dayrange">
            <span className="full">Сутки {ruDate(today)} · <span className="nowrap">12:00–11:00</span></span>
            <span className="short">Сутки {ruDateShort(today)} · <span className="nowrap">12–11</span></span>
          </span>
          <div style={{ display: 'flex', gap: 12, alignItems: 'center' }}>
            <button className="link" type="button" onClick={onList}>Пациенты</button>
            <button className="btn sec" type="button" onClick={onHandover}>Передача смены</button>
          </div>
        </div>
        <div className="wardbar" role="tablist" aria-label="Стационары">
          {tabs.map(w => (
            <button key={w.id} type="button" role="tab" aria-selected={filter === w.id} className={'btn ' + (filter === w.id ? 'pri' : 'sec')} onClick={() => setFilter(w.id)}>
              {w.label} <span className="wardn">{counts[w.id]}</span>
            </button>
          ))}
        </div>
        {loading && <div className="muted">Загрузка…</div>}
        {!loading && rows.length === 0 && <div className="empty">На доске никого нет.</div>}
        {!loading && rows.length > 0 && filter !== 'all' && counts[filter] === 0 && <div className="empty">В стационаре «{wardName}» никого нет.</div>}
        {groups.map(g => (
          <div key={g.ward || 'none'} className="wardgroup">
            {(filter === 'all' || !g.ward) && <div className="h"><span>{g.title} · {g.rows.length}</span></div>}
            <div className="plist board-list">
              {g.rows.map(r => <BoardCard key={r.dayId} r={r} onOpen={onOpen} />)}
            </div>
          </div>
        ))}
      </div>
    </>
  );
}

export function HandoverScreen({ onOpen, onBoard, topRight }: {
  onOpen: (dayId: string) => void;
  onBoard: () => void;
  topRight: ReactNode;
}) {
  const now = useNow();
  const { rows, today, loading } = useBoardRows(now);
  const [me] = useInitials();
  const [printAt, setPrintAt] = useState(() => new Date());
  const onPrint = () => {
    setPrintAt(new Date());
    requestAnimationFrame(() => requestAnimationFrame(() => window.print()));
  };

  return (
    <>
      <div className="no-print">
        <div className="top"><BrandMark /><h1>Передача смены</h1>{topRight}</div>
        <div className="main">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', margin: '4px 4px 14px', gap: 8, flexWrap: 'wrap' }}>
            <span className="muted dayrange">
              <span className="full">Сутки {ruDate(today)} · <span className="nowrap">12:00–11:00</span></span>
              <span className="short">Сутки {ruDateShort(today)} · <span className="nowrap">12–11</span></span>
            </span>
            <div style={{ display: 'flex', gap: 12, alignItems: 'center' }}>
              <button className="link" type="button" onClick={onBoard}>Доска</button>
              <button className="link" type="button" onClick={onPrint} aria-label="Печать или сохранить как PDF">PDF</button>
            </div>
          </div>
          <NeedInitials />
          {loading && <div className="muted">Загрузка…</div>}
          {!loading && rows.length === 0 && <div className="empty">Пациентов для передачи нет.</div>}
          <div className="plist handover-list">
            {rows.map(r => <HandoverCard key={r.dayId} row={r} me={me} onOpen={onOpen} />)}
          </div>
        </div>
      </div>
      <HandoverPrint rows={rows} today={today} generatedAt={printAt} />
    </>
  );
}

function HandoverCard({ row, me, onOpen }: { row: BoardPatient; me: string; onOpen: (id: string) => void }) {
  const [note, setNote] = useState(row.handoverNote);
  const [saved, setSaved] = useState(false);
  const noteRef = useRef(note);
  noteRef.current = note;
  const persist = async (value: string) => {
    if (!me) return;
    const rec = await db.days.get(row.dayId);
    if (!rec) return;
    if ((rec.handoverNote ?? '') === value) return;
    await updateWithLog(db.days, 'сутки', rec.id, rec, { handoverNote: value }, me);
    setSaved(true);
  };
  useEffect(() => {
    if (!me) return;
    if (note === row.handoverNote) return;
    setSaved(false);
    const t = setTimeout(() => { void persist(note); }, 700);
    return () => clearTimeout(t);
  }, [note, me, row.handoverNote, row.dayId]);
  useEffect(() => () => {
    const v = noteRef.current;
    if (me && v !== row.handoverNote) void persist(v);
  }, []);
  const active = row.rxs.filter(r => !r.cancelled);
  return (
    <div className={`card pcard sev-${row.severity || 'none'}`}>
      <button style={{ textAlign: 'left' }} onClick={() => onOpen(row.dayId)}>
        <div className="row1"><b>{row.name}</b><span className="muted">{row.species}</span><span className="tag" style={{ marginLeft: 'auto' }}>{row.severityText}</span></div>
        {row.problems && <div style={{ marginTop: 4 }}>{row.problems}</div>}
      </button>
      {active.length > 0 && (
        <div className="handover-block">
          <div className="muted">Назначения</div>
          <ul>{active.map(r => <li key={r.id}>{r.line}{r.course ? ` · ${r.course}` : ''}</li>)}</ul>
        </div>
      )}
      {(row.overdueList.length > 0 || row.skipped.length > 0) && (
        <div className="handover-block">
          <div className="muted">Просрочено и пропущено за эти сутки (12:00–11:00)</div>
          <ul>
            {row.overdueList.map((x, i) => <li key={'o' + i}>! просрочено · {x.time} · {x.label}</li>)}
            {row.skipped.map((x, i) => <li key={'s' + i}>! пропущено · {x.time} · {x.label}{x.author ? ` · ${x.author}` : ''}</li>)}
          </ul>
        </div>
      )}
      {row.overdueList.length === 0 && row.skipped.length === 0 && <div className="muted">Просрочек и пропусков за эти сутки нет.</div>}
      <label className="handover-note">
        <span>На что обратить внимание{saved ? <small className="handover-saved"> сохранено ✓</small> : null}</span>
        <textarea value={note} onChange={e => setNote(e.target.value)} rows={3} />
      </label>
    </div>
  );
}

const CARD_H = 70;
const PAGE_BODY = 210 - 8 - 16 - 12 - 14; // landscape, strip + footer

function handoverPages(rows: BoardPatient[], generatedAt: string, version: string) {
  const per = Math.max(1, Math.floor(PAGE_BODY / CARD_H));
  const pages: BoardPatient[][] = [];
  for (let i = 0; i < rows.length; i += per) pages.push(rows.slice(i, i + per));
  if (!pages.length) pages.push([]);
  return pages.map((list, i) => ({ page: i + 1, total: pages.length, rows: list, footer: footerLine(generatedAt, version, i + 1, pages.length) }));
}

function HandoverPrint({ rows, today, generatedAt }: { rows: BoardPatient[]; today: string; generatedAt: Date }) {
  const when = formatGeneratedAt(generatedAt);
  const pages = handoverPages(rows, when, MODULE_VERSION);
  return (
    <div className="print-root" aria-hidden="true" lang="ru">
      {pages.map(p => (
        <section className="print-page" key={p.page}>
          <header className="print-strip">
            <img src={MARK} alt="" />
            <span className="clinic">{CLINIC_NAME}</span>
            <span className="bits">
              <span className="name">Передача смены</span>
              <span>сутки {ruDateShort(today)} 12:00 – … 11:00</span>
            </span>
          </header>
          <div className="print-blocks">
            {p.rows.length === 0 && <p>Пациентов нет.</p>}
            {p.rows.map(r => (
              <div key={r.dayId} className="handover-print-card">
                <p><b>{r.name}</b> · {r.species} · {r.severityText}{r.problems ? ` · ${r.problems}` : ''}{!r.isToday ? ` · лист ${ruDateShort(r.dayDate)}` : ''}</p>
                {r.rxs.filter(x => !x.cancelled).length > 0 && (
                  <p>Назначения: {r.rxs.filter(x => !x.cancelled).map(x => `${x.line}${x.course ? ` (${x.course})` : ''}`).join('; ')}</p>
                )}
                {(r.overdueList.length > 0 || r.skipped.length > 0) ? (
                  <p>За эти сутки: {[
                    ...r.overdueList.map(x => `! просрочено ${x.time} ${x.label}`),
                    ...r.skipped.map(x => `! пропущено ${x.time} ${x.label}`),
                  ].join('; ')}</p>
                ) : <p>Просрочек и пропусков за эти сутки нет.</p>}
                <p>На что обратить внимание: {r.handoverNote.trim() || '________'}</p>
              </div>
            ))}
          </div>
          <footer className="print-foot">
            <span>{p.footer}</span>
            <span className="sign">Врач ________ / Подпись ________</span>
          </footer>
        </section>
      ))}
    </div>
  );
}
