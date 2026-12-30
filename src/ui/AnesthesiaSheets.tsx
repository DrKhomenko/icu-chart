import { clockNow } from '../core/clock';
// Анестезия в листе ОРИТ: кнопка «Анестезия», окно анестезии (время, процедура, ссылки на наркозную карту, правка и убрать), подтверждение возврата по ссылке.
import { useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { db, type MarkEvent, type Patient, type PatientDay } from '../db/db';
import { cancelAnesthesia, applyReturn, fixAnesthesia, patientSnapshot, planAnesthesia, restoreAnesthesia } from '../db/anesthesia';
import { buildAnesthesias, STATE_LABEL, type AnesView } from '../core/anesthesia';
import { anesthesiaBase, caseUrlPdf, openCaseUrl, startUrl, type ReturnImport } from '../core/anesLink';
import { ymd, clinicClock, hhmm, ruDate } from '../core/day';
import { Field, Sheet, useInitials, useSaveGuard } from './common';
import { MeLine, NeedInitials } from './sheets';

function normTime(x: string): string { const d = x.replace(/\D/g, '').slice(0, 4); return d.length > 2 ? `${d.slice(0, d.length - 2)}:${d.slice(-2)}` : d; }
const dm = (d: Date) => `${String(clinicClock(d).getDate()).padStart(2, '0')}.${String(clinicClock(d).getMonth() + 1).padStart(2, '0')}`;
const stamp = (d: Date, ref: Date) => (ymd(d) === ymd(ref) ? hhmm(d) : `${hhmm(d)} · ${dm(d)}`);
const base = () => anesthesiaBase(document.baseURI);
const go = (url: string) => { window.location.assign(url); };
const OP_LABEL = { plan: 'запрос наркозной карты', sync: 'время из наркозной карты', fix: 'время исправлено', cancel: 'полоса убрана', restore: 'полоса возвращена' } as const;

/** Подпись кнопки в листе: нет анестезии — «Анестезия», есть незавершённая — её состояние. */
export function anesButtonLabel(active: AnesView | undefined): string {
  return !active ? 'Анестезия' : active.state === 'running' ? 'Анестезия · идёт' : 'Анестезия · карта открыта';
}

const Row = ({ k, v, warn }: { k: string; v: string; warn?: boolean }) => <div className="kv"><span>{k}</span><b className={warn ? 'muted' : ''}>{v}</b></div>;

/** Начать: показывает, что именно уйдёт в наркозную карту. Ничего не записывается, пока врач не нажмёт «Открыть наркозную карту». */
export function AnesStartSheet({ day, patient, events, onClose }: { day: PatientDay; patient: Patient | undefined; events: MarkEvent[]; onClose: () => void }) {
  const [saveBusy, saveBusyGuard] = useSaveGuard();
  const [me] = useInitials();
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const snap = patientSnapshot(patient, day, events);
  const run = async () => {
    setBusy(true);
    try {
      const { linkId } = await planAnesthesia(day, patient, events, me);
      go(startUrl(base(), { linkId, patientId: day.patientId, dayId: day.id, dayDate: day.date, patient: snap }));
    } catch (e) { setErr(e instanceof Error ? e.message : String(e)); setBusy(false); }
  };
  return (
    <Sheet title="Начать анестезию" onClose={onClose}>
      <div className="muted small" style={{ marginBottom: 8 }}>В наркозную карту передаётся то, что уже есть в листе. Чего нет — в карте останется пустым.</div>
      <div className="head">
        <Row k="Кличка" v={snap.name || '—'} warn={!snap.name} />
        <Row k="Вид" v={snap.species || '—'} warn={!snap.species} />
        <Row k="Вес, кг" v={snap.weightKg ? snap.weightKg.replace('.', ',') : '—'} warn={!snap.weightKg} />
        <Row k="Возраст" v={snap.age || '—'} warn={!snap.age} />
        <Row k="Код листа" v={snap.code || '—'} warn={!snap.code} />
        {snap.allergies && <div className="kv wide att"><span>Аллергии</span><b>{snap.allergies}</b></div>}
        {snap.owner && <Row k="Владелец" v={snap.owner} />}
      </div>
      {!snap.weightKg && <div className="banner">Вес в листе не записан — в наркозной карте его нужно внести.</div>}
      <div className="muted small" style={{ marginTop: 8 }}>Вес в наркозной карте всё равно подтверждается врачом.</div>
      <NeedInitials />
      {err && <div className="err">{err}</div>}
      <MeLine />
      <div className="actions"><button className="btn pri" disabled={!me || busy || saveBusy} onClick={saveBusyGuard(run)}>Открыть наркозную карту</button></div>
      <div className="muted small" style={{ marginTop: 10 }}>Если карта не открылась как приложение: откройте иконку «Наркоз» — запрос появится в списке «Из ОРИТ» (нужна синхронизация на обоих приложениях).</div>
    </Sheet>
  );
}

/** Окно анестезии: время, процедура, переход в наркозную карту, исправление и «убрать из листа» (с причиной, в журнале правок). */
/** events — события анестезии всех суток этого пациента. */
export function AnesSheet({ day, events, anesId, onClose }: { day: PatientDay; events: MarkEvent[]; anesId: string; onClose: () => void }) {
  const [me] = useInitials();
  const all = buildAnesthesias(events);
  const v = all.find(x => x.id === anesId);
  const [mode, setMode] = useState<'' | 'fix' | 'cancel'>('');
  const [start, setStart] = useState(''); const [end, setEnd] = useState(''); const [reason, setReason] = useState('');
  const [err, setErr] = useState('');
  if (!v) return <Sheet title="Анестезия" onClose={onClose}><div className="empty">Не найдено</div></Sheet>;
  const b = base();
  const reopenUrl = startUrl(b, { linkId: v.id, patientId: v.patientId ?? day.patientId, dayId: v.dayId, dayDate: v.dayDate ?? day.date, patient: v.patient });
  const run = async (f: () => Promise<unknown>, done = true) => { try { await f(); setErr(''); setMode(''); setReason(''); if (done) onClose(); } catch (e) { setErr(e instanceof Error ? e.message : String(e)); } };
  const ref = v.startAt ?? v.planAt ?? clockNow();
  return (
    <Sheet title="Анестезия" onClose={onClose}>
      <div style={{ marginBottom: 12 }}><b style={{ fontSize: 20 }}>{STATE_LABEL[v.state][0].toUpperCase() + STATE_LABEL[v.state].slice(1)}</b></div>
      <div className="info">
        {v.state === 'planned' && <div>Запрос в {v.planAt ? hhmm(v.planAt) : '—'}{v.planBy ? ` · ${v.planBy}` : ''}. Время начала появится, когда в наркозной карте будет отмечена индукция.</div>}
        {v.startAt && <div>Начало: <b>{stamp(v.startAt, ref)}</b></div>}
        {v.startAt && <div>Конец: <b>{v.endAt ? stamp(v.endAt, ref) : 'идёт'}</b></div>}
        {v.procedure && <div style={{ marginTop: 6 }}>Процедура: <b>{v.procedure}</b></div>}
        {v.caseNumber && <div className="muted small" style={{ marginTop: 6 }}>Наркозная карта № {v.caseNumber}</div>}
        {v.endAt && v.startAt && v.endAt.getTime() < v.startAt.getTime() && <div className="banner">Конец раньше начала — проверьте время.</div>}
      </div>
      <div className="actions" style={{ flexWrap: 'wrap' }}>
        {v.caseId
          ? <><button className="btn pri" onClick={() => go(openCaseUrl(b, v.caseId))}>Открыть наркозную карту</button>
            <button className="btn sec" onClick={() => go(caseUrlPdf(b, v.caseId))}>PDF наркозной карты</button></>
          : v.state !== 'cancelled' && <button className="btn pri" onClick={() => go(reopenUrl)}>Открыть наркозную карту</button>}
      </div>
      {v.caseId && <div className="muted small" style={{ marginTop: 6 }}>Открывается на устройстве, где эта карта есть (или после синхронизации наркозной карты).</div>}

      {v.state !== 'cancelled' && mode === '' && <div className="actions" style={{ marginTop: 14 }}>
        {v.startAt && <button className="btn sec" onClick={() => { setStart(hhmm(v.startAt!)); setEnd(v.endAt ? hhmm(v.endAt) : ''); setMode('fix'); }}>Исправить время</button>}
        <button className="btn danger" onClick={() => setMode('cancel')}>Убрать из листа</button>
      </div>}
      {mode === 'fix' && <div style={{ marginTop: 14 }}>
        <div className="fields">
          <Field label="Начало, ЧЧ:ММ" value={start} inputMode="numeric" onChange={x => { setStart(normTime(x)); setErr(''); }} />
          <Field label="Конец, ЧЧ:ММ (пусто — идёт)" value={end} inputMode="numeric" onChange={x => { setEnd(normTime(x)); setErr(''); }} />
          <Field label="Причина правки (обязательно)" value={reason} onChange={x => { setReason(x); setErr(''); }} wide />
        </div>
        <NeedInitials />{err && <div className="err">{err}</div>}<MeLine />
        <div className="actions"><button className="btn pri" disabled={!me} onClick={() => run(() => fixAnesthesia(v, { start, end, reason, by: me }))}>Сохранить правку</button><button className="btn sec" onClick={() => setMode('')}>Не менять</button></div>
        <div className="muted small" style={{ marginTop: 6 }}>Правка записывается в журнал. Если потом время изменят в наркозной карте, в листе будет оно.</div>
      </div>}
      {mode === 'cancel' && <div style={{ marginTop: 14 }}>
        <Field label="Причина (обязательно)" value={reason} onChange={x => { setReason(x); setErr(''); }} wide />
        <NeedInitials />{err && <div className="err">{err}</div>}<MeLine />
        <div className="actions"><button className="btn danger" disabled={!me} onClick={() => run(() => cancelAnesthesia(v, { reason, by: me }))}>Убрать полосу</button><button className="btn sec" onClick={() => setMode('')}>Не убирать</button></div>
        <div className="muted small" style={{ marginTop: 6 }}>Наркозная карта не меняется. Запись остаётся в истории, полосу можно вернуть.</div>
      </div>}
      {v.state === 'cancelled' && <div style={{ marginTop: 14 }}>
        <div className="banner neutral">Убрана из листа{v.cancelBy ? ` · ${v.cancelBy}` : ''}{v.cancelReason ? ` · ${v.cancelReason}` : ''}</div>
        <NeedInitials />{err && <div className="err">{err}</div>}
        <div className="actions"><button className="btn sec" disabled={!me} onClick={() => run(() => restoreAnesthesia(v, { by: me }))}>Вернуть полосу</button></div>
      </div>}
      <div className="ohist"><div className="muted small" style={{ margin: '14px 0 4px' }}>История</div>
        {v.steps.map((s, i) => <div key={i} className="small"><b>{stamp(s.at, ref)} {s.by}</b> · {OP_LABEL[s.op]}
          {s.startAt !== undefined || s.endAt !== undefined ? ` · ${s.startAt ? hhmm(s.startAt) : '—'}–${s.endAt ? hhmm(s.endAt) : 'идёт'}` : ''}{s.reason ? ` · ${s.reason}` : ''}{s.src === 'anesthesia-link' ? ' · по ссылке, подтверждено' : ''}</div>)}
      </div>
    </Sheet>
  );
}

/** Возврат по ссылке из наркозной карты: сначала показываем, что будет записано; запись — только по кнопке. */
export function AnesReturnSheet({ r, onClose }: { r: ReturnImport; onClose: () => void }) {
  const [saving, guard] = useSaveGuard();
  const [me] = useInitials();
  const [err, setErr] = useState('');
  const day = useLiveQuery(() => db.days.get(r.day), [r.day]);
  const patient = useLiveQuery(async () => { const d = await db.days.get(r.day); return d ? db.patients.get(d.patientId) : undefined; }, [r.day]);
  return (
    <Sheet title="Анестезия из наркозной карты" onClose={onClose}>
      <div className="info">
        {patient && <div style={{ marginBottom: 6 }}><b>{patient.name || 'Без клички'}</b> <span className="muted">{patient.species}{day ? ` · лист ${ruDate(day.date)}` : ''}</span></div>}
        <div>Начало: <b>{r.startAt ? hhmm(r.startAt) : '—'}</b></div>
        <div>Конец: <b>{r.endAt ? hhmm(r.endAt) : 'идёт'}</b></div>
        {r.procedure && <div style={{ marginTop: 6 }}>Процедура: <b>{r.procedure}</b></div>}
        {r.caseNumber && <div className="muted small" style={{ marginTop: 6 }}>Наркозная карта № {r.caseNumber}</div>}
      </div>
      {day === undefined ? null : !day && <div className="banner neutral">Лист этого пациента не найден на этом устройстве. Дождитесь синхронизации и откройте ссылку ещё раз.</div>}
      <NeedInitials />{err && <div className="err">{err}</div>}<MeLine />
      <div className="actions">
        <button className="btn pri" disabled={!me || !day || saving} onClick={guard(async () => { try { await applyReturn(r, me); onClose(); } catch (e) { setErr(e instanceof Error ? e.message : String(e)); } })}>Записать в лист</button>
        <button className="btn sec" onClick={onClose}>Не записывать</button>
      </div>
    </Sheet>
  );
}
