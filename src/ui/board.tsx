import { clockNow } from '../core/clock';
import { useMemo, useState, type ReactNode } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { db, getDefaultWindow, type MarkEvent, type PatientDay, type Prescription } from '../db/db';
import { rxsOnDay } from '../db/courseApply';
import { buildCatheters } from '../core/catheter';
import { buildBoardPatient, overduePhrase, sortBoard, type BoardPatient } from '../core/board';
import { readBoardWard, saveBoardWard, wardCounts, wardGroups, wardTag, WARDS, type BoardWardFilter } from '../core/ward';
import { dayKeyFor, ruDate, ruDateShort } from '../core/day';
import { CLINIC_NAME, footerLine, formatGeneratedAt, MODULE_VERSION } from '../core/print';
import { currentOutcome } from '../core/outcome';
import { matchesPatient, SearchBox } from './PatientList';
import { isPlannedPatient } from '../core/patientMeta';
import { BrandMark } from './brand';
import { useInitials, useNow, useRefList } from './common';
import { withLegacyFeeding } from '../core/feeding';
import { MarkSheet, MonCellSheet, NeedInitials, ShiftCommentCard } from './sheets';
import { shiftPlan, shiftPlanItems, type PlanType, type ShiftPlanItem } from '../core/plan';
import { OrderSheet } from './OrderSheets';
import { InfusionSheet } from './lifecycle';
import { matchAnesthesiaForPatient, type LiveAnesthesiaCase } from '../core/anesthesiaLive';
import { AnesthesiaLiveBanner, AnesthesiaLiveSheet, useAnesthesiaLive } from './AnesthesiaLiveView';
import './print.css';
import { changeAlerts, changeBadge, type ChangeAlert } from '../core/changeAlerts';
import { SoundToggle, useChangeAlertData, useRemoteChangeChime } from './changeAlerts';

const MARK = `${import.meta.env.BASE_URL}brand/mark.svg`;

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
      if (p.archivedAt || currentOutcome(data.outcomes.filter(o => o.patientId === p.id), data.days.filter(d => d.patientId === p.id))) continue;
      const pdays = data.days.filter(d => d.patientId === p.id && !d.archivedAt).sort((a, b) => b.date.localeCompare(a.date) || b.createdAt.localeCompare(a.createdAt));
      const day = pdays.find(d => d.date === today) ?? pdays[0];
      if (!day) continue;
      const ev = data.events.filter(e => e.patientDayId === day.id);
      const pIds = new Set(pdays.map(d => d.id));
      const catheters = buildCatheters(data.events.filter(e => e.kind === 'catheter' && pIds.has(e.patientDayId)));
      out.push(buildBoardPatient({ patient: p, day, rxs: rxsOnDay(day, data.rxs, data.days), events: withLegacyFeeding(ev), now, today, defaultWindow: win, catheters, feedEvents: data.events.filter(e => e.rowId === 'feed' && data.days.some(d => d.id === e.patientDayId && d.patientId === p.id)) }));
    }
    return sortBoard(out);
  }, [data, now, today, win]);
  const ownerById = useMemo(() => new Map((data?.patients ?? []).map(p => [p.id, p.ownerName ?? ''])), [data]);
  return { rows, ownerById, today, loading: data === undefined, data };
}

function BoardCard({ r, anes, alerts = [], onOpen, onViewAnes }: { r: ReturnType<typeof useBoardRows>['rows'][number]; anes: LiveAnesthesiaCase | null; onOpen: (dayId: string) => void; onViewAnes: (c: LiveAnesthesiaCase) => void; alerts?: ChangeAlert[] }) {
  const tag = wardTag(r.ward);
  return (
    <div className={'card pcard ' + (r.planned ? 'planned' : 'sev-' + (r.severity || 'none')) + ' board-row'}>
      <button style={{ textAlign: 'left', width: '100%' }} onClick={() => onOpen(r.dayId)}>
        <div className="row1">
          <b>{r.name}</b>
          <span className="muted">{r.species}</span>
          {r.planned ? <span className="pill notice" style={{ marginLeft: 'auto' }}>Запланирован</span>
            : r.overdue > 0 && <span className="ovd" style={{ marginLeft: 'auto' }}><b>⏱ {r.overdue} просрочено</b></span>}
          {!r.planned && <span className={r.severity === 'red' ? 'tag sev-critical-label' : 'tag'} style={{ marginLeft: r.overdue > 0 ? 8 : 'auto' }}>{r.severityText}</span>}
          {r.feedBan && <span className="tag feedban-tag">{r.feedBan}</span>}
          <span className={'wardtag' + (tag.strong ? ' inf' : '') + (tag.muted ? ' none' : '')}>{tag.icon ? <span aria-hidden="true">{tag.icon} </span> : null}{tag.text}</span>
        </div>
        <div className="board-meta">
          {!r.isToday && <span className="tag">лист {ruDateShort(r.dayDate)}</span>}
          {r.overdueList.length > 0 && <span>{overduePhrase(r.overdueList)}</span>}
          {r.planned ? <span className="muted">Ожидает поступления в ОРИТ</span> : r.soon ? <span>скоро: {r.soon.drug} {r.soon.time}</span> : <span className="muted">в ближайшие 2 ч введений нет</span>}
        </div>
        {r.futureWarning && <div className="board-note"><b>{r.futureWarning}</b></div>}
        {alerts.length > 0 && <div style={{ marginTop: 6 }}><span className="pill amber">{changeBadge(alerts)}</span></div>}
        {r.catheter && <div className="board-cath">{r.catheter}</div>}
        {r.pain && <div className="muted board-pain">боль · {r.pain.time} · {r.pain.text}</div>}
        {(r.notes.at(-1) || r.handoverNote.trim()) && <div className="board-note">{r.notes.at(-1) || r.handoverNote}</div>}
        {!r.ward && <div className="muted small">Откройте шапку листа и выберите стационар.</div>}
      </button>
      {anes && <AnesthesiaLiveBanner c={anes} compact onView={() => onViewAnes(anes)} />}
    </div>
  );
}

export function BoardScreen({ onOpen, onList, onHandover, topRight }: {
  onOpen: (dayId: string) => void;
  onList: () => void;
  onHandover: () => void;
  topRight: ReactNode;
}) {
  const now = useNow();
  const { rows: allRows, ownerById, today, loading, data } = useBoardRows(now);
  const alertData = useChangeAlertData();
  const alertsFor = (dayId: string) => { const d = data?.days.find(x => x.id === dayId); return d && alertData && !d.closedAt ? changeAlerts(d, alertData.rxs, alertData.edits, alertData.infEvents, alertData.events, now) : []; };
  useRemoteChangeChime(data && alertData ? allRows.flatMap(r => alertsFor(r.dayId)) : undefined);
  const [q, setQ] = useState('');
  const hit = (pid: string, name: string) => { const p = data?.patients.find(x => x.id === pid); return matchesPatient({ name, code: p?.code ?? '', ownerName: ownerById.get(pid) }, q); };
  const rows = allRows.filter(r => hit(r.patientId, r.name));
  const closedHits = q.trim() && data ? data.patients.filter(p => !p.archivedAt && currentOutcome(data.outcomes.filter(o => o.patientId === p.id), data.days.filter(d => d.patientId === p.id)) && matchesPatient(p, q)).map(p => ({ p, day: data.days.filter(d => d.patientId === p.id && !d.archivedAt).sort((a, b) => b.date.localeCompare(a.date))[0] })).filter(x => x.day) : [];
  const { cases: anesCases } = useAnesthesiaLive();
  const [viewAnes, setViewAnes] = useState<LiveAnesthesiaCase | null>(null);
  const [filter, setFilterRaw] = useState<BoardWardFilter>(() => readBoardWard());
  const setFilter = (v: BoardWardFilter) => { setFilterRaw(v); saveBoardWard(v); };
  const counts = useMemo(() => wardCounts(rows), [rows]);
  const groups = wardGroups(rows, filter);
  const wardName = filter === 'all' ? '' : WARDS.find(w => w.id === filter)?.label ?? '';
  const tabs: { id: BoardWardFilter; label: string }[] = [{ id: 'all', label: 'Все' }, ...WARDS];
  return (
    <>
      <div className="top"><BrandMark /><h1>Доска отделения</h1><SoundToggle />{topRight}</div>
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
        <SearchBox value={q} onChange={setQ} placeholder="Поиск: кличка, код, владелец" />
        <div className="wardbar" role="tablist" aria-label="Стационары">
          {tabs.map(w => (
            <button key={w.id} type="button" role="tab" aria-selected={filter === w.id} className={'btn ' + (filter === w.id ? 'pri' : 'sec')} onClick={() => setFilter(w.id)}>
              {w.label} <span className="wardn">{counts[w.id]}</span>
            </button>
          ))}
        </div>
        {loading && <div className="muted">Загрузка…</div>}
        {!loading && allRows.length === 0 && <div className="empty">На доске никого нет.</div>}
        {!loading && allRows.length > 0 && rows.length === 0 && !closedHits.length && <div className="empty">Никого не найдено.</div>}
        {closedHits.length > 0 && <div className="wardgroup"><div className="h"><span>В закрытых картах · {closedHits.length}</span></div><div className="plist">{closedHits.map(({ p, day }) => <button key={p.id} className="card pcard closed" style={{ textAlign: 'left', minHeight: 44 }} onClick={() => onOpen(day!.id)}><div className="row1"><b>{p.name || 'Без клички'}</b><span className="muted">{p.species}</span>{p.code && <span className="tag">{p.code}</span>}{p.ownerName && <span className="tag">{p.ownerName}</span>}</div></button>)}</div></div>}
        {!loading && rows.length > 0 && filter !== 'all' && counts[filter] === 0 && <div className="empty">В стационаре «{wardName}» никого нет.</div>}
        {groups.map(g => (
          <div key={g.ward || 'none'} className="wardgroup">
            {(filter === 'all' || !g.ward) && <div className="h"><span>{g.title} · {g.rows.length}</span></div>}
            <div className="plist board-list">
              {g.rows.map(r => <BoardCard key={r.dayId} r={r} anes={matchAnesthesiaForPatient(anesCases, { id: r.patientId, name: r.name, species: r.species, ownerName: ownerById.get(r.patientId) })} alerts={alertsFor(r.dayId)} onOpen={onOpen} onViewAnes={setViewAnes} />)}
            </div>
          </div>
        ))}
      </div>
      {viewAnes && <AnesthesiaLiveSheet caseId={viewAnes.id} initialCase={viewAnes} onClose={() => setViewAnes(null)} />}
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
  const [printAt, setPrintAt] = useState(() => clockNow());
  const onPrint = () => {
    setPrintAt(clockNow());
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

function HandoverCard({ row, onOpen }: { row: BoardPatient; me: string; onOpen: (id: string) => void }) {
  const active = row.rxs.filter(r => !r.cancelled);
  return (
    <div className={`card pcard sev-${row.severity || 'none'}`}>
      <button style={{ textAlign: 'left' }} onClick={() => onOpen(row.dayId)}>
        <div className="row1"><b>{row.name}</b><span className="muted">{row.species}</span><span className={row.severity === 'red' ? 'tag sev-critical-label' : 'tag'} style={{ marginLeft: 'auto' }}>{row.severityText}</span></div>
        {row.problems && <div style={{ marginTop: 4 }}>{row.problems}</div>}
      </button>
      {active.length > 0 && (
        <div className="handover-block">
          <div className="muted">Назначения</div>
          <ul>{active.map(r => <li key={r.id}>{r.line}{r.course ? ` · ${r.course}` : ''}</li>)}</ul>
        </div>
      )}
      {row.futureWarning && <div className="handover-block"><b>{row.futureWarning}</b></div>}
      {(row.overdueList.length > 0 || row.skipped.length > 0) && (
        <div className="handover-block">
          <div className="muted">Просрочено и пропущено за эти сутки (12:00–11:00)</div>
          <ul>
            {row.overdueList.map((x, i) => <li key={'o' + i}><span className="sum-late" style={{ whiteSpace: 'normal' }}>⏱ просрочено · {x.time} · {x.label}</span></li>)}
            {row.skipped.map((x, i) => <li key={'s' + i}>! пропущено · {x.time} · {x.label}{x.author ? ` · ${x.author}` : ''}</li>)}
          </ul>
        </div>
      )}
      {row.overdueList.length === 0 && row.skipped.length === 0 && <div className="muted">Просрочек и пропусков за эти сутки нет.</div>}
      <ShiftCommentCard day={{ id: row.dayId, date: row.dayDate, handoverNote: row.handoverNote }} />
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
                {r.futureWarning && <p><b>{r.futureWarning}</b></p>}
                <p>На что обратить внимание: {[r.handoverNote.trim(), ...r.notes].filter(Boolean).join('; ') || '________'}</p>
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

/** «План смены»: незакрытые задачи всех активных пациентов на текущих сутках. */
export function PlanScreen({ onOpen, onList, topRight }: { onOpen: (dayId: string) => void; onList: () => void; topRight: ReactNode }) {
  const now = useNow();
  const today = dayKeyFor(now);
  const win = getDefaultWindow();
  const drugs = useRefList('drugs');
  const syncTick = useLiveQuery(() => db.kv.get('syncTick'), []);
  const data = useLiveQuery(async () => {
    const [patients, days, rxs, events, outcomes] = await Promise.all([
      db.patients.toArray(), db.days.toArray(), db.prescriptions.toArray(), db.events.toArray(), db.outcomes.toArray(),
    ]);
    return { patients, days, rxs, events, outcomes };
  }, [syncTick?.value]);
  const [open, setOpen] = useState<ShiftPlanItem | null>(null);
  const [ward, setWardRaw] = useState<BoardWardFilter>(() => readBoardWard());
  const setWard = (v: BoardWardFilter) => { setWardRaw(v); saveBoardWard(v); };
  const [type, setType] = useState<PlanType>('all');
  const ctx = useMemo(() => data ? shiftPlanItems(data, now, win, drugs) : null, [data, now, win, drugs]);
  const groups = useMemo(() => shiftPlan(ctx?.items ?? [], ward, type, today, now), [ctx, ward, type, today, now]);
  const c = open && ctx?.contexts.get(open.dayId);
  const close = () => setOpen(null);
  const types: [PlanType, string][] = [['all', 'Все'], ['drugs', 'Препараты'], ['labs', 'Анализы'], ['reassess', 'Переоценка']];
  return (
    <>
      <div className="top"><BrandMark /><h1>План смены</h1>{topRight}</div>
      <div className="main shift-plan">
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', margin: '0 4px 8px', gap: 8 }}>
          <span className="muted dayrange">Сутки {ruDateShort(today)} · <span className="nowrap">12:00–11:00</span></span>
          <button className="link shift-back" type="button" onClick={onList}>Пациенты</button>
        </div>
        <div className="seg shift-filter" role="group" aria-label="Стационар">
          {([{ id: 'all', label: 'Все' }, ...WARDS] as { id: BoardWardFilter; label: string }[]).map(w =>
            <button type="button" key={w.id} className={ward === w.id ? 'on' : ''} aria-pressed={ward === w.id} onClick={() => setWard(w.id)}>{w.label}</button>)}
        </div>
        <div className="seg shift-filter" role="group" aria-label="Тип задачи">
          {types.map(([id, label]) =>
            <button type="button" key={id} className={type === id ? 'on' : ''} aria-pressed={type === id} onClick={() => setType(id)}>{label}</button>)}
        </div>
        <NeedInitials />
        {data === undefined && <div className="muted">Загрузка…</div>}
        {data && groups.length === 0 && <div className="empty">Нет задач</div>}
        {groups.map(h => <section key={h.slot}>
          <h2 className="plan-h">{h.time}{h.current ? ' · сейчас' : ''}</h2>
          <div className="card shift-hour">
            {h.items.length === 0 && <div className="shift-row muted">—</div>}
            {h.items.map(it => (
              <div key={it.key} className={'shift-row' + (it.overdue ? ' late' : '')}>
                <span className={it.overdue ? 'sum-late shift-time' : 'shift-time'}>{it.overdue ? '⏱ ' : ''}{it.time}</span>
                <div className="shift-task">
                  <button type="button" className="shift-patient" onClick={() => onOpen(it.dayId)}><b>{it.patient}</b><span className="muted">{it.location}</span></button>
                  <div>{it.label}{it.wait && <> <span className="pill amber">Ждёт врача</span></>}</div>
                </div>
                <button type="button" className="shift-done" aria-label={'Отметить: ' + it.patient + ' · ' + it.label} onClick={() => setOpen(it)}>✓</button>
              </div>
            ))}
          </div>
        </section>)}
      </div>
      {open && c && open.kind === 'rx' && <MarkSheet key={open.key} day={c.day} task={{ kind: 'rx', rowId: open.rowId, slot: open.slot }} rxs={c.rxs} events={c.events} weightKg={c.weightKg} now={now} win={win} onClose={close} onNext={close} />}
      {open && c && open.kind === 'mon' && <MonCellSheet key={open.key} day={c.day} rowId={open.rowId} slot={open.slot} events={c.events} feedEvents={data!.events.filter(e => e.rowId === 'feed' && data!.days.some(d => d.id === e.patientDayId && d.patientId === c.day.patientId))} species={c.species} weightKg={c.weightKg} onClose={close} onFreq={() => { close(); onOpen(open.dayId); }} />}
      {open && c && open.kind === 'order' && (open.infusionId
        ? <InfusionSheet key={open.key} day={c.day} infusionId={open.infusionId} weightKg={c.weightKg} locked={!!c.day.closedAt} focusOrderId={open.rowId} onClose={close} />
        : <OrderSheet key={open.key} day={c.day} orderId={open.rowId} events={c.events} now={now} win={win} onOpen={id => setOpen({ ...open, key: 'ord:' + open.dayId + ':' + id, rowId: id })} onClose={close} />)}
    </>
  );
}
