import { QuickMarks, RoundsScreen } from './Rounds';
import { activeQuickMarks } from '../db/rounds';
import { useMemo, useState, type ReactNode } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { createNextDay, createPatientDay, openFutureDayNow, createPlannedDays, db, getDefaultWindow, readmitPatient, readmitSource, updateWithLog, type Outcome, type Patient, type PatientDay } from '../db/db';
import { findDuplicatePatients } from '../core/duplicates';
import { comparePatients, SEVERITIES, severityLabel, severityOf, type Severity } from '../core/severity';
import { clinicLocale, admitStart, dayDisplayStart, dayKeyFor, nextDayKey, ruDate, ruDateShort } from '../core/day';
import { overdueSplit, overdueText } from '../core/compute';
import { SPECIES, STATUSES } from '../core/rows';
import { currentOutcome, episodeFirst, isLethalOutcome, outcomeLabel } from '../core/outcome';
import { validateBirth } from '../core/age';
import { Field, InitialsPicker, Sheet, useInitials, useNow, useSaveGuard } from './common';
import { DaysSheet } from './DaysSheet';
import { countsByDay, sortDaysNewest } from '../core/audit';
import { BrandMark } from './brand';
import { rxsOnDay } from '../db/courseApply';
import { wardOf, type WardId } from '../core/ward';
import type { Prescription } from '../db/db';
import { WardField } from './sheets';
import { matchAnesthesiaForPatient, type LiveAnesthesiaCase } from '../core/anesthesiaLive';
import { AnesthesiaLiveBanner, AnesthesiaLiveSheet, useAnesthesiaLive } from './AnesthesiaLiveView';
import { isPlannedPatient, normalizePhoneHref, type PatientAdmissionStatus } from '../core/patientMeta';
import { clockNow } from '../core/clock';
import type { PatientCardDraft } from '../core/patientCardOcr';
import { PatientPhotoFill, photoFieldClass, type PhotoFieldKey, type PhotoFieldMap } from './PatientPhotoFill';
import { labsBadgeText, pendingLabs } from '../core/summary';
import { changeAlerts, changeBadge } from '../core/changeAlerts';
import { SoundToggle, useChangeAlertData, useRemoteChangeChime } from './changeAlerts';

export function PatientList({ onOpen, onBoard, onPlan, topRight }: { onOpen: (id: string) => void; onBoard?: () => void; onPlan?: () => void; topRight: ReactNode }) {
  const [saveBusy, saveBusyGuard] = useSaveGuard();
  const now = useNow();
  const [me] = useInitials();
  const syncTick = useLiveQuery(() => db.kv.get('syncTick'), []);
  const data = useLiveQuery(async () => {
    const [rawPatients, rawDays, rxs, events, outcomes, infs] = await Promise.all([db.patients.toArray(), db.days.toArray(), db.prescriptions.toArray(), db.events.toArray(), db.outcomes.toArray(), db.infEvents.toArray()]);
    const patients = rawPatients.filter(p => !p.archivedAt);
    const days = rawDays.filter(d => !d.archivedAt);
    return { patients, days, rxs, events, outcomes, infs };
  }, [syncTick?.value]);
  const [creating, setCreating] = useState(false);
  const [rounds, setRounds] = useState(false);
  const [sevDay, setSevDay] = useState<string | null>(null);
  const [showClosed, setShowClosed] = useState(false);
  const [closedQ, setClosedQ] = useState('');
  const [q, setQ] = useState('');
  const [readmitId, setReadmitId] = useState<string | null>(null);
  const { cases: anesCases } = useAnesthesiaLive();
  const [viewAnes, setViewAnes] = useState<LiveAnesthesiaCase | null>(null);
  const [daysOf, setDaysOf] = useState<string | null>(null);
  const [openNowError, setOpenNowError] = useState<{ id: string; text: string } | null>(null);
  const today = dayKeyFor(now);
  const plan = nextDayKey(today);
  const win = getDefaultWindow();
  const allCounts = data ? countsByDay(data.days, data.events, data.rxs, data.infs) : {};
  const alertData = useChangeAlertData();
  const alertsOf = (d: PatientDay | undefined) => d && alertData && !d.closedAt ? changeAlerts(d, alertData.rxs, alertData.edits, alertData.infEvents, alertData.events, now) : [];
  useRemoteChangeChime(data && alertData ? active0() : undefined);
  function active0() { return (data?.patients ?? []).flatMap(p => { const ds = data!.days.filter(d => d.patientId === p.id); const last = ds.filter(d => d.date <= today).sort((a, b) => b.date.localeCompare(a.date))[0]; return alertsOf(last); }); }
  const rows = (data?.patients ?? []).map(p => {
    const days = episodeFirst(sortDaysNewest(data!.days.filter(d => d.patientId === p.id), allCounts));
    // Открываем лист текущих суток; заранее созданный лист следующих — отдельной кнопкой «План».
    const last = days.find(d => d.date <= today) ?? days[0];
    const planned = days.find(d => d.date === plan);
    const od = last ? overdueSplit(last, rxsOnDay(last, data!.rxs, data!.days), data!.events.filter(e => e.patientDayId === last.id), now, win) : { rx: 0, mon: 0 };
    const hasW = last ? data!.events.some(e => e.patientDayId === last.id && e.kind === 'weight' && e.status !== 'void') : false;
    const outcome = currentOutcome(data!.outcomes.filter(o => o.patientId === p.id), days);
    const labs = last ? pendingLabs(last, data!.events, now, !!outcome) : [];
    return { p, days, last, od, hasW, outcome, planned, labs };
  }).filter(r => r.last);
  // Закрытые исходом уходят из активного списка, но остаются доступными для просмотра.
  const closed = rows.filter(r => r.outcome).sort((a, b) => b.outcome!.time.localeCompare(a.outcome!.time));
  const plannedPatients = rows.filter(r => !r.outcome && isPlannedPatient(r.p)).sort((a, b) => a.p.name.localeCompare(b.p.name, 'ru'));
  const active = rows.filter(r => !r.outcome && !isPlannedPatient(r.p)).sort((a, b) => comparePatients(
      { severity: severityOf(a.last), overdue: a.od.rx + a.od.mon + (a.od.ord ?? 0), name: a.p.name },
      { severity: severityOf(b.last), overdue: b.od.rx + b.od.mon + (b.od.ord ?? 0), name: b.p.name }));

  const searching = !!q.trim();
  const foundActive = active.filter(({ p }) => matchesPatient(p, q));
  const foundPlanned = plannedPatients.filter(({ p }) => matchesPatient(p, q));
  const foundClosed = searching ? closed.filter(({ p }) => matchesPatient(p, q)) : closed;

  if (rounds && data) return <RoundsScreen patients={active} outcomes={data.outcomes} days={data.days} onClose={() => setRounds(false)} />;

  return (
    <>
      <div className="top"><BrandMark /><h1>Пациенты ОРИТ</h1><SoundToggle />{topRight}</div>
      <div className="main">
        <div className="plist-toolbar" style={{ display: 'flex', justifyContent: 'flex-start', alignItems: 'center', margin: '4px 4px 14px' }}>
          <span className="muted dayrange"><span className="full">Сутки {ruDate(today)} · <span className="nowrap">12:00–11:00</span></span><span className="short">Сутки {ruDateShort(today)} · <span className="nowrap">12–11</span></span></span>
          <SearchBox className="plist-search" value={q} onChange={setQ} placeholder="Поиск: кличка, код, владелец" />
          <div style={{ display: 'flex', gap: 10, alignItems: 'center', marginLeft: 'auto' }}>
            {onBoard && <button className="btn sec" type="button" onClick={onBoard}>Доска</button>}
            <button className="btn sec rounds-open" type="button" disabled={!data || active.length === 0} onClick={() => setRounds(true)}>Обход</button>
            {onPlan && <button className="btn sec plan-open" type="button" onClick={onPlan}>План смены</button>}
            {active.some(r => r.last!.date === today && !r.planned) && <button className="btn sec" type="button" onClick={() => void createPlannedDays(today, plan)}>Листы с 12:00</button>}
            <button className="btn pri" onClick={() => setCreating(true)}>+ Пациент</button>
          </div>
        </div>
        {data && !searching && active.length === 0 && plannedPatients.length === 0 && <div className="empty">Пациентов пока нет. Нажмите «+ Пациент».</div>}
        {data && searching && !foundActive.length && !foundPlanned.length && !foundClosed.length && <div className="empty">Никого не найдено.</div>}
        <div className="plist">
          {foundActive.map(({ p, days, last, od, hasW, planned, labs }) => (
            <div key={p.id} className={`card pcard sev-${severityOf(last) || 'none'}`}>
              <button style={{ textAlign: 'left' }} onClick={() => onOpen(last!.id)}>
                <div className="row1"><b>{p.name || 'Без клички'}</b><span className="muted">{p.species}</span>{od.rx + od.mon + (od.ord ?? 0) > 0 && <span className="ovd" style={{ marginLeft: 'auto' }}><b>⏱ {od.rx + od.mon + (od.ord ?? 0)} просрочено</b><small>{overdueText(od)}</small></span>}</div>
                {labs.length > 0 && <div className="labs-badge in-card">{labsBadgeText(labs)}</div>}
                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 6 }}>
                  {last!.status && <span className="tag st">{last!.status}</span>}
                  {p.code && <span className="tag">{p.code}</span>}
                  <span className="tag">День {last!.hospitalDay || '—'}</span>
                  <span className="tag">{dayTag(last!)}</span>
                  {alertsOf(last).length > 0 && <span className="pill amber">{changeBadge(alertsOf(last))}</span>}
                </div>
                {last!.problems && <div className="muted" style={{ marginTop: 6, fontSize: 15 }}>{last!.problems}</div>}
              </button>
              {last!.date > today ? (
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                  <span className="pill notice">Лист с 12:00</span>
                  <button type="button" className="btn sec" style={{ minHeight: 44, padding: '0 14px', fontSize: 15 }} onClick={async () => {
                    try {
                      setOpenNowError(null);
                      onOpen(await openFutureDayNow(last!.id, me));
                    } catch (e) {
                      setOpenNowError({ id: p.id, text: e instanceof Error ? e.message : String(e) });
                    }
                  }}>Открыть на сейчас</button>
                  {openNowError?.id === p.id && <span className="err" role="alert">{openNowError.text}</span>}
                </div>
              ) : <QuickMarks patient={p} active={activeQuickMarks(days, data!.events, p.id, now)} />}
              {(() => { const live = matchAnesthesiaForPatient(anesCases, p); return live ? <AnesthesiaLiveBanner c={live} compact onView={() => setViewAnes(live)} /> : null; })()}
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                <button className={`sevbtn sev-${severityOf(last) || 'none'}`} onClick={() => setSevDay(last!.id)}>{severityOf(last) ? `Тяжесть: ${severityLabel(severityOf(last)).toLowerCase()}` : 'Тяжесть: не задана'}</button>
                {!hasW && <span className="pill amber">Нет веса на эти сутки</span>}
                {last!.date < today && <button className="link" disabled={saveBusy} onClick={saveBusyGuard(async () => { let k = last!.date; while (k < today) k = nextDayKey(k); onOpen((await createNextDay(last!, k)).id); })}>Новые сутки</button>}
                {last!.date > today ? null : planned ? <button className="pill notice" onClick={() => onOpen(planned.id)}>План с 12:00 ›</button>
                  : last!.date === today && <button className="link" disabled={saveBusy} onClick={saveBusyGuard(async () => onOpen((await createNextDay(last!, plan)).id))}>План с 12:00</button>}
                {(() => { const href = normalizePhoneHref(p.ownerPhone); return href ? <a className="phone-chip" href={href} onClick={e => e.stopPropagation()}>📞 {p.ownerPhone}</a> : null; })()}
                <button className="dayslink" onClick={() => setDaysOf(p.id)}>Все сутки ({days.length})</button>
              </div>
            </div>
          ))}
        </div>
        {foundPlanned.length > 0 && <>
          <div className="planned-sec-h">Запланированы ({foundPlanned.length})</div>
          <div className="plist">
            {foundPlanned.map(({ p, days, last }) => (
              <div key={p.id} className="card pcard planned">
                <button style={{ textAlign: 'left' }} onClick={() => onOpen(last!.id)}>
                  <div className="row1"><b>{p.name || 'Без клички'}</b><span className="muted">{p.species}</span><span className="pill notice" style={{ marginLeft: 'auto' }}>Запланирован</span></div>
                  <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 6 }}>
                    {p.code && <span className="tag">{p.code}</span>}
                    {p.ownerName && <span className="tag">{p.ownerName}</span>}
                    <span className="tag">{ruDate(last!.date)}</span>
                  </div>
                  {last!.problems && <div className="muted" style={{ marginTop: 6, fontSize: 15 }}>{last!.problems}</div>}
                </button>
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                  <button className="btn pri" style={{ minHeight: 44, padding: '0 14px', fontSize: 14 }} onClick={() => void updateWithLog(db.patients, 'пациент', last!.id, p, { status: 'active' }, me)}>Поступил в ОРИТ</button>
                  {(() => { const href = normalizePhoneHref(p.ownerPhone); return href ? <a className="phone-chip" href={href} onClick={e => e.stopPropagation()}>📞 {p.ownerPhone}</a> : null; })()}
                  <button className="dayslink" onClick={() => setDaysOf(p.id)}>Все сутки ({days.length})</button>
                </div>
              </div>
            ))}
          </div>
        </>}
        {foundClosed.length > 0 && <>
          <div className="h" style={{ marginTop: 22 }}>{searching ? <span>В закрытых картах · {foundClosed.length}</span> : <><span>Закрытые карты ({closed.length})</span><button className="link" onClick={() => setShowClosed(!showClosed)}>{showClosed ? 'Скрыть' : 'Показать'}</button></>}</div>
          {!searching && showClosed && <SearchBox value={closedQ} onChange={setClosedQ} placeholder="Поиск: кличка, код, владелец" />}
          {(searching || showClosed) && <div className="plist">{(searching ? foundClosed : closed.filter(({ p }) => matchesPatient(p, closedQ))).map(({ p, days, last, outcome }) => (
            <div key={p.id} className="card pcard closed">
              <button style={{ textAlign: 'left' }} onClick={() => onOpen(last!.id)}>
                <div className="row1"><b>{p.name || 'Без клички'}</b><span className="muted">{p.species}</span><span className="tag out" style={{ marginLeft: 'auto' }}>{outcomeLabel(outcome!.kind)}</span></div>
                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 6 }}>
                  {p.code && <span className="tag">{p.code}</span>}
                  <span className="tag">{clinicLocale(new Date(outcome!.time), { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })}</span>
                  <span className="tag">{outcome!.doctor}</span>
                </div>
              </button>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}><button className="dayslink" onClick={() => setDaysOf(p.id)}>Все сутки ({days.length})</button>
                {!isLethalOutcome(outcome!.kind) && <button type="button" className="btn sec" style={{ minHeight: 44, padding: '0 14px', marginLeft: 'auto' }} onClick={() => setReadmitId(p.id)}>Вернуть в ОРИТ</button>}</div>
            </div>))}</div>}
        </>}
        <div className="legend" aria-label="Легенда тяжести пациента">
          <b className="lg-t">Тяжесть:</b>
          <span><i className="sev-legend-dot" style={{ background: 'var(--sev-green)' }} aria-hidden="true" />стабильный</span>
          <span><i className="sev-legend-dot" style={{ background: 'var(--amber)' }} aria-hidden="true" />нестабильный</span>
          <span className="sev-critical-label"><i className="sev-legend-dot" aria-hidden="true" />критический</span>
        </div>
      </div>
      {sevDay && data && <SeveritySheet day={data.days.find(d => d.id === sevDay)!} name={data.patients.find(p => p.id === data.days.find(d => d.id === sevDay)?.patientId)?.name ?? ''} onClose={() => setSevDay(null)} />}
      {viewAnes && <AnesthesiaLiveSheet caseId={viewAnes.id} initialCase={viewAnes} onClose={() => setViewAnes(null)} />}
      {creating && <NewPatient patients={data?.patients ?? []} days={data?.days ?? []} outcomes={data?.outcomes ?? []} allCounts={allCounts} onOpenExisting={id => { setCreating(false); onOpen(id); }} onReadmit={id => { setCreating(false); setReadmitId(id); }} onClose={() => setCreating(false)} onCreated={id => { setCreating(false); onOpen(id); }} now={now} />}
      {readmitId && data && (() => { const p = data.patients.find(x => x.id === readmitId); return p ? <ReadmitSheet patient={p} onClose={() => setReadmitId(null)} onDone={id => { setReadmitId(null); onOpen(id); }} /> : null; })()}
      {daysOf && data && (() => {
        const p = data.patients.find(x => x.id === daysOf);
        const days = data.days.filter(d => d.patientId === daysOf);
        const last = days[0];
        return <DaysSheet patient={p} days={days} currentId={last?.id ?? ''} counts={allCounts} locked={!!active.find(r => r.p.id === daysOf)?.outcome || !!closed.find(r => r.p.id === daysOf)?.outcome} onOpen={id => { setDaysOf(null); onOpen(id); }} onClose={() => setDaysOf(null)} />;
      })()}
      <div className="muted" style={{ fontSize: 11, textAlign: 'center', margin: '18px 0 6px' }}>Версия {typeof __APP_VERSION__ === 'string' ? __APP_VERSION__ : 'dev'}</div>
    </>
  );
}

/** Дата на карточке: у короткого Дня 1 — настоящая календарная дата начала и час, а не ключ суток (до 12:00 это вчера). */
function dayTag(d: PatientDay): string {
  const st = dayDisplayStart(d.date, d.startSlot);
  return st ? `${ruDate(st.date)} · с ${String(st.hour).padStart(2, '0')}:00` : ruDate(d.date);
}

export function NewPatient({ patients, days, outcomes, allCounts, onOpenExisting, onReadmit, onClose, onCreated, now }: {
  patients: Patient[]; days: PatientDay[]; outcomes: Outcome[]; allCounts: ReturnType<typeof countsByDay>;
  onOpenExisting: (dayId: string) => void; onReadmit: (patientId: string) => void; onClose: () => void; onCreated: (id: string) => void; now: Date;
}) {
  const [saveBusy, saveBusyGuard] = useSaveGuard();
  const [f, setF] = useState({ ownerName: '', ownerPhone: '', admissionStatus: 'active' as PatientAdmissionStatus, birthDate: '', ageYears: '', ageMonths: '', code: '', name: '', species: 'собака', ward: 'dogs' as WardId | '', date: dayKeyFor(now), hospitalDay: '1', doctor: '', status: '', problems: '' });
  const [photoFields, setPhotoFields] = useState<PhotoFieldMap>({});
  const [saving, setSaving] = useState(false);
  const dups = useMemo(
    () => findDuplicatePatients(patients, outcomes, { code: f.code, name: f.name, ownerName: f.ownerName, species: f.species }),
    [patients, outcomes, f.code, f.name, f.ownerName, f.species],
  );
  const clearPhoto = (k: PhotoFieldKey) => setPhotoFields(cur => { if (!cur[k]) return cur; const n = { ...cur }; delete n[k]; return n; });
  const s = (k: keyof typeof f) => (v: string) => { setF(cur => ({ ...cur, [k]: v })); clearPhoto(k as PhotoFieldKey); };
  const onSpecies = (x: string) => { setF(cur => ({ ...cur, species: x, ward: cur.ward === 'infectious' ? 'infectious' : (wardOf({ species: x }) || '') })); clearPhoto('species'); };
  const applyDraft = (d: PatientCardDraft) => {
    const marks: PhotoFieldMap = {};
    setF(cur => {
      const next = { ...cur };
      if (d.name) { next.name = d.name.value; marks.name = d.name.confidence; }
      if (d.code) { next.code = d.code.value; marks.code = d.code.confidence; }
      if (d.ownerName) { next.ownerName = d.ownerName.value; marks.ownerName = d.ownerName.confidence; }
      if (d.ownerPhone) { next.ownerPhone = d.ownerPhone.value; marks.ownerPhone = d.ownerPhone.confidence; }
      if (d.species) { next.species = d.species.value; next.ward = cur.ward === 'infectious' ? 'infectious' : (wardOf({ species: d.species.value }) || ''); marks.species = d.species.confidence; }
      if (d.age?.value.birthDate) { next.birthDate = d.age.value.birthDate; next.ageYears = ''; next.ageMonths = ''; marks.birthDate = d.age.confidence; }
      else if (d.age) {
        if (d.age.value.ageYears) { next.ageYears = d.age.value.ageYears; marks.ageYears = d.age.confidence; }
        if (d.age.value.ageMonths) { next.ageMonths = d.age.value.ageMonths; marks.ageMonths = d.age.confidence; }
      }
      return next;
    });
    setPhotoFields(cur => ({ ...cur, ...marks }));
  };
  const be = validateBirth(f.birthDate, f.date);
  const ok = !!(f.name.trim() || f.code.trim()) && !be;
  return (
    <Sheet title="Новый пациент" onClose={onClose}>
      <PatientPhotoFill onApply={applyDraft} hasHighlights={Object.keys(photoFields).length > 0} onConfirmAll={() => setPhotoFields({})} />
      <div className="fields">
        <Field label="Кличка" value={f.name} onChange={s('name')} className={photoFieldClass(photoFields, 'name')} autoFocus />
        <Field label="Код пациента" value={f.code} onChange={s('code')} className={photoFieldClass(photoFields, 'code')} />
        <Field label="Владелец" value={f.ownerName} onChange={s('ownerName')} className={photoFieldClass(photoFields, 'ownerName')} wide />
        <Field label="Телефон владельца" type="tel" value={f.ownerPhone} onChange={s('ownerPhone')} placeholder="+7 978 ..." className={photoFieldClass(photoFields, 'ownerPhone')} wide />
        <div className="w"><div className="muted small" style={{ margin: '4px 2px 6px' }}>Поступление</div>
          <div className="seg">
            <button type="button" className={f.admissionStatus === 'active' ? 'on' : ''} onClick={() => setF(cur => ({ ...cur, admissionStatus: 'active' }))}>В ОРИТ</button>
            <button type="button" className={f.admissionStatus === 'planned' ? 'on' : ''} onClick={() => setF(cur => ({ ...cur, admissionStatus: 'planned' }))}>Запланирован</button>
          </div>
        </div>
        <div className="w"><div className="muted small" style={{ margin: '4px 2px 6px' }}>Вид{photoFields.species ? ' · с фото' : ''}</div>
          <div className={`seg ${photoFieldClass(photoFields, 'species')}`}>{SPECIES.map(x => <button key={x} className={f.species === x ? 'on' : ''} onClick={() => onSpecies(x)}>{x}</button>)}</div></div>
        <WardField value={f.ward} onChange={v => setF(cur => ({ ...cur, ward: v }))} />
        {f.admissionStatus === 'planned' && <Field label="Сутки с 12:00" type="date" value={f.date} onChange={s('date')} />}
        <Field label="День стационара" value={f.hospitalDay} inputMode="numeric" onChange={s('hospitalDay')} />
        <Field label="Ответственный врач" value={f.doctor} onChange={s('doctor')} wide />
        <div className="w"><div className="muted small" style={{ margin: '4px 2px 6px' }}>Статус</div>
          <div className="seg">{STATUSES.map(x => <button key={x} className={f.status === x ? 'on' : ''} onClick={() => s('status')(f.status === x ? '' : x)}>{x}</button>)}</div></div>
        <Field label="Дата рождения" type="date" value={f.birthDate} onChange={s('birthDate')} className={photoFieldClass(photoFields, 'birthDate')} wide />
        {!f.birthDate && <><Field label="Возраст приблизительно: лет" value={f.ageYears} inputMode="numeric" onChange={x => s('ageYears')(x.replace(/\D/g, ''))} className={photoFieldClass(photoFields, 'ageYears')} />
          <Field label="и месяцев" value={f.ageMonths} inputMode="numeric" onChange={x => s('ageMonths')(x.replace(/\D/g, ''))} className={photoFieldClass(photoFields, 'ageMonths')} /></>}
        <Field label="Проблемы" value={f.problems} onChange={s('problems')} wide />
      </div>
      {dups.length > 0 && (
        <div className="dup-warn" role="status">
          <div><b>Похожая карта уже есть</b> — проверьте перед созданием новой, чтобы не плодить дубли:</div>
          {dups.slice(0, 3).map(p => {
            const pDays = episodeFirst(sortDaysNewest(days.filter(d => d.patientId === p.id), allCounts));
            const target = pDays.find(d => d.date <= dayKeyFor(now)) ?? pDays[0];
            const closedOut = currentOutcome(outcomes.filter(o => o.patientId === p.id), pDays);
            const meta = [p.ownerName, p.code ? `№ ${p.code}` : '', p.species].filter(Boolean).join(' · ');
            return (
              <div key={p.id} className="dup-row">
                <span><b>{p.name || 'Без клички'}</b>{meta ? `, ${meta}` : ''}</span>
                <span style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                  {target && <button type="button" className="btn sec" style={{ minHeight: 44, padding: '0 12px', fontSize: 13 }} onClick={() => onOpenExisting(target.id)}>Открыть существующую</button>}
                  {closedOut && !isLethalOutcome(closedOut.kind) && <button type="button" className="btn pri" style={{ minHeight: 44, padding: '0 12px', fontSize: 13 }} onClick={() => onReadmit(p.id)}>Принять повторно</button>}
                </span>
              </div>
            );
          })}
        </div>
      )}
      {be && <div className="err">{be}</div>}
      <div className="actions sticky-actions"><button className="btn pri" disabled={!ok || saving || saveBusy} onClick={saveBusyGuard(async () => {
        if (saving) return;
        setSaving(true);
        try {
          // Момент создания, а не открытия формы: форма могла быть открыта до смены часа или до 12:00.
          const planned = f.admissionStatus === 'planned', admit = admitStart(clockNow());
          const d = await createPatientDay({ code: f.code.trim(), name: f.name.trim(), species: f.species, birthDate: f.birthDate || undefined, ageYears: f.birthDate ? undefined : f.ageYears || undefined, ageMonths: f.birthDate ? undefined : f.ageMonths || undefined, ageAsOf: !f.birthDate && (f.ageYears || f.ageMonths) ? f.date : undefined, ownerName: f.ownerName.trim() || undefined, ownerPhone: f.ownerPhone.trim() || undefined, status: f.admissionStatus, ward: f.ward || undefined }, planned ? f.date : admit.date, { hospitalDay: f.hospitalDay, doctor: f.doctor, status: f.status, problems: f.problems, startSlot: planned ? undefined : admit.startSlot });
          onCreated(d.id);
        } finally {
          setSaving(false);
        }
      })}>{saving ? 'Создаю…' : 'Создать лист'}</button></div>
    </Sheet>
  );
}

export function SeveritySheet({ day, name, onClose }: { day: PatientDay; name: string; onClose: () => void }) {
  const [me] = useInitials();
  const cur = severityOf(day);
  const set = async (v: Severity) => { if (!me) return; await updateWithLog(db.days, 'тяжесть', day.id, day, { severity: v }, me); onClose(); };
  return (
    <Sheet title={`Тяжесть: ${name || 'пациент'}`} onClose={onClose}>
      {!me && <div style={{ marginBottom: 12 }}><div className="err" style={{ marginBottom: 8 }}>Сначала выберите, кто отмечает</div><InitialsPicker compact /></div>}
      <div className="sevpick">
        {SEVERITIES.map(x => <button key={x.id} disabled={!me} className={`sev-${x.id} ${cur === x.id ? 'on' : ''}`} onClick={() => set(x.id)}>{x.label}</button>)}
      </div>
      <div className="muted small" style={{ marginTop: 10 }}>Врач ставит вручную, критериев программа не применяет. Изменение попадёт в журнал правок с инициалами и временем.</div>
      <div className="actions"><button className="btn sec" disabled={!me || !cur} onClick={() => set('')}>Снять цвет</button></div>
    </Sheet>
  );
}

/** Поиск по кличке, коду и владельцу без учёта регистра. */
export function matchesPatient(p: Pick<Patient, 'name' | 'code' | 'ownerName'>, q: string): boolean {
  const n = q.trim().toLowerCase().replace(/ё/g, 'е');
  return !n || [p.name, p.code, p.ownerName].some(x => (x ?? '').toLowerCase().replace(/ё/g, 'е').includes(n));
}

export function SearchBox({ value, onChange, placeholder, className }: { value: string; onChange: (v: string) => void; placeholder: string; className?: string }) {
  return (
    <div className={className} style={{ position: 'relative', margin: className ? 0 : '0 0 10px' }}>
      <input className="patient-search" type="search" value={value} onChange={e => onChange(e.target.value)} placeholder={placeholder} aria-label={placeholder}
        onKeyDown={e => { if (e.key === 'Escape') onChange(''); }}
        style={{ width: '100%', boxSizing: 'border-box', fontSize: 16, minHeight: 44, padding: '0 44px 0 12px', borderRadius: 10, border: '1px solid var(--line, #d1d1d6)' }} />
      {value && <button type="button" aria-label="Очистить поиск" onClick={() => onChange('')} style={{ position: 'absolute', right: 0, top: 0, width: 44, height: 44, fontSize: 20 }}>×</button>}
    </div>
  );
}

export function ReadmitSheet({ patient, onClose, onDone }: { patient: Patient; onClose: () => void; onDone: (dayId: string) => void }) {
  const [saveBusy, saveBusyGuard] = useSaveGuard();
  const [me] = useInitials();
  const src = useLiveQuery(() => readmitSource(patient.id), [patient.id]);
  const [hospitalDay, setHospitalDay] = useState('1');
  const [ward, setWard] = useState<WardId | ''>(patient.ward || wardOf(patient) || '');
  const [off, setOff] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const toggle = (id: string) => setOff(cur => { const n = new Set(cur); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const rxs: Prescription[] = src?.rxs ?? [];
  const infs = src?.infs ?? [];
  const ids = [...rxs.map(r => r.id), ...infs.map(i => i.infusionId)];
  const chosen = ids.filter(id => !off.has(id));
  const row = (id: string, text: string) => (
    <label key={id} style={{ display: 'flex', gap: 10, alignItems: 'center', minHeight: 44 }}>
      <input type="checkbox" checked={!off.has(id)} onChange={() => toggle(id)} style={{ width: 22, height: 22 }} />
      <span>{text}</span>
    </label>
  );
  return (
    <Sheet title="Вернуть в ОРИТ" onClose={onClose}>
      <div className="row1" style={{ marginBottom: 10 }}><b>{patient.name || 'Без клички'}</b><span className="muted">{patient.species}</span>{patient.code && <span className="tag">{patient.code}</span>}{patient.ownerName && <span className="tag">{patient.ownerName}</span>}</div>
      {src && <div className="muted small" style={{ marginBottom: 10 }}>Прошлая госпитализация: {outcomeLabel(src.outcome.kind)} · {clinicLocale(new Date(src.outcome.time), { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })}. Она останется в истории без изменений.</div>}
      <div className="fields">
        <Field label="День стационара" value={hospitalDay} inputMode="numeric" onChange={setHospitalDay} />
        <WardField value={ward} onChange={setWard} />
      </div>
      {ids.length > 0 ? (
        <div style={{ marginTop: 10 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <b>Перенести назначения прошлого листа</b>
            <button type="button" className="link" style={{ minHeight: 44 }} onClick={() => setOff(chosen.length ? new Set(ids) : new Set())}>{chosen.length ? 'С чистого листа' : 'Выбрать все'}</button>
          </div>
          {rxs.map(r => row(r.id, [r.drug, r.doseMgKg && r.doseMgKg + ' мг/кг', r.route, r.frequency].filter(Boolean).join(' · ')))}
          {infs.map(i => row(i.infusionId, ['Инфузия: ' + (i.solution || '—'), i.additives, [i.rate, i.rateUnit].filter(Boolean).join(' ')].filter(Boolean).join(' · ')))}
          {chosen.length > 0 && <div className="pill amber" style={{ marginTop: 6 }}>Перенесённые назначения нужно сверить по весу и дозе</div>}
        </div>
      ) : src && <div className="muted" style={{ marginTop: 10 }}>На прошлом листе не было активных назначений — новый лист начнётся с чистого листа.</div>}
      {!me && <div style={{ marginTop: 12 }}><div className="err" style={{ marginBottom: 8 }}>Сначала выберите, кто отмечает</div><InitialsPicker compact /></div>}
      {err && <div className="err" role="alert">{err}</div>}
      <div className="actions sticky-actions"><button className="btn pri" disabled={!me || !src || busy || saveBusy} onClick={saveBusyGuard(async () => {
        setBusy(true); setErr('');
        try {
          const d = await readmitPatient(patient.id, me, { hospitalDay, ward: ward || undefined, copyRxIds: rxs.filter(r => !off.has(r.id)).map(r => r.id), copyInfIds: infs.filter(i => !off.has(i.infusionId)).map(i => i.infusionId) });
          onDone(d.id);
        } catch (e) { setErr(e instanceof Error ? e.message : String(e)); } finally { setBusy(false); }
      })}>{busy ? 'Создаю…' : chosen.length ? 'Вернуть в ОРИТ' : 'Вернуть с чистого листа'}</button></div>
    </Sheet>
  );
}
