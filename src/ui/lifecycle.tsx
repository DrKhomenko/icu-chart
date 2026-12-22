import { useEffect, useRef, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { addInfEvent, db, recordOutcome, uuid, voidInfEvent, voidOutcome, type InfEvent, type Outcome, type Patient, type PatientDay } from '../db/db';
import { OUTCOMES, CONSENT_TEXT, outcomeLabel, validateOutcome, type OutcomeKind } from '../core/outcome';
import { buildInfusions, fmtMl, INF_UNITS, infusionTotal, outsideDayText, rateText, type DayWindow, stepVisibleOnDay, validateStep, type InfKind, type InfusionView } from '../core/infusion';
import { dayStart, hhmm, nextDayKey, ruDate } from '../core/day';
import { fromLocalInput, toLocalInput } from '../core/timeinput';
import { infusionMlPerHour } from '../core/lists';
import { drugDoseHint } from '../core/reference';
import { Field, Sheet, StaffPick, useInitials, useRefList } from './common';
import { MeLine, NeedInitials } from './sheets';

const fmtDT = (iso: string | number) => { const d = new Date(iso); return `${String(d.getDate()).padStart(2, '0')}.${String(d.getMonth() + 1).padStart(2, '0')} ${hhmm(d)}`; };

/** Исход: запись (выписан / переведён / умер / эвтаназия) или, если он уже есть, — просмотр и отмена как исправление. */
export function OutcomeSheet({ day, patient, outcome, onClose }: { day: PatientDay; patient?: Patient; outcome: Outcome | null; onClose: () => void }) {
  const [me] = useInitials();
  const [kind, setKind] = useState<OutcomeKind | ''>('');
  const [time, setTime] = useState(() => toLocalInput(new Date()));
  const [doctor, setDoctor] = useState(day.doctor);
  const [consent, setConsent] = useState(false);
  const [reason, setReason] = useState('');
  const [err, setErr] = useState('');
  const [confirm, setConfirm] = useState(false);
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
      <div className="actions"><button className="btn pri" disabled={!me || !kind || (kind === 'euthanized' && !consent)} onClick={save}>Записать исход</button></div>
    </Sheet>
  );
}

/** Инфузия: новая (start) или существующая — изменить скорость/состав (новый отрезок), остановить, посмотреть отрезки, отменить последнюю запись. */
export function InfusionSheet({ day, infusionId, weightKg, locked, onClose }: { day: PatientDay; infusionId: string | null; weightKg: number | null; locked: boolean; onClose: () => void }) {
  const [me] = useInitials();
  const events = useLiveQuery(() => db.infEvents.where('patientId').equals(day.patientId).toArray(), [day.patientId]) ?? [];
  const mine = events.filter(e => e.infusionId === infusionId);
  const view: InfusionView | null = infusionId ? buildInfusions(mine)[0] ?? null : null;
  const cur = view?.current ?? null;
  const from = dayStart(day.date).getTime(), to = from + 24 * 3600000;
  const win: DayWindow = { fromMs: from, toMs: to, label: `${ruDate(day.date)} 12:00 – ${ruDate(nextDayKey(day.date))} 12:00` };
  const drugs = useRefList('drugs');
  const patient = useLiveQuery(() => db.patients.get(day.patientId), [day.patientId]);
  const rxs = useLiveQuery(() => db.prescriptions.where('patientDayId').equals(day.id).toArray(), [day.id]) ?? [];
  const [mode, setMode] = useState<'change' | 'stop'>('change');
  const [f, setF] = useState({ solution: cur?.solution ?? '', additives: cur?.additives ?? '', rate: cur?.rate ?? '', rateUnit: cur?.rateUnit ?? '' });
  // Записи подгружаются из базы уже после открытия окна: форма «изменить» заполняется текущими значениями один раз.
  const seeded = useRef(!!cur);
  useEffect(() => { if (cur && !seeded.current) { seeded.current = true; setF({ solution: cur.solution, additives: cur.additives, rate: cur.rate, rateUnit: cur.rateUnit }); } }, [cur]);
  const [time, setTime] = useState(() => toLocalInput(new Date()));
  const [err, setErr] = useState('');
  const kind: InfKind = !view ? 'start' : mode === 'stop' ? 'stop' : 'change';
  const tInput = fromLocalInput(time);
  const outside = !!tInput && !stepVisibleOnDay(kind, tInput.getTime(), win);
  const set = (k: keyof typeof f) => (v: string) => { setF({ ...f, [k]: v }); setErr(''); };
  const save = async () => {
    const t = fromLocalInput(time)?.toISOString() ?? '';
    const step = { kind, time: t, ...f, authorInitials: me };
    const e = validateStep(step, view, Date.now(), win);
    if (e) { setErr(e); return; }
    try {
      await addInfEvent({ patientId: day.patientId, patientDayId: day.id, infusionId: infusionId ?? uuid(), kind, time: t, authorInitials: me,
        solution: kind === 'stop' ? '' : f.solution.trim(), additives: kind === 'stop' ? '' : f.additives.trim(), rate: kind === 'stop' ? '' : f.rate.trim().replace(',', '.'), rateUnit: kind === 'stop' ? '' : f.rateUnit });
      onClose();
    } catch (x) { setErr((x as Error).message); }
  };
  const live = mine.filter(e => !e.voidedAt).sort((a, b) => new Date(a.time).getTime() - new Date(b.time).getTime() || a.createdAt.localeCompare(b.createdAt));
  const last: InfEvent | undefined = live[live.length - 1];
  const undoLast = async () => { if (!last) return; try { await voidInfEvent(last, me); setErr(''); } catch (x) { setErr((x as Error).message); } };
  const total = view ? infusionTotal(view, from, to, Date.now(), weightKg) : null;
  const ml = kind !== 'stop' ? infusionMlPerHour(f.rate, f.rateUnit, weightKg) : null;
  const criHints = [...new Set(rxs.filter(r => !r.cancelledAt && (r.freqKind === 'cri' || r.frequency.toLowerCase() === 'cri')).map(r => {
    const d = drugs.find(x => x.name.toLowerCase() === r.drug.trim().toLowerCase());
    return d ? drugDoseHint(d, 'cri', patient?.species, day.normGroup) : null;
  }).filter((x): x is string => !!x))];
  const title = !view ? 'Новая инфузия' : `Инфузия · ${view.segments[0].solution}`;
  return (
    <Sheet title={title} onClose={onClose}>
      {view && <>
        <div className="info"><b>{view.stoppedMs ? `Остановлена ${fmtDT(view.stoppedMs)}` : cur ? `Идёт: ${cur.solution}${cur.additives ? ` + ${cur.additives}` : ''} · ${rateText(cur)}` : ''}</b>
          {total && <div className="muted small" style={{ marginTop: 4 }}>За сутки {ruDate(day.date)}: {total.ml != null ? <b style={{ color: 'var(--txt)' }}>{fmtMl(total.ml)} мл</b> : 'объём не считается'}{total.needsWeight ? ' · для мл/кг/ч нужен вес дня' : ''}{total.notVolume ? ' · часть отрезков в единицах без объёма (не суммируются)' : ''}</div>}</div>
        <div className="muted small" style={{ margin: '12px 2px 6px' }}>Отрезки (каждое изменение скорости или состава — новый отрезок)</div>
        <div className="seglist">{view.segments.map(sg => <div key={sg.eventId} className="segrow">
          <b>{fmtDT(sg.startMs)}{sg.endMs ? ` → ${fmtDT(sg.endMs)}` : ' → идёт'}</b>
          <span>{sg.solution}{sg.additives ? ` + ${sg.additives}` : ''} · {rateText(sg)}</span>
          <small className="muted">{sg.kind === 'start' ? 'старт' : 'изменение'}: {sg.authorInitials}{sg.endKind === 'stop' ? ` · стоп: ${sg.endAuthor}` : ''}</small></div>)}</div>
      </>}
      {locked && <div className="info" style={{ marginTop: 12 }}>Карта закрыта исходом — инфузии не меняются.</div>}
      {!locked && (!view || cur) && <>
        <NeedInitials />
        {view && <div className="seg" style={{ margin: '14px 0 4px' }}><button className={mode === 'change' ? 'on' : ''} onClick={() => { setMode('change'); setErr(''); }}>Изменить скорость / состав</button><button className={mode === 'stop' ? 'on skip' : ''} onClick={() => { setMode('stop'); setErr(''); }}>Остановить</button></div>}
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
        <div className="actions"><button className={`btn ${kind === 'stop' ? 'skip' : 'pri'}`} disabled={!me} onClick={save}>{kind === 'start' ? 'Начать инфузию' : kind === 'stop' ? 'Остановить' : 'Записать изменение'}</button></div>
      </>}
      {!locked && view && !cur && <NeedInitials />}
      {!locked && view && last && <div className="actions" style={{ marginTop: 6 }}><button className="btn danger" disabled={!me} onClick={undoLast}>Отменить последнюю запись ({last.kind === 'start' ? 'старт' : last.kind === 'stop' ? 'стоп' : 'изменение'} {hhmm(last.time)})</button></div>}
      {view && !locked && !cur && err && <div className="err">{err}</div>}
    </Sheet>
  );
}
