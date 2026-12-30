import { clockNow, clockNowMs } from '../core/clock';
import { useEffect, useRef, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { addInfEvent, archiveDuplicatePatient, db, recordOutcome, uuid, voidInfEvent, voidOutcome, type InfEvent, type Outcome, type PlannedInfusion, type Patient, type PatientDay } from '../db/db';
import { countPatientRecords } from '../core/duplicates';
import { plural } from '../core/compute';
import { OUTCOMES, CONSENT_TEXT, outcomeLabel, validateOutcome, type OutcomeKind } from '../core/outcome';
import { buildInfusions, fmtMl, INF_UNITS, infusionTotal, outsideDayText, rateText, type DayWindow, stepVisibleOnDay, validateStep, type InfKind, type InfusionView } from '../core/infusion';
import { clinicClock, dayStart, hhmm, hourLabel, nextDayKey, ruDate, SLOTS, slotIndexOf } from '../core/day';
import { infRateMarkerText, isInfRateOrder, liveOrders, type OrderView } from '../core/orders';
import { applyScheduledInfusionRate, cancelInfusionRatePlans, cancelOrder, scheduleInfusionRate } from '../db/orders';
import { fromLocalInput, toLocalInput } from '../core/timeinput';
import { infusionMlPerHour } from '../core/lists';
import { drugDoseHint } from '../core/reference';
import { Field, Sheet, StaffPick, useInitials, useRefList, useSaveGuard } from './common';
import { MeLine, NeedInitials } from './sheets';

const fmtDT = (iso: string | number) => { const d = new Date(iso); return `${String(clinicClock(d).getDate()).padStart(2, '0')}.${String(clinicClock(d).getMonth() + 1).padStart(2, '0')} ${hhmm(d)}`; };

/** Исход: запись (выписан / переведён / умер / эвтаназия) или, если он уже есть, — просмотр и отмена как исправление. */
export function OutcomeSheet({ day, patient, outcome, onArchived, onClose }: { day: PatientDay; patient?: Patient; outcome: Outcome | null; onArchived?: () => void; onClose: () => void }) {
  const [saving, guard] = useSaveGuard();
  const [me] = useInitials();
  const [kind, setKind] = useState<OutcomeKind | ''>('');
  const [time, setTime] = useState(() => toLocalInput(clockNow()));
  const [doctor, setDoctor] = useState(day.doctor);
  const [consent, setConsent] = useState(false);
  const [reason, setReason] = useState('');
  const [err, setErr] = useState('');
  const [confirm, setConfirm] = useState(false);
  const [dupStep, setDupStep] = useState<0 | 1 | 2>(0);
  const [dupBusy, setDupBusy] = useState(false);
  const [dupErr, setDupErr] = useState('');
  const recordCount = useLiveQuery(async () => {
    const [pDays, evs, rxs, infs, phs] = await Promise.all([
      db.days.where('patientId').equals(day.patientId).toArray(),
      db.events.toArray(),
      db.prescriptions.toArray(),
      db.infEvents.where('patientId').equals(day.patientId).toArray(),
      db.photos.where('patientId').equals(day.patientId).toArray(),
    ]);
    return countPatientRecords(day.patientId, pDays.map(d => d.id), { events: evs, prescriptions: rxs, infEvents: infs, photos: phs });
  }, [day.patientId]) ?? 0;
  const archiveDup = async (why: string) => {
    if (dupBusy) return;
    setDupBusy(true);
    setDupErr('');
    try {
      await archiveDuplicatePatient(day.patientId, me, why);
      onClose();
      onArchived?.();
    } catch (x) {
      setDupErr((x as Error).message);
    } finally {
      setDupBusy(false);
    }
  };
  const input = () => ({ kind, time: fromLocalInput(time)?.toISOString() ?? '', doctor, authorInitials: me, ownerConsent: consent });
  const save = async () => {
    const e = validateOutcome(input()); if (e) { setErr(e); return; }
    try { await recordOutcome(day.patientId, day.id, { ...input(), kind: kind as OutcomeKind }); onClose(); } catch (x) { setErr((x as Error).message); }
  };
  const undo = async () => {
    try { await voidOutcome(outcome!.id, me, reason); onClose(); } catch (x) { setErr((x as Error).message); }
  };
  if (outcome) return (
    <Sheet title="Исход" onClose={onClose}>
      <div className="info"><b style={{ fontSize: 18 }}>{outcomeLabel(outcome.kind)}</b> · {fmtDT(outcome.time)}<br />Врач: <b>{outcome.doctor}</b> · записал: {outcome.authorInitials}
        {outcome.kind === 'euthanized' && outcome.ownerConsent ? <><br />✓ {CONSENT_TEXT}</> : null}</div>
      <div className="muted small" style={{ marginTop: 10 }}>Карта закрыта: новые отметки не добавляются. Неисполненные назначения после {hhmm(outcome.time)} отменены, а не просрочены{outcome.stopEventIds.length ? '; открытые инфузии остановлены' : ''}.</div>
      <div className="actions">{!confirm ? <button className="btn danger" onClick={() => setConfirm(true)}>Исход записан по ошибке — отменить</button> : null}</div>
      {confirm && <>
        <NeedInitials />
        <Field label="Причина отмены (обязательно)" value={reason} onChange={x => { setReason(x); setErr(''); }} wide autoFocus />
        {err && <div className="err">{err}</div>}
        <div className="muted small" style={{ marginTop: 8 }}>Карта откроется, отменённые назначения вернутся, остановка инфузий снимется. Запись останется в журнале правок.</div>
        <MeLine />
        <div className="actions"><button className="btn danger" disabled={!me || !reason.trim()} onClick={undo}>Да, отменить исход</button></div>
      </>}
    </Sheet>
  );
  return (
    <Sheet title={`Исход${patient?.name ? ` · ${patient.name}` : ''}`} onClose={onClose}>
      <NeedInitials />
      <div className="seg">{OUTCOMES.map(o => <button key={o.id} className={kind === o.id ? 'on' : ''} onClick={() => { setKind(o.id); setErr(''); }}>{o.label}</button>)}</div>
      <div className="fields" style={{ marginTop: 12 }}>
        <Field label="Время исхода" type="datetime-local" value={time} onChange={x => { setTime(x); setErr(''); }} wide />
        <Field label="Врач" value={doctor} onChange={x => { setDoctor(x); setErr(''); }} wide />
        <StaffPick value={doctor} onPick={setDoctor} />
      </div>
      {kind === 'euthanized' && <label className="check" style={{ marginTop: 12 }}><input type="checkbox" checked={consent} onChange={e => { setConsent(e.target.checked); setErr(''); }} /><span>{CONSENT_TEXT}</span></label>}
      <div className="info" style={{ marginTop: 12 }}>После сохранения карта закроется для новых отметок. Назначения, не выполненные к времени исхода, отменятся (не будут просрочены). Пациент уйдёт из активного списка, фото пациента будут удалены, карта останется доступной для просмотра.</div>
      {err && <div className="err">{err}</div>}
      <MeLine />
      <div className="actions"><button className="btn pri" disabled={!me || !kind || (kind === 'euthanized' && !consent) || saving} onClick={guard(save)}>Записать исход</button></div>
      <div className="dup-box">
        <div className="muted small" style={{ marginBottom: 8 }}>Ошибочный дубль карты</div>
        {recordCount === 0 ? (
          dupStep === 0 ? (
            <button type="button" className="btn sec" onClick={() => { setDupStep(1); setDupErr(''); }}>Удалить пустой дубль</button>
          ) : (
            <div className="dup-note">
              <div>Карта пустая (0 записей). Скрыть её как дубль на всех устройствах? В «Исходы» она не попадёт, след останется в журнале правок.</div>
              {dupErr && <div className="muted small" style={{ marginTop: 6 }}>{dupErr}</div>}
              <div className="actions" style={{ marginTop: 10 }}>
                <button type="button" className="btn pri" disabled={!me || dupBusy} onClick={() => void archiveDup('пустой дубль')}>{dupBusy ? 'Скрываю…' : 'Да, удалить пустой дубль'}</button>
                <button type="button" className="btn sec" disabled={dupBusy} onClick={() => setDupStep(0)}>Отмена</button>
              </div>
            </div>
          )
        ) : (
          <>
            <button type="button" className="btn sec" disabled>Удалить пустой дубль</button>
            <div className="dup-note">
              <div>В карте уже есть <b>{recordCount} {plural(recordCount, 'запись', 'записи', 'записей')}</b> — как пустой дубль удалить нельзя, чтобы не потерять отметки. Если это точно дубль, скройте карту с пометкой «дубль» (записи останутся в архиве).</div>
              {dupStep === 0 && (
                <div style={{ marginTop: 8 }}>
                  <button type="button" className="link" onClick={() => { setDupStep(1); setDupErr(''); }}>Скрыть как дубль ({recordCount} {plural(recordCount, 'запись останется', 'записи останутся', 'записей останутся')} в архиве)</button>
                </div>
              )}
              {dupStep === 1 && (
                <div className="actions" style={{ marginTop: 10 }}>
                  <button type="button" className="btn sec" onClick={() => setDupStep(2)}>Да, это точно дубль — продолжить</button>
                  <button type="button" className="btn sec" onClick={() => setDupStep(0)}>Отмена</button>
                </div>
              )}
              {dupStep === 2 && (
                <>
                  <div className="muted small" style={{ marginTop: 8 }}>Подтвердите скрытие карты «{patient?.name || 'без клички'}» ({me || 'выберите инициалы выше'}). Карта исчезнет из активного списка, доски и плана на всех устройствах.</div>
                  {dupErr && <div className="muted small" style={{ marginTop: 6 }}>{dupErr}</div>}
                  <div className="actions" style={{ marginTop: 10 }}>
                    <button type="button" className="btn pri" disabled={!me || dupBusy} onClick={() => void archiveDup('дубль (с записями в архиве)')}>{dupBusy ? 'Скрываю…' : 'Подтвердить скрытие дубля'}</button>
                    <button type="button" className="btn sec" disabled={dupBusy} onClick={() => setDupStep(0)}>Отмена</button>
                  </div>
                </>
              )}
            </div>
          </>
        )}
      </div>
    </Sheet>
  );
}

/** Инфузия: новая (start) или существующая — пауза/возобновление, изменить скорость/состав, запланировать скорость, остановить, отменить последнюю запись. */
export function InfusionSheet({ day, infusionId, weightKg, locked, focusOrderId, prefill, onClose }: { day: PatientDay; infusionId: string | null; weightKg: number | null; locked: boolean; focusOrderId?: string; prefill?: PlannedInfusion; onClose: () => void }) {
  const [saving, guard] = useSaveGuard();
  const [me] = useInitials();
  const events = useLiveQuery(() => db.infEvents.where('patientId').equals(day.patientId).toArray(), [day.patientId]) ?? [];
  const orderEvs = useLiveQuery(() => db.events.where('[patientDayId+kind]').equals([day.id, 'order']).toArray(), [day.id]) ?? [];
  const mine = events.filter(e => e.infusionId === infusionId);
  const view: InfusionView | null = infusionId ? buildInfusions(mine)[0] ?? null : null;
  const cur = view?.current ?? null;
  const lastRun = view?.lastRunning ?? cur ?? null;
  const active = !!view && view.stoppedMs == null;
  const paused = !!view && view.pausedMs != null;
  const ratePlans: OrderView[] = infusionId
    ? liveOrders(orderEvs).filter(o => isInfRateOrder(o) && o.status === 'open' && o.infusionId === infusionId)
    : [];
  const from = dayStart(day.date).getTime(), to = from + 24 * 3600000;
  const win: DayWindow = { fromMs: from, toMs: to, label: `${ruDate(day.date)} 12:00 – ${ruDate(nextDayKey(day.date))} 12:00` };
  const drugs = useRefList('drugs');
  const patient = useLiveQuery(() => db.patients.get(day.patientId), [day.patientId]);
  const rxs = useLiveQuery(() => db.prescriptions.where('patientDayId').equals(day.id).toArray(), [day.id]) ?? [];
  const [mode, setMode] = useState<'change' | 'plan' | 'stop'>('change');
  const [f, setF] = useState({ solution: lastRun?.solution ?? prefill?.solution ?? '', additives: lastRun?.additives ?? prefill?.additives ?? '', rate: lastRun?.rate ?? prefill?.rate ?? '', rateUnit: lastRun?.rateUnit ?? prefill?.rateUnit ?? '' });
  const seeded = useRef(!!lastRun);
  useEffect(() => { if (lastRun && !seeded.current) { seeded.current = true; setF({ solution: lastRun.solution, additives: lastRun.additives, rate: lastRun.rate, rateUnit: lastRun.rateUnit }); } }, [lastRun]);
  const [time, setTime] = useState(() => toLocalInput(clockNow()));
  const [planSlot, setPlanSlot] = useState<number>(() => {
    const s = slotIndexOf(day.date, clockNow());
    return s != null ? Math.min(SLOTS - 1, s + 1) : 0;
  });
  const [planRate, setPlanRate] = useState('');
  const [err, setErr] = useState('');
  const kind: InfKind = !view ? 'start' : mode === 'stop' ? 'stop' : 'change';
  const tInput = fromLocalInput(time);
  const outside = mode !== 'plan' && !!tInput && !stepVisibleOnDay(kind, tInput.getTime(), win);
  const set = (k: keyof typeof f) => (v: string) => { setF({ ...f, [k]: v }); setErr(''); };

  const quickPause = async () => {
    if (!view || !cur) return;
    const t = new Date(Math.max(clockNowMs(), view.lastEventMs)).toISOString();
    const e = validateStep({ kind: 'pause', time: t, solution: '', rate: '', rateUnit: '', authorInitials: me }, view, clockNowMs(), win);
    if (e) { setErr(e); return; }
    try {
      await addInfEvent({ patientId: day.patientId, patientDayId: day.id, infusionId: view.infusionId, kind: 'pause', time: t, authorInitials: me, solution: '', additives: '', rate: '', rateUnit: '' });
      onClose();
    } catch (x) { setErr((x as Error).message); }
  };

  const quickResume = async () => {
    if (!view || !paused || !lastRun) return;
    const t = new Date(Math.max(clockNowMs(), view.lastEventMs)).toISOString();
    const e = validateStep({ kind: 'resume', time: t, solution: lastRun.solution, additives: lastRun.additives, rate: lastRun.rate, rateUnit: lastRun.rateUnit, authorInitials: me }, view, clockNowMs(), win);
    if (e) { setErr(e); return; }
    try {
      await addInfEvent({
        patientId: day.patientId, patientDayId: day.id, infusionId: view.infusionId, kind: 'resume', time: t, authorInitials: me,
        solution: lastRun.solution, additives: lastRun.additives, rate: lastRun.rate, rateUnit: lastRun.rateUnit,
      });
      onClose();
    } catch (x) { setErr((x as Error).message); }
  };

  const savePlan = async () => {
    if (!view || !lastRun) return;
    try {
      await scheduleInfusionRate(day, {
        infusionId: view.infusionId, solution: lastRun.solution, slot: planSlot,
        rate: planRate, rateUnit: lastRun.rateUnit || 'мл/ч', by: me,
      });
      onClose();
    } catch (x) { setErr((x as Error).message); }
  };

  const applyPlan = async (o: OrderView) => {
    if (!view) return;
    try {
      await applyScheduledInfusionRate(day, o, view, { time: clockNow(), by: me });
      onClose();
    } catch (x) { setErr((x as Error).message); }
  };

  const cancelPlan = async (o: OrderView) => {
    try {
      await cancelOrder(day, o, { by: me, reason: 'отмена плановой скорости' });
      setErr('');
    } catch (x) { setErr((x as Error).message); }
  };

  const save = async () => {
    const t = fromLocalInput(time)?.toISOString() ?? '';
    const step = { kind, time: t, ...f, authorInitials: me };
    const e = validateStep(step, view, clockNowMs(), win);
    if (e) { setErr(e); return; }
    try {
      await addInfEvent({ patientId: day.patientId, patientDayId: day.id, infusionId: infusionId ?? uuid(), kind, time: t, authorInitials: me,
        solution: kind === 'stop' ? '' : f.solution.trim(), additives: kind === 'stop' ? '' : f.additives.trim(), rate: kind === 'stop' ? '' : f.rate.trim().replace(',', '.'), rateUnit: kind === 'stop' ? '' : f.rateUnit });
      if (kind === 'stop' && infusionId) await cancelInfusionRatePlans(day, infusionId, me);
      if (prefill && kind === 'start') { const fresh = await db.days.get(day.id); if (fresh?.plannedInfusions) await db.days.update(day.id, { plannedInfusions: fresh.plannedInfusions.filter(x => x.id !== prefill.id) }); }
      onClose();
    } catch (x) { setErr((x as Error).message); }
  };

  const live = mine.filter(e => !e.voidedAt).sort((a, b) => new Date(a.time).getTime() - new Date(b.time).getTime() || a.createdAt.localeCompare(b.createdAt));
  const last: InfEvent | undefined = live[live.length - 1];
  const undoLast = async () => { if (!last) return; try { await voidInfEvent(last, me); setErr(''); } catch (x) { setErr((x as Error).message); } };
  const total = view ? infusionTotal(view, from, to, clockNowMs(), weightKg) : null;
  const ml = mode !== 'stop' && mode !== 'plan' ? infusionMlPerHour(f.rate, f.rateUnit, weightKg) : null;
  const criHints = [...new Set(rxs.filter(r => !r.cancelledAt && (r.freqKind === 'cri' || r.frequency.toLowerCase() === 'cri')).map(r => {
    const d = drugs.find(x => x.name.toLowerCase() === r.drug.trim().toLowerCase());
    return d ? drugDoseHint(d, 'cri', patient?.species, day.normGroup) : null;
  }).filter((x): x is string => !!x))];
  const timeline = view
    ? [
        ...view.segments.map(sg => ({ kind: 'seg' as const, startMs: sg.startMs, sg })),
        ...view.pauses.map(ps => ({ kind: 'pause' as const, startMs: ps.startMs, ps })),
      ].sort((a, b) => a.startMs - b.startMs)
    : [];
  const lastKindLabel = (k: InfKind) =>
    k === 'start' ? 'старт' : k === 'stop' ? 'стоп' : k === 'pause' ? 'пауза' : k === 'resume' ? 'возобновление' : 'изменение';
  const title = !view ? 'Новая инфузия' : `Инфузия · ${view.segments[0].solution}`;
  return (
    <Sheet title={title} onClose={onClose}>
      {view && <>
        <div className="info">
          <b>
            {view.stoppedMs
              ? `Остановлена ${fmtDT(view.stoppedMs)}`
              : paused
                ? `На паузе с ${fmtDT(view.pausedMs!)} · было ${lastRun ? rateText(lastRun) : ''}`
                : cur
                  ? `Идёт: ${cur.solution}${cur.additives ? ` + ${cur.additives}` : ''} · ${rateText(cur)}`
                  : ''}
          </b>
          {total && <div className="muted small" style={{ marginTop: 4 }}>За сутки {ruDate(day.date)}: {total.ml != null ? <b style={{ color: 'var(--txt)' }}>{fmtMl(total.ml)} мл</b> : 'объём не считается'}{total.needsWeight ? ' · для мл/кг/ч нужен вес дня' : ''}{total.notVolume ? ' · часть отрезков в единицах без объёма (не суммируются)' : ''}</div>}
        </div>

        {!locked && active && (
          <div className="actions" style={{ marginTop: 10 }}>
            {paused
              ? <button className="btn pri full" disabled={!me || saving} onClick={guard(quickResume)}>Возобновить · {lastRun ? rateText(lastRun) : ''}</button>
              : <button className="btn sec full" disabled={!me || saving} onClick={guard(quickPause)}>Пауза</button>}
          </div>
        )}

        {ratePlans.length > 0 && (
          <div className="inf-plan-card">
            <div className="muted small" style={{ marginBottom: 6 }}>Запланированная смена скорости</div>
            {ratePlans.map(o => (
              <div key={o.id} className={`inf-plan-row ${focusOrderId === o.id ? 'focus' : ''}`}>
                <div>
                  <b>{hhmm(o.plannedAt)} · {infRateMarkerText(o)}</b>
                  <div className="muted small">назначил {o.orderedBy}</div>
                </div>
                {!locked && active && (
                  <div className="inf-plan-btns">
                    <button className="btn pri sm" disabled={!me || saving} onClick={guard(async () => { await applyPlan(o); })}>Применить</button>
                    <button className="btn sec sm" disabled={!me} onClick={() => cancelPlan(o)}>Отменить</button>
                  </div>
                )}
              </div>
            ))}
          </div>
        )}

        <div className="muted small" style={{ margin: '12px 2px 6px' }}>Отрезки и паузы (пауза не входит в объём)</div>
        <div className="seglist">
          {timeline.map(item => item.kind === 'seg'
            ? <div key={item.sg.eventId} className="segrow">
                <b>{fmtDT(item.sg.startMs)}{item.sg.endMs ? ` → ${fmtDT(item.sg.endMs)}` : ' → идёт'}</b>
                <span>{item.sg.solution}{item.sg.additives ? ` + ${item.sg.additives}` : ''} · {rateText(item.sg)}</span>
                <small className="muted">{item.sg.kind === 'start' ? 'старт' : item.sg.kind === 'resume' ? 'возобновление' : 'изменение'}: {item.sg.authorInitials}{item.sg.endKind === 'stop' ? ` · стоп: ${item.sg.endAuthor}` : ''}</small>
              </div>
            : <div key={item.ps.eventId} className="segrow paused">
                <b>{fmtDT(item.ps.startMs)}{item.ps.endMs ? ` → ${fmtDT(item.ps.endMs)}` : ' → на паузе'}</b>
                <span>Пауза (0 мл)</span>
                <small className="muted">пауза: {item.ps.authorInitials}{item.ps.endKind === 'stop' ? ` · стоп: ${item.ps.endAuthor}` : ''}</small>
              </div>)}
        </div>
      </>}
      {locked && <div className="info" style={{ marginTop: 12 }}>Карта закрыта исходом — инфузии не меняются.</div>}
      {!locked && (!view || active) && <>
        <NeedInitials />
        {view && (
          <div className="seg" style={{ margin: '14px 0 4px' }}>
            <button className={mode === 'change' ? 'on' : ''} onClick={() => { setMode('change'); setErr(''); }}>Изменить</button>
            <button className={mode === 'plan' ? 'on' : ''} onClick={() => { setMode('plan'); setErr(''); }}>Запланировать</button>
            <button className={mode === 'stop' ? 'on skip' : ''} onClick={() => { setMode('stop'); setErr(''); }}>Остановить</button>
          </div>
        )}
        {mode === 'plan' && view ? (
          <>
            <div className="fields" style={{ marginTop: 10 }}>
              <div className="field w">
                <label>Час смены скорости</label>
                <select value={planSlot} onChange={e => { setPlanSlot(Number(e.target.value)); setErr(''); }}>
                  {Array.from({ length: SLOTS }, (_, i) => <option key={i} value={i}>{hourLabel(i)}</option>)}
                </select>
              </div>
              <Field label={`Новая скорость (${lastRun?.rateUnit || 'мл/ч'})`} value={planRate} inputMode="decimal" className="big" wide onChange={v => { setPlanRate(v.replace(/[^\d.,]/g, '')); setErr(''); }} />
            </div>
            <div className="muted small" style={{ marginTop: 6 }}>В клетке этого часа появится метка «→ скорость», в нужный час придёт напоминание.</div>
            {err && <div className="err">{err}</div>}
            <MeLine />
            <div className="actions"><button className="btn pri" disabled={!me || saving} onClick={guard(savePlan)}>Запланировать скорость</button></div>
          </>
        ) : (
          <>
            <div className="fields" style={{ marginTop: 10 }}>
              {kind !== 'stop' && <>
                <Field label="Раствор" value={f.solution} onChange={set('solution')} wide autoFocus={!view} />
                <Field label="Скорость (число)" value={f.rate} inputMode="decimal" className="big" wide onChange={v => set('rate')(v.replace(/[^\d.,]/g, ''))} />
                <div className="w"><div className="muted small" style={{ margin: '4px 2px 6px' }}>Единица скорости</div><div className="seg">{INF_UNITS.map(u => <button key={u} className={f.rateUnit === u ? 'on' : ''} onClick={() => set('rateUnit')(f.rateUnit === u ? '' : u)}>{u}</button>)}</div></div>
                {ml != null && <div className="info w">≈ {fmtMl(ml)} мл/ч при весе дня {String(weightKg).replace('.', ',')} кг</div>}
                {criHints.map(h => <div key={h} className="info w">{h}</div>)}
                <Field label="Добавки" value={f.additives} onChange={set('additives')} wide />
              </>}
              <Field label={kind === 'start' ? 'Время старта' : kind === 'stop' ? 'Время остановки' : 'Время изменения'} type="datetime-local" value={time} onChange={x => { setTime(x); setErr(''); }} wide />
              {outside && <div className="err w" role="alert">{outsideDayText(win)}</div>}
            </div>
            {err && err !== outsideDayText(win) && <div className="err">{err}</div>}
            <MeLine />
            <div className="actions"><button className={`btn ${kind === 'stop' ? 'skip' : 'pri'}`} disabled={!me || saving} onClick={guard(save)}>{kind === 'start' ? 'Начать инфузию' : kind === 'stop' ? 'Остановить' : 'Записать изменение'}</button></div>
          </>
        )}
      </>}
      {!locked && view && !active && <NeedInitials />}
      {!locked && view && last && <div className="actions" style={{ marginTop: 6 }}><button className="btn sec" disabled={!me} onClick={undoLast}>Отменить последнюю запись ({lastKindLabel(last.kind)} {hhmm(last.time)})</button></div>}
      {view && !locked && !active && err && <div className="err">{err}</div>}
    </Sheet>
  );
}
