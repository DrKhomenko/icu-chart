import { blockedForBilling, futureTimeText, futureWarningFor } from '../core/futureTime';
import { EnoteExportSheet } from './EnoteExportSheet';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { labCellText } from '../core/print';
import { useLiveQuery } from 'dexie-react-hooks';
import { CANCEL_REASON_LABEL, addInfEvent, db, getDefaultWindow, livePhotos, lateEntryText, updateWithLog, type MarkEvent, type Outcome, type Patient, type PatientDay, type Photo, type PlannedInfusion, type Prescription } from '../db/db';
import { isPlannedPatient, normalizePhoneHref } from '../core/patientMeta';
import { askManualBilling, ensureCoursesOnDay, rxsOnDay, setRxBilled } from '../db/courseApply';
import { courseCounterText, isLastCourseDay, isMultiDayCourse, weightChanged } from '../core/course';
import { clinicAt, clinicLocale, clinicClock, DAY_START_HOUR, catheterDay, catheterPlaceLabel, dayStart, ymd, hhmm, hourLabel, isNightSlot, isThirdHour, minutesIntoDay, ruDate, ruDateShort, SLOTS, slotIndexOf, dayDisplayStart, visibleSlots, hourRowOffset } from '../core/day';
import { crtShort, mucosaColor, parseMucosa, rxParts, showPm, type Mucosa, type RxLike } from '../core/lists';
import { dayTime, monSlots, rowFreqLabel, rxSlots, stateOf, discontinuedDose, inactiveDose, stoppedNote, withCancelReasons, type Task } from '../core/compute';
import { urineCellDisplay } from '../core/urine';
import { MON_ROWS } from '../core/rows';
import { feedBanInSlot, FEED_MON_ROW, legacyFeedingOther, withLegacyFeeding } from '../core/feeding';
import { severityLabel, severityOf } from '../core/severity';
import { groupLabel, groupOf } from '../core/norms';
import type { CellState } from '../core/state';
import type { MonValue } from '../core/carry';
import { ageText } from '../core/age';
import { outcomeForDay, outcomeLabel } from '../core/outcome';
import { buildInfusions, fmtMl, infusionTotal, overlapsDay, rateText, segEnd, sumTotals, type InfusionView } from '../core/infusion';
import { InfusionSheet, OutcomeSheet } from './lifecycle';
import { DayNav, DaysSheet } from './DaysSheet';
import { ScaleListCard, ScalePickSheet, ScaleSheet } from './scales';
import { countsByDay, type DayCounts } from '../core/audit';
import { buildPages, DayPrintView } from './print';
import { useInitials, useNow, useRefList, useSaveGuard } from './common';
import { clockNow, clockNowMs } from '../core/clock';
import { isOffFormularyName, OFF_FORMULARY_LABEL } from '../core/formulary';
import { rxVolume } from '../core/volume';
import { changeAlerts } from '../core/changeAlerts';
import { ChangeBanner } from './changeAlerts';
import { PhotoSheet } from './PhotoSheet';
import { HourMenu, OrderCell, OrderPlaceSheet, OrderSheet, pickForCell } from './OrderSheets';
import { infRateMarkerText, isInfRateOrder, liveOrders, orderState, orderTypeOf, ORDER_TYPES, type OrderView } from '../core/orders';
import { GRID_WINDOW_KEY, GRID_ZOOMS, PHONE_QUERY, readGridWindow, readGridZoom, saveGridWindow, saveGridZoom, shiftWindow, windowStart, type GridWindow, type GridZoom } from '../core/zoom';
import { AnesSheet, AnesStartSheet, anesButtonLabel } from './AnesthesiaSheets';
import { activeAnes, anesForDay, anesSpanText, liveAnes, type AnesSeg } from '../core/anesthesia';
import { matchAnesthesiaForPatient } from '../core/anesthesiaLive';
import { AnesthesiaLiveBanner, AnesthesiaLiveSheet, useAnesthesiaLive } from './AnesthesiaLiveView';
import { FreqSheet, HeaderSheet, LabSheet, MarkSheet, MonCellSheet, QuickEntry, ProcSheet, RxSheet, BlockSheet, ShiftCommentCard, WeightSheet } from './sheets';
import { wardLabel, wardMoveText, wardOf } from '../core/ward';
import { CONSCIOUSNESS_SCALE_ID } from '../core/scales';
import { CatheterCard, CatheterRemoveSheet, CatheterSheet, PainQuickSheet } from './PainCath';
import { activeCatheters, buildCatheters, catheterCells, catheterLine, type CatheterView } from '../core/catheter';
import { painBySlot, painScoreText } from '../core/pain';
import { FluidsCard, FluidsSheet } from './FluidsSheet';
import { DaySummary } from './DaySummary';
import { labsBadgeText, pendingLabs } from '../core/summary';
import { feedBanAt, feedBanLabel } from '../core/feeding';
import { formatProcMl, isProcedure, parseProcVolumeMl, procTotalMl } from '../core/procedures';

export type Open =
  | { t: 'header' } | { t: 'weight' } | { t: 'freq'; rowId: string } | { t: 'rx'; rx?: Prescription } | { t: 'proc'; rx?: Prescription }
  | { t: 'hour'; slot: number } | { t: 'orderNew'; slot: number; type?: string } | { t: 'order'; id: string }
  | { t: 'quick'; slot: number } | { t: 'mon'; rowId: string; slot: number } | { t: 'mark'; task: Task } | { t: 'lab'; slot: number } | { t: 'inf'; infusionId: string | null; focusOrderId?: string; prefill?: PlannedInfusion } | { t: 'outcome' } | { t: 'diet' } | { t: 'days' }
  | { t: 'photo'; scope: 'patient' | 'row'; slot?: number; caption?: string }
  | { t: 'anesStart' } | { t: 'anes'; id: string }
  | { t: 'scalepick'; only?: string[]; title?: string } | { t: 'scale'; scaleId?: string; event?: MarkEvent }
  | { t: 'fluids'; step?: number } | { t: 'pain'; slot?: number } | { t: 'cath' } | { t: 'cathRemove'; id: string }
  | null;

/** Просроченное назначение или замер: тёмно-синий кружок с «⏱». */
export function Dot({ st, small, mon }: { st: CellState; small?: boolean; mon?: boolean }) {
  if (st === 'none') return null;
  const ch = st === 'done' ? '✓' : st === 'overdue' ? '⏱' : st === 'skipped' ? '–' : '';
  return <span className={`dot ${st} ${small ? 'sm' : ''} ${mon ? 'mon' : ''}`}>{small ? '' : ch}</span>;
}

export function showValue(v: MonValue | null, rowId = '', flags?: Record<string, 'up' | 'down'>): { main: string; sub?: string; oor: boolean } {
  const ar = (k: string) => (flags?.[k] === 'up' ? ' ↑' : flags?.[k] === 'down' ? ' ↓' : '');
  const oor = !!flags && Object.keys(flags).length > 0;
  if (v == null) return { main: '', oor: false };
  if (typeof v === 'string') return { main: v + ar(rowId), oor };
  return { main: `${v.sys}/${v.dia}${ar('sys') || ar('dia')}`, sub: v.map ? `(${v.map})${v.mapManual ? '*' : ''}${ar('map')}` : undefined, oor };
}

export function DayScreen({ dayId, onBack, onOpen, topRight, target }: { dayId: string; onBack: () => void; onOpen: (id: string) => void; topRight: ReactNode; target?: { slot: number | null; row: string | null } | null }) {
  const now = useNow();
  const [me] = useInitials();
  const drugs = useRefList('drugs');
  const freqs = useRefList('freqs');
  const data = useLiveQuery(async () => {
    const day = await db.days.get(dayId);
    if (!day || day.archivedAt) return null;
    const [patient, events, edits, photos, outcomes, infEvents, rawDays, allEvents, allRxs] = await Promise.all([
      db.patients.get(day.patientId),
      db.events.where('patientDayId').equals(dayId).toArray(), db.edits.where('patientDayId').equals(dayId).reverse().sortBy('at'),
      db.photos.where('patientId').equals(day.patientId).toArray(),
      db.outcomes.where('patientId').equals(day.patientId).toArray(), db.infEvents.where('patientId').equals(day.patientId).toArray(),
      db.days.where('patientId').equals(day.patientId).toArray(),
      db.events.toArray(), db.prescriptions.toArray(),
    ]);
    if (patient?.archivedAt) return null;
    const allDays = rawDays.filter(d => !d.archivedAt);
    const ownDays = new Set(rawDays.map(d => d.id));
    const cancelledIds = allRxs.filter(r => r.cancelledAt && ownDays.has(r.patientDayId)).map(r => r.id);
    const cancelLogs = cancelledIds.length ? await db.edits.where('entityId').anyOf(cancelledIds).filter(e => e.field === 'cancelReason').toArray() : [];
    const viewedRxs = withCancelReasons(allRxs, cancelLogs);
    const rxs = rxsOnDay(day, viewedRxs, allDays).slice().sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    return { day, patient, rxs, events: withLegacyFeeding(events), edits, photos: livePhotos(photos), outcomes, infEvents, allDays, allEvents, allRxs: viewedRxs };
  }, [dayId]);
  const [open, setOpenRaw] = useState<Open>(null);
  const [showLog, setShowLog] = useState(false);
  const [summary, setSummary] = useState(false);
  const [labTarget, setLabTarget] = useState<{ slot: number | null; row: string | null } | null>(null);
  useEffect(() => { if (target) { setSummary(false); setLabTarget(null); } }, [target]);
  const [zoom, setZoom] = useState<GridZoom>(readGridZoom);
  const { cases: anesLiveCases } = useAnesthesiaLive();
  const [viewLiveAnes, setViewLiveAnes] = useState(false);
  const [printAt, setPrintAt] = useState(() => clockNow());
  const [enote, setEnote] = useState(false);
  const win = getDefaultWindow();
  const syncTick = useLiveQuery(() => db.kv.get('syncTick'), []);
  useEffect(() => {
    let alive = true;
    void (async () => {
      const d = await db.days.get(dayId);
      if (d && alive) await ensureCoursesOnDay(d);
    })();
    return () => { alive = false; };
  }, [dayId, syncTick?.value]);
  if (data === undefined) return null;
  if (data === null) return <div className="main"><button className="back" onClick={onBack}>‹ Пациенты</button><div className="empty">Лист не найден</div></div>;
  const { day, patient, rxs, events, edits, photos, outcomes, infEvents, allDays, allEvents, allRxs } = data;
  const dayCounts = countsByDay(allDays, allEvents, allRxs, infEvents);
  const outcome = outcomeForDay(day, allDays, outcomes);
  const patientDayIds = new Set(allDays.map(d => d.id));
  const catheters = buildCatheters(allEvents.filter(e => e.kind === 'catheter' && patientDayIds.has(e.patientDayId)));
  const activeCaths = activeCatheters(catheters, now);
  const locked = !!outcome || !!day.closedAt;
  const labsPending = pendingLabs(day, events, now, locked);
  // После исхода открываются только шапка (правка), исход (просмотр/отмена) и инфузия (просмотр).
  const setOpen = (o: Open) => { if (locked && o && !['header', 'outcome', 'inf', 'days', 'scale', 'anes'].includes(o.t)) return; setOpenRaw(o); };
  const dayFrom = dayStart(day.date).getTime(), dayTo = dayFrom + 24 * 3600000;
  const dayIds = new Set(allDays.map(d => d.id));
  const anesEvents = allEvents.filter(e => e.kind === 'anesthesia' && dayIds.has(e.patientDayId));
  const anesViews = liveAnes(anesEvents);
  const anesSegs = anesForDay(anesEvents, dayIds, day.date, now);
  const anesActive = activeAnes(anesViews);
  const liveAnesCase = patient ? matchAnesthesiaForPatient(anesLiveCases, patient, { caseIds: anesViews.map(v => v.caseId ?? ''), linkIds: anesViews.map(v => v.id) }) : null;
  const infViews = buildInfusions(infEvents).filter(v => overlapsDay(v, dayFrom, dayTo));
  const pPhoto = photos.filter(p => p.scope === 'patient').sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
  const weights = events.filter(e => e.kind === 'weight' && e.status !== 'void').sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const w = weights[0];
  const cDay = catheterDay(day.catheter.placedOn, day.date);
  const nowSlot = slotIndexOf(day.date, now);
  const printPages = buildPages({ day, patient, rxs, events, infEvents, outcome, now, generatedAt: printAt, defaultWindow: win, drugs, edits, catheterEvents: allEvents.filter(e => e.kind === 'catheter' && patientDayIds.has(e.patientDayId)), anesEvents: allEvents.filter(e => e.kind === 'anesthesia' && allDays.some(d => d.id === e.patientDayId)), feedEvents: allEvents.filter(e => e.rowId === 'feed' && patientDayIds.has(e.patientDayId)) });
  const prevDate = clinicAt(day.date, -1, 12);
  const prevDay = allDays.find(d => d.date === ymd(prevDate));
  const onPrint = () => {
    setPrintAt(clockNow());
    requestAnimationFrame(() => requestAnimationFrame(() => window.print()));
  };

  return (
    <>
      <div className="no-print">
      {enote && <EnoteExportSheet model={printPages.model} now={now} date={day.date} rxs={rxs} events={events} infEvents={infEvents.filter(e => patientDayIds.has(e.patientDayId))} prevModel={prevDay ? buildPages({ day: prevDay, patient, rxs: rxsOnDay(prevDay, allRxs, allDays), events: allEvents.filter(e => e.patientDayId === prevDay.id), infEvents, outcome: null, now, generatedAt: printAt, defaultWindow: win, drugs }).model : null} prevEvents={prevDay ? allEvents.filter(e => e.patientDayId === prevDay.id) : []} prevRxs={prevDay ? rxsOnDay(prevDay, allRxs, allDays) : []} hasPrev={!!prevDay} outcome={outcome} cathEvents={allEvents.filter(e => e.kind === 'catheter' && patientDayIds.has(e.patientDayId))} drugs={drugs} onClose={() => setEnote(false)} onPrint={onPrint} />}
      <div className="top">
        <button className="back" onClick={onBack}>‹ Пациенты</button>
        <h1>{patient?.name || 'Без клички'} <span className="muted" style={{ fontWeight: 500, fontSize: 17 }}>{patient?.species}</span></h1>
        {topRight}
      </div>
      <div className="main">
        <div className="day-viewbar">
          <div className="seg day-view" role="group" aria-label="Вид карты">
            <button type="button" className={!summary ? 'on' : ''} aria-pressed={!summary} onClick={() => setSummary(false)}>Таблица</button>
            <button type="button" className={summary ? 'on' : ''} aria-pressed={summary} onClick={() => setSummary(true)}>Сводка</button>
          </div>
          {labsPending.length > 0 && <button type="button" className="labs-badge" onClick={() => {
            setSummary(false);
            setLabTarget({ slot: labsPending[0].slot, row: 'order:' + labsPending[0].id });
          }}>{labsBadgeText(labsPending)}</button>}
        </div>
        {!locked && <ChangeBanner dayId={day.id} alerts={changeAlerts(day, rxs, edits, infEvents, events, now)} />}
        {liveAnesCase && <AnesthesiaLiveBanner c={liveAnesCase} onView={() => setViewLiveAnes(true)} />}
        {summary && <DaySummary day={day} rxs={rxs} events={events} infEvents={infEvents} drugs={drugs} freqs={freqs}
          weightKg={w ? Number(w.value) : null} now={now} win={win} locked={locked}
          feedBan={(() => { const b = feedBanAt(allEvents.filter(e => e.rowId === 'feed' && patientDayIds.has(e.patientDayId)), now); return b ? feedBanLabel(b, day.date) : ''; })()}
          setOpen={setOpen} />}
        {!summary && <>
        <div className="card">
          <DayNav day={day} days={allDays} counts={dayCounts} onOpen={onOpen} onList={() => setOpen({ t: 'days' })} />
          {isPlannedPatient(patient) && (
            <div className="planned-bar">
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                <span className="pill notice">Запланирован</span>
                <span className="muted small">Пациент ещё не поступил в ОРИТ</span>
              </div>
              <button className="btn pri" style={{ minHeight: 44, padding: '0 14px', fontSize: 14 }} onClick={() => patient && void updateWithLog(db.patients, 'пациент', day.id, patient, { status: 'active' }, me)}>Поступил в ОРИТ</button>
            </div>
          )}
          <div className="head" style={{ marginTop: 12 }}>
            <button className="ppic" onClick={() => setOpen({ t: 'photo', scope: 'patient' })} aria-label="Фото пациента">{pPhoto ? <img src={pPhoto.thumb} alt="Фото пациента" /> : <span>＋<br />фото</span>}</button>
            <div className="kv"><span>Возраст</span><b>{ageText(patient, day.date) || '—'}</b>{patient?.birthDate && <span>р. {ruDate(patient.birthDate)}</span>}</div>
            <div className="kv"><span>День стационара</span><b>{day.hospitalDay || '—'}</b></div>
            <div className="kv"><span>Статус</span><b>{day.status || '—'}</b></div>
            <div className="kv"><span>Тяжесть</span><b className={severityOf(day) === 'red' ? 'sev-critical-label' : undefined}>{severityLabel(severityOf(day))}</b>
              {!w && <button className="pill amber" onClick={() => setOpen({ t: 'weight' })}>Нет веса на эти сутки</button>}</div>
            <div className="kv"><span>Группа норм</span><b>{groupLabel(groupOf(day, patient?.species))}</b></div>
            <div className="kv"><span>Код</span><b>{patient?.code || '—'}</b></div>
            {patient?.ownerName?.trim() && <div className="kv"><span>Владелец</span><b>{patient.ownerName}</b></div>}
            {patient?.ownerPhone?.trim() && (() => {
              const href = normalizePhoneHref(patient.ownerPhone);
              return <div className="kv"><span>Телефон</span><b>{href ? <a className="phone-link" href={href}>📞 {patient.ownerPhone}</a> : patient.ownerPhone}</b></div>;
            })()}
            <div className="kv"><span>Ответственный врач</span><b>{day.doctor || '—'}</b></div>
            <button className="kv" style={{ textAlign: 'left' }} onClick={() => setOpen({ t: 'weight' })}>
              <span>Вес дня, кг</span><b className="bigw">{w ? String(w.value).replace('.', ',') : '—'}</b>
              {w && <span>{`${clinicLocale(new Date(w.time), { day: '2-digit', month: '2-digit' }, 'date')} ${hhmm(w.time)} · ${w.authorInitials}`}</span>}
            </button>
            {activeCaths.length > 0 ? <button className="kv" style={{ textAlign: 'left' }} onClick={() => setOpen({ t: 'cath' })}><span>Катетер</span>{activeCaths.map(c => <b key={c.id} className="cathline">{catheterLine(c, now).replace(/^Катетер /, '')}</b>)}</button>
            : <div className="kv"><span>Катетер</span><b>{[day.catheter.type, day.catheter.size].filter(Boolean).join(' ') || '—'}</b>
              <span>{[catheterPlaceLabel(day.catheter.placement), day.catheter.placedOn ? `с ${ruDate(day.catheter.placedOn)} · день ${cDay ?? '—'}` : '', day.catheter.placedBy || ''].filter(Boolean).join(' · ') || '—'}</span></div>}
            <div className="kv"><span>Палата</span><b>{wardLabel(wardOf(patient ?? {})) || 'не назначена'}</b></div>
            <div className="kv wide"><span>Проблемы</span><b>{day.problems || '—'}</b></div>
            <div className="kv wide trio">
              <div className="kv"><span>Хронические</span><b>{day.chronic || '—'}</b></div>
              <div className="kv att"><span>Аллергии</span><b>{day.allergies || '—'}</b></div>
              <div className="kv"><span>Диета</span><b>{day.diet.diet || '—'}</b></div>
            </div>
            {day.attention && <div className="kv wide att"><span>Внимание</span><b>{day.attention}</b></div>}
          </div>
          <div style={{ marginTop: 10, display: 'flex', gap: 16, alignItems: 'center', flexWrap: 'wrap' }}><button className="link" onClick={() => setOpen({ t: 'header' })}>Изменить шапку</button>
            {!locked && <button className="link" type="button" onClick={() => setOpen({ t: 'pain' })}>Боль</button>}
            {!locked && <button className="link" type="button" onClick={() => setOpen({ t: 'cath' })}>Катетер</button>}
            {(!locked || anesActive) && <button className="link" type="button" onClick={() => setOpen(anesActive ? { t: 'anes', id: anesActive.id } : { t: 'anesStart' })}>{anesButtonLabel(anesActive)}</button>}
            <button className="link" type="button" onClick={onPrint} aria-label="Печать или сохранить как PDF">PDF</button>
            <button className="link" type="button" onClick={() => setEnote(true)}>В E-note</button>
            {!outcome && <button className="link" style={{ color: 'var(--txt)' }} onClick={() => setOpen({ t: 'outcome' })}>Исход…</button>}</div>
        </div>
        </>}
        {outcome && <button className="closedbar" onClick={() => setOpen({ t: 'outcome' })}>
          <b>Карта закрыта: {outcomeLabel(outcome.kind)}</b> · {clinicLocale(new Date(outcome.time), { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })} · {outcome.doctor}
          {outcome.kind === 'euthanized' && outcome.ownerConsent ? ' · согласие владельца получено' : ''}<span className="link" style={{ marginLeft: 10 }}>Подробнее</span></button>}

        {!summary && <>
        <ShiftCommentCard day={day} />
        <CatheterCard catheters={catheters} now={now} locked={locked} onNew={() => setOpen({ t: 'cath' })} onRemove={c => setOpen({ t: 'cathRemove', id: c.id })} />
        <div className="h grid-head"><span>Сетка суток 12:00 → 11:00</span><span className="muted" style={{ textTransform: 'none', letterSpacing: 0 }}>Сейчас {hhmm(now)}</span>
          <span className="zoomseg" role="group" aria-label="Масштаб сетки">{GRID_ZOOMS.map(([z, l]) => <button key={z} className={zoom === z ? 'on' : ''} aria-pressed={zoom === z} onClick={() => { setZoom(z); saveGridZoom(z); }}>{l}</button>)}</span></div>
        <div className="zoomwrap" data-zoom={zoom}><Grid day={day} rxs={rxs} events={events} photos={photos} now={now} win={win} nowSlot={nowSlot} setOpen={setOpen} infViews={infViews} anes={anesSegs} locked={locked} weightKg={w ? Number(w.value) : null} drugs={drugs} catheters={catheters} target={labTarget ?? target} feedEvents={allEvents.filter(e => e.rowId === 'feed' && patientDayIds.has(e.patientDayId))} /></div>
        <div className="legend">
          <span><Dot st="planned" small />запланировано</span><span><Dot st="due" small />пора</span><span><Dot st="overdue" />назначение просрочено</span><span><Dot st="overdue" mon />замер просрочен</span>
          <span><i className="lg-anes" aria-hidden="true" />анестезия</span><span><Dot st="done" small />сделано</span><span><Dot st="skipped" small />пропущено с причиной</span>
          <span className="lgrow"><b className="lg-t">Разовые:</b><span><span className="lg-oc planned" />назначено</span><span><span className="lg-oc due" />пора</span><span><b className="lg-bang">⏱</b> просрочено</span><span><span className="lg-oc done" />выполнено</span><span><svg className="lg-pen" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 20l1-4L16 5l3 3L8 19z" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/><path d="M14 7l3 3" stroke="currentColor" stroke-width="2"/></svg>не выполнено, заметка</span></span>
          <span>серым — перенесено с прошлого часа · * — МАД вручную · касание часа — ввод</span>
        </div>

        <div className="blocks">
          <BillingCard day={day} rxs={rxs} events={events} now={now} locked={locked} setOpen={setOpen} />
          <InfusionsCard day={day} views={infViews} events={events} now={now} weightKg={w ? Number(w.value) : null} locked={locked} setOpen={setOpen} />
          <FluidsCard day={day} events={events} now={now} locked={locked} setOpen={setOpen} />
          <button className="card" style={{ textAlign: 'left' }} onClick={() => setOpen({ t: 'diet' })}>
            <div className="h" style={{ margin: '0 0 8px' }}><span>Диета</span><span className="link">Изменить</span></div>
            <div className="head"><div className="kv wide"><span>Диета</span><b>{day.diet.diet || '—'}</b></div>
              <div className="kv"><span>Сут. объём</span><b>{day.diet.dailyVolume || '—'}</b></div>
              <div className="kv"><span>Кормлений</span><b>{day.diet.feedings || '—'}</b></div>
              <div className="kv"><span>Порция</span><b>{day.diet.portion || '—'}</b></div>
              <div className="kv"><span>% от сут. N</span><b>{day.diet.percentRer || '—'}</b></div>
              <div className="kv"><span>Вода</span><b>{day.diet.water || '—'}</b></div></div>
          </button>
          <ScaleListCard species={patient?.species} events={events} locked={locked} onNew={() => setOpen({ t: 'scalepick' })} onOpen={ev => setOpen({ t: 'scale', event: ev })} />
        </div>

        <div className="h"><span>Журнал правок</span><button className="link" onClick={() => setShowLog(!showLog)}>{showLog ? 'Скрыть' : `Показать (${edits.length})`}</button></div>
        {showLog && <div className="card log">{edits.length === 0 ? <span className="muted">Правок нет</span> : edits.map(e =>
          <div key={e.id}><b>{hhmm(e.at)} {e.authorInitials}</b> · {e.field === 'ward' ? wardMoveText(e).split(' · ')[0] : <>{e.field === 'cancelReason'
                ? <>{e.entity}.причина отмены: <span className="muted">{CANCEL_REASON_LABEL[e.oldValue as keyof typeof CANCEL_REASON_LABEL] ?? (e.oldValue || '∅')}</span> → {CANCEL_REASON_LABEL[e.newValue as keyof typeof CANCEL_REASON_LABEL] ?? e.newValue}</>
                : <>{e.entity}.{e.field}: <span className="muted">{e.oldValue || '∅'}</span> → {e.newValue || '∅'}</>}</>}</div>)}</div>}
        </>}
      </div>
      {viewLiveAnes && liveAnesCase && <AnesthesiaLiveSheet caseId={liveAnesCase.id} initialCase={liveAnesCase} onClose={() => setViewLiveAnes(false)} />}
      <Sheets catheters={catheters} anesEvents={anesEvents} outcome={outcome} locked={locked} open={open} setOpen={setOpen} onOpen={onOpen} onBack={onBack} allDays={allDays} dayCounts={dayCounts} day={day} patient={patient} rxs={rxs} events={events} weightKg={w ? Number(w.value) : null} now={now} win={win} feedEvents={allEvents.filter(e => e.rowId === 'feed' && patientDayIds.has(e.patientDayId))} />
      </div>
      <DayPrintView pages={printPages.pages} />
    </>
  );
}

function Grid({ day, rxs, events, photos, now, win, nowSlot, setOpen, infViews, anes, locked, weightKg, drugs, catheters, target, feedEvents }: { feedEvents: MarkEvent[]; target?: { slot: number | null; row: string | null } | null; catheters: CatheterView[]; infViews: InfusionView[]; anes: AnesSeg[]; locked: boolean; weightKg: number | null; day: PatientDay; rxs: Prescription[]; events: MarkEvent[]; photos: Photo[]; now: Date; win: number | null; nowSlot: number | null; setOpen: (o: Open) => void; drugs: { name: string; bolusUnit?: string; criUnit?: string }[] }) {
  const [phone, setPhone] = useState(() => typeof window !== 'undefined' && !!window.matchMedia?.(PHONE_QUERY).matches);
  const [chosenWindow, setChosenWindow] = useState<GridWindow | null>(() => {
    try { const v = localStorage.getItem(GRID_WINDOW_KEY); return v === '6' || v === '24' ? readGridWindow(phone) : null; } catch { return null; }
  });
  useEffect(() => {
    const mq = window.matchMedia?.(PHONE_QUERY);
    if (!mq) return;
    const f = () => setPhone(mq.matches);
    f();
    mq.addEventListener?.('change', f);
    return () => mq.removeEventListener?.('change', f);
  }, []);
  const gridWindow: GridWindow = chosenWindow ?? (phone ? 6 : 24);
  const [manualWindow, setManualWindow] = useState<{ dayId: string; start: number } | null>(null);
  const anchor = nowSlot ?? (clinicClock(now).getHours() - DAY_START_HOUR + 24) % 24;
  const [showAllHours, setShowAllHours] = useState(false);
  const [expandedCancelled, setExpandedCancelled] = useState<{ dayId: string; rx?: boolean; proc?: boolean }>({ dayId: day.id });
  const cancelledOpen = (k: 'rx' | 'proc') => expandedCancelled.dayId === day.id && !!expandedCancelled[k];
  useEffect(() => { setShowAllHours(false); }, [day.id]);
  // Короткий День 1: клетки до часа создания скрыты, но индексы клеток остаются настоящими 0..23.
  const partial = dayDisplayStart(day.date, day.startSlot);
  const firstSlot = partial && !showAllHours ? day.startSlot! : 0;
  const rawStart = manualWindow?.dayId === day.id ? manualWindow.start : windowStart(anchor);
  const slots = useMemo(() => visibleSlots(firstSlot, gridWindow === 6, rawStart), [firstSlot, gridWindow, rawStart]);
  const start = slots[0];
  const offset = start;
  const chooseWindow = (v: GridWindow) => { setChosenWindow(v); saveGridWindow(v); setManualWindow(null); };
  const mins = minutesIntoDay(day.date, now);
  const monLatest = useMemo(() => {
    const m = new Map<string, MarkEvent>();
    for (const e of events) if (e.kind === 'mon' || e.kind === 'lab') {
      const k = `${e.kind}|${e.rowId}|${e.slot}`; const b = m.get(k);
      if (!b || e.createdAt > b.createdAt) m.set(k, e);
    }
    return m;
  }, [events]);
  const orders = useMemo(() => liveOrders(events), [events]);
  const pains = useMemo(() => painBySlot(events), [events]);
  const cathCells = useMemo(() => catheterCells(catheters, day.date), [catheters, day.date]);
  const nonInfOrders = useMemo(() => orders.filter(o => !isInfRateOrder(o)), [orders]);
  const infRateOrders = useMemo(() => orders.filter(o => isInfRateOrder(o) && o.status === 'open'), [orders]);
  const orderTypes = useMemo(() => {
    const known = ORDER_TYPES.filter(t => nonInfOrders.some(o => o.type === t.id));
    const extra = [...new Set(nonInfOrders.map(o => o.type))].filter(id => !ORDER_TYPES.some(t => t.id === id)).map(id => orderTypeOf(id));
    return [...known, ...extra];
  }, [nonInfOrders]);
  // «Взять анализы» перенесено в строку «Анализы»; orderTypes целиком нужен для прокрутки из уведомлений.
  const gridOrderTypes = orderTypes.filter(t => t.id !== 'labs');
  const wrap = useRef<HTMLDivElement>(null);
  const scrolled = useRef(false);
  // Переход из уведомления: прокрутить к нужному часу и строке и ненадолго подсветить клетку.
  const targeted = useRef<unknown>(null);
  // Строки разовых назначений появляются только когда такие назначения есть — ждём их.
  const waiting = !!target?.row?.startsWith('order:') && orders.length === 0;
  useEffect(() => {
    const el = wrap.current;
    if (!el || !target || targeted.current === target || waiting) return;
    let row: HTMLElement | null = null;
    if (target.row?.startsWith('order:')) {
      const id = target.row.slice(6);
      const o = orders.find(x => x.id === id);
      row = o && isInfRateOrder(o) && o.infusionId
        ? el.querySelector<HTMLElement>(`[data-row="inf:${CSS.escape(o.infusionId)}"]`)
        : el.querySelector<HTMLElement>(o?.type === 'labs' ? '[data-row="lab:labs"]' : `[data-row="order:${o?.type ?? ''}"]`);
    } else if (target.row) row = el.querySelector<HTMLElement>(`[data-row="${CSS.escape(target.row)}"]`);
    if (target.row?.startsWith('order:') && !orders.length) return;
    targeted.current = target;
    scrolled.current = true;
    const slot = target.slot ?? (o_slot(target.row));
    let first = offset;
    if (slot != null && gridWindow === 6) {
      if (slot < start || slot > slots[slots.length - 1]) {
        first = visibleSlots(firstSlot, true, windowStart(slot))[0];
        setManualWindow({ dayId: day.id, start: first });
      }
      el.scrollLeft = 0;
    } else if (slot != null) {
      const cw = parseFloat(getComputedStyle(el).getPropertyValue('--cw')) || 46;
      el.scrollLeft = Math.max(0, (slot - offset + 0.5) * cw - el.clientWidth / 2);
    }
    if (row) {
      row.scrollIntoView({ block: 'center', behavior: 'smooth' });
      const cells = [...row.children].filter(c => !c.classList.contains('gl')) as HTMLElement[];
      const cell = slot != null ? cells[slot - first] : row;
      (cell ?? row).classList.add('push-hit');
      setTimeout(() => (cell ?? row).classList.remove('push-hit'), 6000);
    }
    function o_slot(r: string | null): number | null { if (!r?.startsWith('order:')) return null; return orders.find(x => x.id === r.slice(6))?.slot ?? null; }
  }, [target, orders, orderTypes, waiting]);
  const shownWindow = gridWindow + ':' + offset + ':' + day.id;
  const prevWindow = useRef(shownWindow);
  useEffect(() => {
    if (prevWindow.current === shownWindow) return;
    prevWindow.current = shownWindow;
    const el = wrap.current; if (!el) return;
    if (gridWindow === 6) el.scrollLeft = 0;
    else {
      const cw = parseFloat(getComputedStyle(el).getPropertyValue('--cw')) || 46;
      el.scrollLeft = Math.max(0, (start - offset + 3) * cw - el.clientWidth / 2);
    }
  }, [shownWindow, gridWindow, start]);
  useEffect(() => {
    const el = wrap.current; if (!el || scrolled.current || mins == null) return;
    scrolled.current = true;
    if (gridWindow === 6) { el.scrollLeft = 0; return; }
    const cw = parseFloat(getComputedStyle(el).getPropertyValue('--cw')) || 46;
    el.scrollLeft = Math.max(0, (mins / 60 - offset) * cw - el.clientWidth / 2);
  }, [mins]);
  // Сетка прокручивается сама по себе, поэтому сдвиг строки часов под шапку страницы считаем вручную.
  useEffect(() => {
    const el = wrap.current, hr = el?.querySelector<HTMLElement>('.hr'), top = document.querySelector<HTMLElement>('.top');
    if (!el || !hr || !top) return;
    const pin = () => { hr.style.top = hourRowOffset(top.getBoundingClientRect().bottom, el.getBoundingClientRect().top + el.clientTop) + 'px'; };
    pin();
    addEventListener('scroll', pin, { passive: true }); addEventListener('resize', pin);
    return () => { removeEventListener('scroll', pin); removeEventListener('resize', pin); };
  }, []);
  const mucosa = useRefList('mucosa');
  const nc = (i: number, extra = '') => `gc ${isNightSlot(i) ? 'nt' : ''} ${isThirdHour(i) ? 'g3' : ''} ${extra}`;
  const rowPhotos = photos.filter(p => p.scope === 'row' && p.patientDayId === day.id);
  const captions = [...new Map(rowPhotos.sort((a, b) => a.createdAt.localeCompare(b.createdAt)).map(p => [p.caption.toLowerCase(), p.caption])).values()];
  const freqText = (id: string) => rowFreqLabel(day.rowFreq[id]).full;
  const freqShort = (id: string) => rowFreqLabel(day.rowFreq[id]).short;
  const drugRxs = rxs.filter(r => !isProcedure(r));
  const procRxs = rxs.filter(isProcedure);
  const drugRows = drugRxs.map(rx => {
          const last = isMultiDayCourse(rx) && isLastCourseDay(rx, day.date, day.date);
          const cnt = courseCounterText(rx, day.date, day.date);
          const wchg = weightChanged(rx, weightKg);
          const awaiting = !!rx.awaitingDoctorConfirm && !rx.cancelledAt;
          return (
          <div className={`gr ${last ? 'course-last' : ''} ${awaiting ? 'rx-awaiting' : ''}`} key={rx.id} data-row={`rx:${rx.id}`} data-rxdrug={rx.drug}>
            <button className={`gl ${rx.cancelledAt ? 'cx' : ''}`} onClick={() => setOpen({ t: 'rx', rx })}>
              <span className="n">{rx.drug}</span>
              {(rx.ownerSupply || (!rx.ownerSupply && rx.billed) || awaiting) && (
                <span className="rx-badges">
                  {rx.ownerSupply ? <span className="pill own">Свой</span> : null}
                  {!rx.ownerSupply && rx.billed ? <span className="pill billed">Списан</span> : null}
                  {awaiting ? <span className="pill amber">{rx.needsReview ?? 'Ждёт врача'}</span> : null}
                </span>
              )}
              {isOffFormularyName(rx.drug, drugs, rx) ? <span className="pill neutral">{OFF_FORMULARY_LABEL}</span> : null}
              {cnt ? <span className="tag course-tag">{cnt}{last ? ' · последние сутки' : ''}</span> : null}
              <span className="s rxl"><RxLine rx={rx} volume={(() => { const v = rxVolume(rx, weightKg, drugs.find(d => d.name.toLowerCase() === rx.drug.trim().toLowerCase())); return v?.ok ? v.text : null; })()} /></span>
              {stoppedNote(rx, day.closedAt) ? <span className="s">{stoppedNote(rx, day.closedAt)}</span> : null}
              {wchg ? <span className="pill amber course-wt">вес изменился — проверьте дозу</span> : null}
            </button>
            {(rx.freqKind === 'prn' || rx.freqKind === 'cri') && <div className="bandlab"><span className={rx.freqKind === 'cri' ? 'cri' : ''}>{rx.freqKind === 'cri' ? 'CRI — см. инфузию' : 'по требованию'}</span></div>}
            {slots.map(i => {
              const planned = rxSlots(rx, day.date, day.closedAt).includes(i);
              const kindx = rx.freqKind;
              const t: Task = { kind: 'rx', rowId: rx.id, slot: i };
              const st = stateOf(t, day, rxs, events, now, win);
              const m = st === 'done' || st === 'skipped' ? events.filter(e => e.kind === 'rx' && e.rowId === rx.id && e.slot === i).sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0] : null;
              return (
                <button key={i} className={nc(i, kindx === 'cri' ? 'criband' : '')} disabled={kindx === 'cri' || (kindx !== 'prn' && !planned && st === 'none')} onClick={() => setOpen({ t: 'mark', task: t })} title={discontinuedDose(rx, day.closedAt, st) ? stoppedNote(rx, day.closedAt) : inactiveDose(rx, day.closedAt, st) ? 'Карта закрыта исходом — доза не дана' : undefined} aria-label={`${rx.drug} ${hourLabel(i)}`}>
                  {inactiveDose(rx, day.closedAt, st) ? <span className="dose-discontinued">отм.</span> : m && blockedForBilling(m, events, now.getTime()) ? <span aria-label="время в будущем, не подтверждено">⚠</span> : <Dot st={st} />}
                  {m && <span className="sub">{m.authorInitials}</span>}
                  {m && st === 'done' && (futureTimeText(m, now.getTime())
                    ? <span className="sub future-time-note">{blockedForBilling(m, events, now.getTime()) ? 'время в будущем, не подтверждено' : 'время в будущем'}<span>{futureTimeText(m, now.getTime()).split(' · ')[1]}</span></span>
                    : <span className="sub">{hhmm(m.time)}</span>)}
                  {m && m.lateEntry && <span className="sub late-note">{lateEntryText(m).split(' · ').map((x, k) => <span key={k}>{x}</span>)}</span>}
                </button>
              );
            })}
          </div>
        );});
  const procRows = procRxs.map(rx => {
          const last = isMultiDayCourse(rx) && isLastCourseDay(rx, day.date, day.date);
          const cnt = courseCounterText(rx, day.date, day.date);
          const tot = rx.trackVolume ? procTotalMl(rx.id, events) : 0;
          const sub = [rx.route, rx.frequency, tot > 0 ? `всего ${formatProcMl(tot)}` : ''].filter(Boolean).join(' · ');
          return (
          <div className={`gr ${last ? 'course-last' : ''}`} key={rx.id} data-row={`proc:${rx.id}`} data-rxdrug={rx.drug}>
            <button className={`gl ${rx.cancelledAt ? 'cx' : ''}`} onClick={() => setOpen({ t: 'proc', rx })}>
              <span className="n">{rx.drug}</span>
              {cnt ? <span className="tag course-tag">{cnt}{last ? ' · последние сутки' : ''}</span> : null}
              {sub ? <span className="s rxl">{sub}</span> : null}
              {stoppedNote(rx, day.closedAt) ? <span className="s">{stoppedNote(rx, day.closedAt)}</span> : null}
            </button>
            {rx.freqKind === 'prn' && <div className="bandlab"><span>по требованию</span></div>}
            {slots.map(i => {
              const planned = rxSlots(rx, day.date, day.closedAt).includes(i);
              const kindx = rx.freqKind;
              const t: Task = { kind: 'rx', rowId: rx.id, slot: i };
              const st = stateOf(t, day, rxs, events, now, win);
              const m = st === 'done' || st === 'skipped' ? events.filter(e => e.kind === 'rx' && e.rowId === rx.id && e.slot === i).sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0] : null;
              const ml = m && st === 'done' ? parseProcVolumeMl(m.value) : null;
              return (
                <button key={i} className={nc(i, ml != null ? 'txt' : '')} disabled={kindx !== 'prn' && !planned && st === 'none'} onClick={() => setOpen({ t: 'mark', task: t })} title={discontinuedDose(rx, day.closedAt, st) ? stoppedNote(rx, day.closedAt) : inactiveDose(rx, day.closedAt, st) ? 'Карта закрыта исходом — доза не дана' : undefined} aria-label={`${rx.drug} ${hourLabel(i)}`}>
                  {ml != null ? <span>{m && blockedForBilling(m, events, now.getTime()) ? '⚠ ' : ''}{formatProcMl(ml)}</span> : inactiveDose(rx, day.closedAt, st) ? <span className="dose-discontinued">отм.</span> : m && blockedForBilling(m, events, now.getTime()) ? <span aria-label="время в будущем, не подтверждено">⚠</span> : <Dot st={st} />}
                  {m && <span className="sub">{m.authorInitials}</span>}
                  {m && st === 'done' && (futureTimeText(m, now.getTime())
                    ? <span className="sub future-time-note">{blockedForBilling(m, events, now.getTime()) ? 'время в будущем, не подтверждено' : 'время в будущем'}<span>{futureTimeText(m, now.getTime()).split(' · ')[1]}</span></span>
                    : <span className="sub">{hhmm(m.time)}</span>)}
                  {m && m.lateEntry && <span className="sub late-note">{lateEntryText(m).split(' · ').map((x, k) => <span key={k}>{x}</span>)}</span>}
                </button>
              );
            })}
          </div>
        );});
  return (
    <div className="grid-window" data-window={gridWindow} style={slots.length < 6 ? { '--n': slots.length } as React.CSSProperties : undefined}>
      <div className="grid-window-bar">
        {partial && <span className="day1-start">
          <span className="pill notice">{ruDateShort(partial.date)} · с {String(partial.hour).padStart(2, '0')}:00 до 12:00</span>
          <button type="button" className="btn sec" aria-pressed={showAllHours} onClick={() => setShowAllHours(v => !v)}>{showAllHours ? `Свернуть до ${String(partial.hour).padStart(2, '0')}:00` : 'Показать все 24 ч'}</button>
        </span>}
        <span className="zoomseg" role="group" aria-label="Окно сетки">
          {([6, 24] as GridWindow[]).map(v => <button type="button" key={v} className={gridWindow === v ? 'on' : ''} aria-pressed={gridWindow === v} onClick={() => chooseWindow(v)}>{v} ч</button>)}
        </span>
        {gridWindow === 6 && <div className="grid-window-nav">
          <button type="button" aria-label="Предыдущие 6 часов" disabled={start <= firstSlot} onClick={() => setManualWindow({ dayId: day.id, start: shiftWindow(start, -1) })}>◀</button>
          <button type="button" className="grid-window-time" title="К текущему часу" onClick={() => setManualWindow(null)}>{hourLabel(start)}:00–{hourLabel(slots[slots.length - 1])}:59</button>
          <button type="button" aria-label="Следующие 6 часов" disabled={slots[slots.length - 1] >= SLOTS - 1} onClick={() => setManualWindow({ dayId: day.id, start: shiftWindow(start, 1) })}>▶</button>
        </div>}
      </div>
    <div className="gridwrap" ref={wrap}>
      <div className="grid">
        {mins != null && mins / 60 >= offset && mins / 60 < offset + slots.length && <div className="now" style={{ left: `calc(var(--lw) + var(--cw) * ${mins / 60 - offset})` }} />}
        <div className="gr hr"><div className="gl" />
          {slots.map(i => <button key={i} className={nc(i, nowSlot === i ? 'cur' : '')} onClick={() => setOpen({ t: 'hour', slot: i })} aria-label={`Час ${hourLabel(i)}`}>{hourLabel(i)}</button>)}</div>
        {anes.length > 0 && <div className="gr sec"><div className="gl">Анестезия</div>{slots.map(i => <div key={i} className={nc(i)} style={{ minHeight: 34 }} />)}</div>}
        {anes.map(sg => <AnesLane key={sg.view.id} sg={sg} day={day} now={now} nc={nc} slots={slots} setOpen={setOpen} />)}
        <div className="gr sec"><div className="gl">Мониторинг</div>{slots.map(i => <div key={i} className={nc(i)} style={{ minHeight: 34 }} />)}</div>
        {MON_ROWS.map(r => (
          <div className="gr" key={r.id} data-row={`mon:${r.id}`}>
            <button className="gl" onClick={() => setOpen({ t: 'freq', rowId: r.id })}><span className="n full">{r.label}</span><span className="s full">{freqText(r.id)}</span><span className="n short">{r.short}{freqShort(r.id)}</span></button>
            {slots.map(i => {
              const e = monLatest.get(`mon|${r.id}|${i}`);
              const val = e && e.status !== 'void'
                ? (r.id === 'urine'
                    ? (() => { const u = urineCellDisplay(typeof e.value === 'string' ? e.value : '', { slot: i, weightKg, events }); return { main: u.main, sub: u.sub, oor: false }; })()
                    : showValue(e.value, r.id, e.flags))
                : null;
              const planned = monSlots(day, r.id).includes(i);
              const st = planned && !val ? stateOf({ kind: 'mon', rowId: r.id, slot: i }, day, rxs, events, now, win) : 'none';
              const ban = r.id === FEED_MON_ROW ? feedBanInSlot(feedEvents, day.date, i) : null;
              const banFirst = !!ban && (i === 0 || !feedBanInSlot(feedEvents, day.date, i - 1) || feedBanInSlot(feedEvents, day.date, i - 1) !== ban);
              return (
                <button key={i} className={nc(i, `${e?.carried ? 'carried' : ''} ${r.kind === 'text' ? 'txt' : ''} ${r.kind === 'bp' ? 'bp' : ''} ${r.id === 'urine' ? 'urine' : ''} ${val?.oor ? 'oor' : ''} ${ban ? 'feedban' : ''}`)} onClick={() => setOpen({ t: 'mon', rowId: r.id, slot: i })} aria-label={`${r.label} ${hourLabel(i)}`}>
                  {val ? (r.id === 'mucosa' ? <MucosaCell v={e!.value} list={mucosa} /> : <><span className="oorv">{r.kind === 'pm' && r.id !== 'urine' ? showPm(val.main) : val.main}</span>{val.sub && <span className="sub">{val.sub}</span>}{r.id === FEED_MON_ROW && legacyFeedingOther(events, day.id, i) != null && <span className="sub">кормл.: {legacyFeedingOther(events, day.id, i)}</span>}{banFirst && <span className="sub feedban-t">Не кормить</span>}{e?.lateEntry && <span className="sub late-note">{lateEntryText(e).split(' · ').map((x, k) => <span key={k}>{x}</span>)}</span>}</>) : <Dot st={st} small={st === 'planned'} mon />}
                </button>
              );
            })}
          </div>
        ))}
        <div className="gr sec"><div className="gl" style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>Назначения<button className="add" style={{ fontSize: 22, lineHeight: 1, padding: '0 6px' }} aria-label="Добавить назначение" onClick={() => setOpen({ t: 'rx' })}>+</button></div>{slots.map(i => <div key={i} className={nc(i)} style={{ minHeight: 34 }} />)}</div>
        {drugRxs.length === 0 && <div className="gr"><button className="gl" onClick={() => setOpen({ t: 'rx' })}><span className="n add">+ Назначение</span></button>{slots.map(i => <div key={i} className={nc(i)} />)}</div>}
        {drugRows.filter((_, j) => !drugRxs[j].cancelledAt)}
        {drugRxs.some(rx => rx.cancelledAt) && <div className="gr">
          <button type="button" className="gl muted" aria-expanded={cancelledOpen('rx')} onClick={() => setExpandedCancelled({ ...(expandedCancelled.dayId === day.id ? expandedCancelled : {}), dayId: day.id, rx: !cancelledOpen('rx') })}>
            <span className="n">Отменено: {drugRxs.filter(rx => rx.cancelledAt).length}</span>
          </button>
          {slots.map(i => <div key={i} className={nc(i)} />)}
        </div>}
        {cancelledOpen('rx') && drugRows.filter((_, j) => drugRxs[j].cancelledAt)}
        <div className="gr sec"><div className="gl" style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>Манипуляции<button className="add" disabled={locked} style={{ fontSize: 22, lineHeight: 1, padding: '0 6px' }} aria-label="Добавить манипуляцию" onClick={() => setOpen({ t: 'proc' })}>+</button></div>{slots.map(i => <div key={i} className={nc(i)} style={{ minHeight: 34 }} />)}</div>
        {procRows.filter((_, j) => !procRxs[j].cancelledAt)}
        {procRxs.some(rx => rx.cancelledAt) && <div className="gr">
          <button type="button" className="gl muted" aria-expanded={cancelledOpen('proc')} onClick={() => setExpandedCancelled({ ...(expandedCancelled.dayId === day.id ? expandedCancelled : {}), dayId: day.id, proc: !cancelledOpen('proc') })}>
            <span className="n">Отменено: {procRxs.filter(rx => rx.cancelledAt).length}</span>
          </button>
          {slots.map(i => <div key={i} className={nc(i)} />)}
        </div>}
        {cancelledOpen('proc') && procRows.filter((_, j) => procRxs[j].cancelledAt)}
        <div className="gr sec"><div className="gl" style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>Инфузии<button className="add" disabled={locked} style={{ fontSize: 22, lineHeight: 1, padding: '0 6px' }} aria-label="Начать инфузию" onClick={() => setOpen({ t: 'inf', infusionId: null })}>+</button></div>{slots.map(i => <div key={i} className={nc(i)} style={{ minHeight: 34 }} />)}</div>
        {infViews.length === 0 && <div className="gr"><button className="gl" disabled={locked} onClick={() => setOpen({ t: 'inf', infusionId: null })}><span className="n add">+ Инфузия</span></button>{slots.map(i => <div key={i} className={nc(i)} />)}</div>}
        {(day.plannedInfusions ?? []).map(pi => <div className="gr" key={pi.id}><button className="gl" disabled={locked} onClick={() => setOpen({ t: 'inf', infusionId: null, prefill: pi })}><span className="n">{pi.solution || '—'}</span><span className={pi.needsReview ? 'pill amber' : 'pill notice'}>{pi.needsReview ?? 'перенесено'}</span></button>{slots.map(i => <div key={i} className={nc(i)} />)}</div>)}
        {infViews.map(v => <InfLane key={v.infusionId} v={v} day={day} now={now} weightKg={weightKg} win={win} rateOrders={infRateOrders.filter(o => o.infusionId === v.infusionId)} nc={nc} slots={slots} setOpen={setOpen} />)}
        <div className="gr" data-row="lab:labs"><button className="gl" disabled={locked} onClick={() => setOpen({ t: 'orderNew', slot: nowSlot ?? 0, type: 'labs' })} aria-label="Анализы — назначить забор"><span className="n">Анализы</span><span className="s">название — назначить забор · час — запись</span></button>
          {slots.map(i => {
            const e = monLatest.get(`lab|labs|${i}`);
            const pk = pickForCell(orders.filter(o => o.type === 'labs' && o.slot === i), dayTime(day, now), win);
            return <button key={i} className={nc(i, 'txt')} onClick={() => setOpen({ t: 'lab', slot: i })} title={e && e.status !== 'void' ? String(e.value ?? '') : undefined}>
              {e && e.status !== 'void' ? labCellText(e) : ''}
              {pk && <OrderCell o={pk.o} st={pk.st} more={pk.more} />}
            </button>;
          })}</div>
        <div className="gr"><div className="gl"><span className="n">Боль</span><span className="s">шкала · балл</span></div>
          {slots.map(i => { const e = pains.get(i); return <button key={i} className={nc(i, 'txt')} disabled={locked && !e} onClick={() => setOpen(e ? { t: 'scale', event: e } : { t: 'pain', slot: i })} aria-label={'Боль ' + hourLabel(i)}>{e?.scale ? <><span>{(e.scale.total ?? '—') + '/' + e.scale.totalMax}</span><span className="sub">{painScoreText(e.scale.scaleId, null, undefined).split(' ')[0]}</span></> : ''}</button>; })}</div>
        <div className="gr"><div className="gl"><span className="n">Катетер</span><span className="s">постановка · снятие</span></div>
          {slots.map(i => <button key={i} className={nc(i, 'txt')} disabled={locked} onClick={() => setOpen({ t: 'cath' })} aria-label={'Катетер ' + hourLabel(i)}>{(cathCells.get(i) ?? '').split(' ').filter(Boolean).map((w, k) => <div key={k} style={{ lineHeight: 1.2 }}>{w}</div>)}</button>)}</div>
        {gridOrderTypes.length > 0 && <div className="gr sec"><div className="gl">Разовые назначения</div>{slots.map(i => <div key={i} className={nc(i)} style={{ minHeight: 34 }} />)}</div>}
        {gridOrderTypes.map(t => (
          <div className="gr" key={t.id} data-row={`order:${t.id}`}>
            <div className="gl"><span className="n">{t.rowLabel}</span><span className="s">касание — отметить</span></div>
            {slots.map(i => {
              const pk = pickForCell(orders.filter(o => o.type === t.id && o.slot === i), dayTime(day, now), win);
              return <button key={i} className={nc(i, 'ordc')} onClick={() => setOpen(pk ? { t: 'order', id: pk.o.id } : { t: 'orderNew', slot: i, type: t.id })} aria-label={`${t.label} ${hourLabel(i)}`}>
                {pk && <OrderCell o={pk.o} st={pk.st} more={pk.more} />}
              </button>;
            })}
          </div>
        ))}
        <div className="gr sec"><div className="gl" style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>Фото<button className="add" style={{ fontSize: 22, lineHeight: 1, padding: '0 6px' }} aria-label="Добавить фото" onClick={() => setOpen({ t: 'photo', scope: 'row' })}>+</button></div>{slots.map(i => <div key={i} className={nc(i)} style={{ minHeight: 34 }} />)}</div>
        {captions.map(c => (
          <div className="gr" key={c}>
            <button className="gl" onClick={() => setOpen({ t: 'photo', scope: 'row', caption: c })}><span className="n">{c}</span><span className="s">фото по часам</span></button>
            {slots.map(i => {
              const ps = rowPhotos.filter(p => p.caption.toLowerCase() === c.toLowerCase() && p.slot === i).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
              return <button key={i} className={nc(i, 'phc')} onClick={() => setOpen({ t: 'photo', scope: 'row', slot: i, caption: c })} aria-label={`${c} ${hourLabel(i)}`}>
                {ps[0] && <><img src={ps[0].thumb} alt={c} />{ps.length > 1 && <b className="cnt">{ps.length}</b>}</>}
              </button>;
            })}
          </div>
        ))}
      </div>
    </div>
    </div>
  );
}

function Sheets(p: { catheters: CatheterView[]; anesEvents: MarkEvent[]; outcome: Outcome | null; locked: boolean; onOpen: (id: string) => void; onBack: () => void; allDays: PatientDay[]; dayCounts: Record<string, DayCounts>; open: Open; setOpen: (o: Open) => void; day: PatientDay; patient: Patient | undefined; rxs: Prescription[]; events: MarkEvent[]; weightKg: number | null; now: Date; win: number | null; feedEvents: MarkEvent[] }) {
  const { open, setOpen } = p; const close = () => setOpen(null);
  if (!open) return null;
  switch (open.t) {
    case 'header': return <HeaderSheet day={p.day} patient={p.patient} onClose={close} />;
    case 'weight': return <WeightSheet day={p.day} onClose={close} />;
    case 'freq': return <FreqSheet day={p.day} rowId={open.rowId} onClose={close} />;
    case 'rx': return <RxSheet day={p.day} rx={open.rx} species={p.patient?.species} weightKg={p.weightKg} onClose={close} />;
    case 'proc': return <ProcSheet day={p.day} rx={open.rx} onClose={close} />;
    case 'anesStart': return <AnesStartSheet day={p.day} patient={p.patient} events={p.events} onClose={close} />;
    case 'anes': return <AnesSheet key={open.id} day={p.day} events={p.anesEvents} anesId={open.id} onClose={close} />;
    case 'hour': return <HourMenu key={open.slot} slot={open.slot} events={p.events} now={dayTime(p.day, p.now)} win={p.win} onClose={close} onQuick={() => setOpen({ t: 'quick', slot: open.slot })} onOrder={() => setOpen({ t: 'orderNew', slot: open.slot })} onPain={() => setOpen({ t: 'pain', slot: open.slot })} onMind={() => setOpen({ t: 'scale', scaleId: CONSCIOUSNESS_SCALE_ID })} onOpenOrder={id => setOpen({ t: 'order', id })} />;
    case 'orderNew': return <OrderPlaceSheet key={`${open.slot}${open.type ?? ''}`} day={p.day} slot={open.slot} type={open.type} onClose={close} />;
    case 'order': return <OrderSheet key={open.id} day={p.day} orderId={open.id} events={p.events} now={p.now} win={p.win} onOpen={id => setOpen({ t: 'order', id })} onClose={close} />;
    case 'quick': return <QuickEntry key={open.slot} species={p.patient?.species} weightKg={p.weightKg} day={p.day} slot={open.slot} events={p.events} feedEvents={p.feedEvents} onClose={close} onSlot={s => setOpen({ t: 'quick', slot: s })} />;
    case 'mon': return <MonCellSheet key={`${open.rowId}-${open.slot}`} day={p.day} rowId={open.rowId} slot={open.slot} events={p.events} feedEvents={p.feedEvents} species={p.patient?.species} weightKg={p.weightKg} onClose={close} onFreq={() => setOpen({ t: 'freq', rowId: open.rowId })} />;
    case 'mark': return <MarkSheet day={p.day} task={open.task} rxs={p.rxs} events={p.events} weightKg={p.weightKg} now={p.now} win={p.win} onClose={close} onNext={t => setOpen({ t: 'mark', task: t })} />;
    case 'pain': return <PainQuickSheet key={open.slot ?? 'now'} day={p.day} species={p.patient?.species} slot={open.slot} now={p.now} onClose={close} onDetailed={id => setOpen({ t: 'scale', scaleId: id })} />;
    case 'cath': return <CatheterSheet day={p.day} catheters={p.catheters} now={p.now} onClose={close} />;
    case 'cathRemove': { const c = p.catheters.find(x => x.id === open.id); return c ? <CatheterRemoveSheet day={p.day} cath={c} now={p.now} onClose={close} /> : null; }
    case 'lab': return <LabSheet day={p.day} slot={open.slot} events={p.events} onClose={close} />;
    case 'fluids': return <FluidsSheet day={p.day} patient={p.patient} events={p.events} weightKg={p.weightKg} locked={p.locked} initialStep={open.step} onClose={close} />;
    case 'inf': return <InfusionSheet key={open.infusionId ?? open.prefill?.id ?? 'new'} day={p.day} infusionId={open.infusionId} prefill={open.prefill} weightKg={p.weightKg} locked={p.locked} focusOrderId={open.focusOrderId} onClose={close} />;
    case 'outcome': return <OutcomeSheet day={p.day} patient={p.patient} outcome={p.outcome} onArchived={p.onBack} onClose={close} />;
    case 'scalepick': return <ScalePickSheet species={p.patient?.species} only={open.only} title={open.title} onPick={id => p.setOpen({ t: 'scale', scaleId: id })} onClose={close} />;
    case 'scale': return (open.event || open.scaleId) ? <ScaleSheet day={p.day} species={p.patient?.species} scaleId={open.scaleId} existing={open.event} locked={p.locked} onClose={close} /> : null;
    case 'days': return <DaysSheet patient={p.patient} days={p.allDays} currentId={p.day.id} counts={p.dayCounts} locked={p.locked} onOpen={p.onOpen} onClose={close} />;
    case 'diet': return <BlockSheet day={p.day} block="diet" weightKg={p.weightKg} onClose={close} />;
    case 'photo': return <PhotoSheet key={`${open.scope}${open.slot ?? ''}${open.caption ?? ''}`} day={p.day} patient={p.patient} scope={open.scope} slot={open.slot} caption={open.caption} nowSlot={slotIndexOf(p.day.date, p.now)} onClose={close} />;
  }
}

export function RxLine({ rx, volume }: { rx: RxLike; volume?: string | null }) {
  return <>{rxParts(rx).map((p, i) => <span key={i}>{i > 0 ? ' · ' : null}{p.kind === 'nodose' ? <span className="pill amber">нет дозы</span> : p.text}</span>)}{volume ? <b className="vol"> · {volume}</b> : null}</>;
}

function MucosaCell({ v, list }: { v: MonValue | null; list: readonly Mucosa[] }) {
  const m = parseMucosa(typeof v === 'string' ? v : '');
  const c = mucosaColor(list, m.mucosa);
  return <>
    {m.mucosa && (c ? <i className="swd" style={{ background: c }} title={m.mucosa} /> : <span className="mtxt">{m.mucosa.slice(0, 5)}</span>)}
    {m.crt && <span className="sub crtc">{crtShort(m.crt)}</span>}
  </>;
}

/** Анестезия — своя полоса на сетке суток: от начала до конца; идущая открыта до «сейчас» и помечена «идёт»; без начала — пунктирная метка «карта открыта». */
const offsetOf = (slots: number[]) => slots.length === SLOTS ? 0 : slots[0];
function clipBar(left: number, width: number, slots: number[]): { left: number; width: number } | null {
  if (slots.length === SLOTS) return { left, width };
  const start = slots[0], end = start + slots.length;
  const a = Math.max(left, start), b = Math.min(left + width, end);
  return b > a ? { left: a - start, width: b - a } : null;
}

function AnesLane({ sg, day, now, nc, slots, setOpen }: { sg: AnesSeg; day: PatientDay; now: Date; nc: (i: number, extra?: string) => string; slots: number[]; setOpen: (o: Open) => void }) {
  const v = sg.view, from = dayStart(day.date).getTime();
  const left = (sg.fromMs - from) / 3600000, width = Math.max((sg.toMs - sg.fromMs) / 3600000, sg.planned ? 2 : 0.25);
  const open = () => setOpen({ t: 'anes', id: v.id });
  const bar = clipBar(left, width, slots);
  // Узкая полоса (короткая анестезия): подпись рядом с ней, чтобы время читалось; широкая — внутри.
  const inside = (bar?.width ?? width) >= 3.4, leftSide = bar ? bar.left + bar.width > (slots.length === SLOTS ? 19 : slots.length - 2) : false;
  const main = sg.planned ? 'карта открыта' : `${hhmm(new Date(sg.fromMs))}${sg.open ? '' : '–' + hhmm(new Date(sg.toMs))}`;
  const sub = sg.open && !sg.planned ? 'идёт' : '';
  return (
    <div className="gr inf">
      <button className="gl" onClick={open}>
        <span className="n">Анестезия</span>
        <span className="s">{sg.invalid ? 'проверьте время' : v.procedure || anesSpanText(v)}</span>
      </button>
      {slots.map(i => <div key={i} className={nc(i)} />)}
      {!sg.invalid && bar && <button className={['abar', sg.open && 'open', sg.planned && 'plan', (sg.cutL || left < offsetOf(slots)) && 'cutl', (sg.cutR || left + width > offsetOf(slots) + slots.length) && 'cutr'].filter(Boolean).join(' ')}
        style={{ left: `calc(var(--lw) + var(--cw) * ${bar.left})`, width: `calc(var(--cw) * ${bar.width})` }} onClick={open}
        title={`Анестезия · ${anesSpanText(v)}${v.procedure ? ' · ' + v.procedure : ''}`} aria-label={`Анестезия ${anesSpanText(v)}`}>
        {inside && <><b>{main}</b>{sub ? <small>{sub}</small> : null}</>}
      </button>}
      {!sg.invalid && bar && !inside && <button className={`albl ${leftSide ? 'l' : ''}`} onClick={open} aria-hidden="true" tabIndex={-1}
        style={{ left: `calc(var(--lw) + var(--cw) * ${leftSide ? bar.left : bar.left + bar.width})` }}><b>{main}</b>{sub ? <small>{sub}</small> : null}</button>}
    </div>
  );
}

/** Одна инфузия — своя полоса на сетке суток: от старта до стопа, каждый отрезок (новая скорость/состав) — отдельный блок, паузы и плановые смены скорости. */
function InfLane({ v, day, now, weightKg, win, rateOrders, nc, slots, setOpen }: { v: InfusionView; day: PatientDay; now: Date; weightKg: number | null; win: number | null; rateOrders: OrderView[]; nc: (i: number, extra?: string) => string; slots: number[]; setOpen: (o: Open) => void }) {
  const from = dayStart(day.date).getTime(), to = from + 24 * 3600000, nowMs = now.getTime();
  const total = infusionTotal(v, from, to, nowMs, weightKg);
  const cur = v.current ?? v.lastRunning ?? v.segments[v.segments.length - 1];
  const name = v.segments[0].solution;
  const planBySlot = new Map<number, OrderView>();
  for (const o of rateOrders) planBySlot.set(o.slot, o);
  return (
    <div className="gr inf" data-row={`inf:${v.infusionId}`}>
      <button className="gl" onClick={() => setOpen({ t: 'inf', infusionId: v.infusionId })}>
        <span className="n">{name}{v.pausedMs != null ? <span className="inf-badge-paused">пауза</span> : null}</span>
        <span className="s">{v.stoppedMs ? `стоп ${hhmm(new Date(v.stoppedMs))}` : v.pausedMs != null ? `пауза ${hhmm(new Date(v.pausedMs))}` : rateText(cur)}{total.ml != null ? ` · Σ ${fmtMl(total.ml)} мл` : ''}</span>
      </button>
      {slots.map(i => {
        const plan = planBySlot.get(i);
        if (!plan) return <div key={i} className={nc(i)} />;
        const st = orderState(plan, dayTime(day, now), win);
        return (
          <div key={i} className={nc(i, 'inf-plan-cell')}>
            <button
              className={`inf-plan ${st}`}
              onClick={() => setOpen({ t: 'inf', infusionId: v.infusionId, focusOrderId: plan.id })}
              title={`Плановая смена скорости в ${hhmm(plan.plannedAt)}: ${infRateMarkerText(plan)}`}
              aria-label={`План ${infRateMarkerText(plan)} в ${hourLabel(i)}`}
            >
              {st === 'overdue' ? '⏱ ' : ''}{infRateMarkerText(plan)}
            </button>
          </div>
        );
      })}
      {v.segments.map(sg => {
        const a = Math.max(sg.startMs, from), e = Math.min(segEnd(sg, nowMs), to);
        if (e <= a && sg.endMs != null) return null;
        const bar = clipBar((a - from) / 3600000, Math.max((e - a) / 3600000, 0.25), slots);
        if (!bar) return null;
        const { left, width } = bar;
        return <button key={sg.eventId} className={`ibar ${sg.endMs == null ? 'open' : ''} ${sg.startMs < from || (a - from) / 3600000 < offsetOf(slots) ? 'cutl' : ''}`} style={{ left: `calc(var(--lw) + var(--cw) * ${left})`, width: `calc(var(--cw) * ${width})` }}
          onClick={() => setOpen({ t: 'inf', infusionId: v.infusionId })} title={`${sg.solution}${sg.additives ? ' + ' + sg.additives : ''} · ${rateText(sg)} · с ${hhmm(new Date(sg.startMs))}${sg.endMs ? ' до ' + hhmm(new Date(sg.endMs)) : ''}`}>
          <b>{rateText(sg)}</b><small>{hhmm(new Date(sg.startMs))}</small></button>;
      })}
      {v.pauses.map(ps => {
        const a = Math.max(ps.startMs, from), e = Math.min(segEnd(ps, nowMs), to);
        if (e <= a && ps.endMs != null) return null;
        const bar = clipBar((a - from) / 3600000, Math.max((e - a) / 3600000, 0.25), slots);
        if (!bar) return null;
        const { left, width } = bar;
        return <button key={ps.eventId} className={`ibar paused ${ps.endMs == null ? 'open' : ''} ${ps.startMs < from ? 'cutl' : ''}`} style={{ left: `calc(var(--lw) + var(--cw) * ${left})`, width: `calc(var(--cw) * ${width})` }}
          onClick={() => setOpen({ t: 'inf', infusionId: v.infusionId })} title={`Пауза · с ${hhmm(new Date(ps.startMs))}${ps.endMs ? ' до ' + hhmm(new Date(ps.endMs)) : ''}`}>
          <b>пауза</b><small>{hhmm(new Date(ps.startMs))}</small></button>;
      })}
    </div>
  );
}

/** Карточка «Списания»: препараты клиники за эти сутки с переключением «Списан» в одно касание; «Свой» вынесен отдельно. */
function BillingCard({ day, rxs, events, now, locked, setOpen }: { day: PatientDay; rxs: Prescription[]; events: MarkEvent[]; now: Date; locked: boolean; setOpen: (o: Open) => void }) {
  const [me] = useInitials();
  const [collapsed, setCollapsed] = useState(false);
  const clinicRxs = rxs.filter(r => !r.cancelledAt && !r.ownerSupply && !isProcedure(r));
  const ownerRxs = rxs.filter(r => !r.cancelledAt && !!r.ownerSupply && !isProcedure(r));
  if (clinicRxs.length === 0 && ownerRxs.length === 0) return null;
  const billedCount = clinicRxs.filter(r => r.billed).length;
  const [error, setError] = useState('');
  const busy = useRef(false);
  const toggle = async (rx: Prescription) => {
    if (locked || busy.current) return;
    if (!me) { setOpen({ t: 'rx', rx }); return; }
    busy.current = true;
    setError('');
    try {
      const approval = !rx.billed ? await askManualBilling(rx, day.id) : '';
      if (approval === null) return;
      await setRxBilled(rx, day.id, !rx.billed, me, approval);
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    finally { busy.current = false; }
  };
  return (
    <div className="card" style={{ textAlign: 'left' }}>
      <div className="h" style={{ margin: '0 0 8px' }}>
        <span>Списания{clinicRxs.length > 0 ? <small className="muted" style={{ marginLeft: 8, textTransform: 'none', letterSpacing: 0 }}>списано {billedCount} из {clinicRxs.length}</small> : null}</span>
        <button className="link" type="button" onClick={() => setCollapsed(c => !c)}>{collapsed ? 'Показать' : 'Скрыть'}</button>
      </div>
      {error && <div className="err" role="alert">{error}</div>}
      {!collapsed && <>
        {clinicRxs.length === 0 && <div className="muted small">Препаратов клиники к списанию нет.</div>}
        {clinicRxs.map(rx => (
          <div key={rx.id} className="bill-row">
            <button type="button" className="bill-info" onClick={() => setOpen({ t: 'rx', rx })}>
              <b>{rx.drug}</b>
              <small className="muted">
                {[rx.route, rx.frequency].filter(Boolean).join(' · ')}
                {rx.billed && rx.billedAt ? ` · списан ${hhmm(rx.billedAt)}${rx.billedBy ? ' ' + rx.billedBy : ''}` : ''}
              </small>
              {futureWarningFor([rx], events.filter(e => e.patientDayId === day.id || e.patientDayId === rx.patientDayId), now.getTime()) && <small role="alert" style={{ display: 'block', fontWeight: 700 }}>{futureWarningFor([rx], events.filter(e => e.patientDayId === day.id || e.patientDayId === rx.patientDayId), now.getTime())}</small>}
            </button>
            <button type="button" className={`bill-btn ${rx.billed ? 'on' : ''}`} disabled={locked} onClick={() => toggle(rx)}>
              {rx.billed ? '✓ Списан' : 'Списать'}
            </button>
          </div>
        ))}
        {ownerRxs.length > 0 && (
          <div className="muted small" style={{ marginTop: clinicRxs.length ? 10 : 0 }}>
            <b>Свой (не списывать):</b> {ownerRxs.map(r => r.drug).join(', ')}
          </div>
        )}
      </>}
    </div>
  );
}

/** Карточка «Инфузии»: список, одно касание «Пауза / Возобновить», итог объёма за сутки по каждой и общий (для баланса жидкости). */
function InfusionsCard({ day, views, events, now, weightKg, locked, setOpen }: { day: PatientDay; views: InfusionView[]; events: MarkEvent[]; now: Date; weightKg: number | null; locked: boolean; setOpen: (o: Open) => void }) {
  const [saveBusy, saveBusyGuard] = useSaveGuard();
  const [me] = useInitials();
  const from = dayStart(day.date).getTime(), to = from + 24 * 3600000;
  const totals = views.map(v => infusionTotal(v, from, to, now.getTime(), weightKg));
  const sum = sumTotals(totals);
  const openPlans = liveOrders(events).filter(o => isInfRateOrder(o) && o.status === 'open');
  const legacy = day.infusion;
  const hasLegacy = !!(legacy.solution || legacy.rate || legacy.additives);
  const togglePause = async (v: InfusionView) => {
    if (!me) { setOpen({ t: 'inf', infusionId: v.infusionId }); return; }
    const t = new Date(Math.max(clockNowMs(), v.lastEventMs)).toISOString();
    if (v.pausedMs != null) {
      const base = v.lastRunning ?? v.segments[v.segments.length - 1];
      await addInfEvent({
        patientId: day.patientId, patientDayId: day.id, infusionId: v.infusionId, kind: 'resume', time: t, authorInitials: me,
        solution: base.solution, additives: base.additives, rate: base.rate, rateUnit: base.rateUnit,
      });
    } else if (v.current) {
      await addInfEvent({
        patientId: day.patientId, patientDayId: day.id, infusionId: v.infusionId, kind: 'pause', time: t, authorInitials: me,
        solution: '', additives: '', rate: '', rateUnit: '',
      });
    }
  };
  return (
    <div className="card" style={{ textAlign: 'left' }}>
      <div className="h" style={{ margin: '0 0 8px' }}><span>Инфузии</span><button className="link" disabled={locked} onClick={() => setOpen({ t: 'inf', infusionId: null })}>+ Начать</button></div>
      {(day.plannedInfusions ?? []).map(pi => <div key={pi.id} className="infrow-wrap"><button className="infrow" disabled={locked} onClick={() => setOpen({ t: 'inf', infusionId: null, prefill: pi })}><span><b>{pi.solution || '—'}</b><small className="muted">{[pi.rate, pi.rateUnit].filter(Boolean).join(' ')}{pi.additives ? ' · ' + pi.additives : ''} · не запущена</small></span><span className={pi.needsReview ? 'pill amber' : 'pill notice'}>{pi.needsReview ?? 'перенесено'}</span></button>{!locked && <button className="inf-quick" onClick={() => void updateWithLog(db.days, 'сутки', day.id, day, { plannedInfusions: day.plannedInfusions!.filter(x => x.id !== pi.id) }, me || '—')}>Убрать</button>}</div>)}
      {views.length === 0 && !(day.plannedInfusions ?? []).length && <div className="muted">Инфузий нет</div>}
      {views.map((v, i) => {
        const cur = v.current ?? v.lastRunning ?? v.segments[v.segments.length - 1], t = totals[i];
        const plans = openPlans.filter(o => o.infusionId === v.infusionId);
        return (
          <div key={v.infusionId} className="infrow-wrap">
            <button className="infrow" onClick={() => setOpen({ t: 'inf', infusionId: v.infusionId })}>
              <span>
                <b>{v.segments[0].solution}{v.pausedMs != null ? <span className="inf-badge-paused">пауза</span> : null}</b>
                <small className="muted">
                  {v.stoppedMs
                    ? `остановлена ${hhmm(new Date(v.stoppedMs))}`
                    : v.pausedMs != null
                      ? `на паузе с ${hhmm(new Date(v.pausedMs))} · было ${rateText(cur)}`
                      : `${rateText(cur)}${cur.additives ? ' · ' + cur.additives : ''}`}
                  {v.segments.length > 1 ? ` · отрезков: ${v.segments.length}` : ''}
                  {plans.length > 0 ? ` · план ${plans.map(o => `${hhmm(o.plannedAt)} ${infRateMarkerText(o)}`).join(', ')}` : ''}
                </small>
              </span>
              <b className="tot">{t.ml != null ? `${fmtMl(t.ml)} мл` : '—'}{t.needsWeight ? <small className="muted">нужен вес</small> : t.notVolume && t.ml == null ? <small className="muted">{cur.rateUnit}</small> : null}</b>
            </button>
            {!locked && v.stoppedMs == null && (
              <button className={`inf-quick ${v.pausedMs != null ? 'resume' : ''}`} disabled={saveBusy} onClick={saveBusyGuard(async () => { await togglePause(v); })}>
                {v.pausedMs != null ? 'Возобновить' : 'Пауза'}
              </button>
            )}
          </div>
        );
      })}
      {views.length > 0 && <div className="infsum"><span>Введено за сутки</span><b>{sum.ml != null ? `${fmtMl(sum.ml)} мл` : '—'}</b></div>}
      {views.length > 0 && sum.partial && <div className="muted small">В сумму не входят инфузии в единицах без объёма (например, мкг/кг/мин) и мл/кг/ч без веса дня.</div>}
      {hasLegacy && <div className="muted small" style={{ marginTop: 8 }}>Прежняя запись (до обновления): {legacy.solution || '—'}, {legacy.rate ? `${legacy.rate} ${legacy.rateUnit ?? ''}`.trim() : 'скорость не указана'}{legacy.additives ? `, ${legacy.additives}` : ''}</div>}
    </div>
  );
}
