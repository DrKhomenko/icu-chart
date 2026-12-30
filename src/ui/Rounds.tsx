import { useEffect, useRef, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { db, type MarkEvent, type Outcome, type Patient, type PatientDay } from '../db/db';
import { clockNow } from '../core/clock';
import { activeCatheters, buildCatheters, catheterLine } from '../core/catheter';
import { lastPatientValues, monText, NeedsConfirm, QUICK_MARKS, quickMark, roundPatients, saveRound, undoQuickMark, type QuickMarkId, type QuickMarkResult } from '../db/rounds';
import { dayKeyFor, hhmm, hourLabel, slotIndexOf } from '../core/day';
import { CRT_OPTIONS, formatMucosa, parseMucosa, PM_NO, PM_YES } from '../core/lists';
import { isEmptyValue, type MonValue } from '../core/carry';
import { makeBp, type BpValue } from '../core/vitals';
import { stoolOptions, stoolValue } from '../core/stoolScore';
import { painScalesFor } from '../core/scales';
import { painScoreText, painShort } from '../core/pain';
import { feedBanAt, feedBanLabel } from '../core/feeding';
import { readBoardWard, saveBoardWard, wardLabel, wardOf, type BoardWardFilter } from '../core/ward';
import { Field, InitialsPicker, useInitials, useNow, useRefList } from './common';
import { useBackGuard } from './draftUi';
import { errorText } from './errorText';

export function QuickMarks({ patient, active }: { patient: Patient; active: Partial<Record<QuickMarkId, MarkEvent>> }) {
  const [me] = useInitials();
  const [undoable, setUndoable] = useState<QuickMarkResult[]>([]);
  const [notice, setNotice] = useState<QuickMarkResult | null>(null);
  const [error, setError] = useState('');
  const [needMe, setNeedMe] = useState(false);
  const [confirm, setConfirm] = useState<{ id: QuickMarkId; text: string } | null>(null);
  const queue = useRef<Promise<void>>(Promise.resolve());
  const pending = useRef(0);
  const [saving, setSaving] = useState(false);
  const undoTarget = undoable[undoable.length - 1];
  const last = notice ?? undoTarget;

  // Быстрые нажатия подряд не теряются: отметки записываются по очереди.
  const run = (fn: () => Promise<void>) => {
    if (pending.current === 0) setError('');
    pending.current++; setSaving(true);
    queue.current = queue.current.then(async () => {
      try { await fn(); } catch (e) { setError(errorText(e)); }
      finally { pending.current--; if (pending.current === 0) setSaving(false); }
    });
  };
  const mark = (id: QuickMarkId, override = false) => {
    if (!me) { setNeedMe(true); return; }
    setNeedMe(false);
    const at = clockNow();
    run(async () => {
      try {
        const result = await quickMark(patient.id, id, me, override, at);
        if (result.created) { setUndoable(h => [...h, result]); setNotice(null); }
        else setNotice(result);
        setConfirm(c => c?.id === id ? null : c);
      } catch (e) {
        if (e instanceof NeedsConfirm) setConfirm({ id, text: e.message });
        else throw e;
      }
    });
  };

  return (
    <div className="quick-marks-wrap" onClick={e => e.stopPropagation()}>
      <div className="quick-marks" role="group" aria-label={'Быстрые отметки: ' + (patient.name || 'пациент')}>
        {QUICK_MARKS.map(q => {
          const e = active[q.id];
          return <button type="button" key={q.id} className={e ? 'on' : ''} aria-pressed={!!e} onClick={ev => { ev.stopPropagation(); mark(q.id); }}>
            <span>{q.label}</span>{e && <small>✓ {hhmm(e.time)}</small>}
          </button>;
        })}
      </div>
      {last && <div className="quick-feedback" role="status">
        <span>{QUICK_MARKS.find(q => q.id === last.event.rowId)?.label} · {monText(last.event.value)} · {hhmm(last.event.time)}{last.created ? '' : ' · уже отмечено'}</span>
        {undoTarget
          ? <button type="button" className="link" disabled={saving} onClick={() => run(async () => {
              await undoQuickMark(undoTarget, me);
              setUndoable(h => h.filter(x => x.event.id !== undoTarget.event.id));
              setNotice(null);
            })}>{notice ? 'Отменить: ' + QUICK_MARKS.find(q => q.id === undoTarget.event.rowId)?.label : 'Отменить'}</button>
          : <button type="button" className="link" onClick={() => setNotice(null)}>Закрыть</button>}
      </div>}
      {needMe && !me && <InitialsPicker compact />}
      {confirm && <div className="banner neutral" role="alert">{confirm.text}
        <div className="round-confirm"><button type="button" className="btn sec" disabled={saving} onClick={() => mark(confirm.id, true)}>Всё равно отметить</button><button type="button" className="btn sec" onClick={() => setConfirm(null)}>Отмена</button></div>
      </div>}
      {error && <div className="round-error" role="alert">{error}</div>}
    </div>
  );
}

export function RoundsScreen({ patients, outcomes, days = [], onClose }: { patients: { p: Patient }[]; outcomes: Outcome[]; days?: PatientDay[]; onClose: () => void }) {
  const [ward, setWard] = useState<BoardWardFilter>(() => readBoardWard());
  // Состав и порядок фиксируются на время обхода: синхронизация не должна переключить пациента с введёнными данными.
  const [initial] = useState(() => ({ patients: patients.map(r => ({ p: r.p })), outcomes }));
  const list = roundPatients(initial.patients, ward, initial.outcomes, days);
  const [index, setIndex] = useState(0);
  const [dirty, setDirty] = useState(false);
  const [pending, setPending] = useState<(() => void) | null>(null);
  const [saving, setSaving] = useState(false);

  const guard = (fn: () => void) => {
    if (saving) return;
    if (dirty) setPending(() => fn);
    else fn();
  };
  useBackGuard(() => guard(onClose));
  useEffect(() => { window.scrollTo(0, 0); }, [index, ward]);

  const current = list[index];
  const next = () => { setDirty(false); setIndex(i => i + 1); };
  const changeWard = (w: BoardWardFilter) => {
    if (w === ward) return;
    guard(() => { setWard(w); saveBoardWard(w); setIndex(0); setDirty(false); });
  };

  return (
    <div className="rounds">
      <div className="top">
        <button type="button" className="back" onClick={() => guard(onClose)}>‹ Пациенты</button>
        <h1>Обход</h1>
        {current && <span className="muted nowrap">{index + 1} из {list.length}</span>}
      </div>
      <div className="main rounds-main">
        <div className="seg shift-filter" role="group" aria-label="Стационар">
          {([{ id: 'all', label: 'Все' }, { id: 'dogs', label: 'Собачий' }, { id: 'cats', label: 'Кошачий' }, { id: 'infectious', label: 'Инфекция' }] as { id: BoardWardFilter; label: string }[]).map(w =>
            <button type="button" key={w.id} className={ward === w.id ? 'on' : ''} aria-pressed={ward === w.id} onClick={() => changeWard(w.id)}>{w.label}</button>)}
        </div>
        {pending && <div className="info round-discard" role="alert">Несохранённые данные будут удалены.
          <div className="round-confirm"><button type="button" className="btn sec" onClick={() => { const f = pending; setPending(null); setDirty(false); f(); }}>Не сохранять</button><button type="button" className="btn pri" onClick={() => setPending(null)}>Остаться</button></div>
        </div>}
        {current
          ? <RoundForm key={ward + ':' + current.p.id} patient={current.p} onNext={next} onDirty={setDirty} onSaving={setSaving} onDiscard={guard} />
          : <div className="empty">{list.length ? 'Обход завершён' : 'Нет активных пациентов'}<div style={{ marginTop: 16 }}><button type="button" className="btn pri" onClick={onClose}>К списку пациентов</button></div></div>}
      </div>
    </div>
  );
}

function Choice({ label, value, previous, options, onChange }: { label: string; value: string; previous: string; options: [string, string][]; onChange: (v: string) => void }) {
  return <label className="field"><span className="fl">{label}</span>
    <select value={value} onChange={e => onChange(e.target.value)} aria-label={label}>
      <option value="">{previous ? 'было: ' + previous : '—'}</option>
      {options.map(([v, t]) => <option key={v} value={v}>{t}</option>)}
    </select>
  </label>;
}

function RoundForm({ patient, onNext, onDirty, onSaving, onDiscard }: { patient: Patient; onNext: () => void; onDirty: (d: boolean) => void; onSaving: (s: boolean) => void; onDiscard: (fn: () => void) => void }) {
  const [me] = useInitials();
  const now = useNow();
  const mucosaList = useRefList('mucosa');
  const stoolL = useRefList('stool');
  const vomitL = useRefList('vomit');
  const data = useLiveQuery(async () => {
    const days = (await db.days.where('patientId').equals(patient.id).toArray()).filter(d => !d.archivedAt);
    const events = await db.events.where('patientDayId').anyOf(days.map(d => d.id)).toArray();
    return { days, events, last: lastPatientValues(days, events) };
  }, [patient.id]);
  const [values, setValues] = useState<Record<string, MonValue | undefined>>({});
  const scales0 = painScalesFor(patient.species);
  const scales = scales0.length ? scales0 : painScalesFor(undefined);
  const [scaleId, setScaleId] = useState(scales[0]?.id ?? '');
  const [pain, setPain] = useState('');
  const [urineMode, setUrineMode] = useState('');
  const [error, setError] = useState('');
  const [confirm, setConfirm] = useState<NeedsConfirm | null>(null);
  const busy = useRef(false);
  const [saving, setSaving] = useState(false);

  const dirty = Object.values(values).some(v => !isEmptyValue(v)) || pain.trim() !== '' || urineMode === 'ml';
  useEffect(() => { onDirty(dirty); }, [dirty, onDirty]);

  const set = (id: string, v: MonValue) => { setValues(old => ({ ...old, [id]: v })); setConfirm(null); setError(''); };
  const str = (id: string) => typeof values[id] === 'string' ? values[id] as string : '';
  const prev = (id: string) => monText(data?.last[id]?.value);
  const bp: BpValue = values.bp && typeof values.bp === 'object' ? values.bp : { sys: '', dia: '', map: '', mapManual: false };
  const prevBp = data?.last.bp?.value;
  const pb = prevBp && typeof prevBp === 'object' ? prevBp : null;
  const mucosa = parseMucosa(str('mucosa'));
  const prevMucosa = parseMucosa(typeof data?.last.mucosa?.value === 'string' ? data.last.mucosa.value : '');
  const scale = scales.find(s => s.id === scaleId);
  const prevPain = data?.last['scale:' + scaleId]?.scale;

  const caths = activeCatheters(buildCatheters(data?.events ?? []), now);
  const weights = (data?.events ?? []).filter(e => (e.kind === 'weight' || (e.kind === 'mon' && e.rowId === 'weight')) && e.status !== 'void' && !isEmptyValue(e.value))
    .sort((a, b) => b.time.localeCompare(a.time) || b.createdAt.localeCompare(a.createdAt));
  const weight = weights[0] ? monText(weights[0].value) : '';
  const ban = data ? feedBanAt(data.events, now) : null;
  const today = dayKeyFor(now);
  const slot = slotIndexOf(today, now) ?? 0;
  const legacyCath = data?.days.filter(d => d.date <= today).sort((a, b) => b.date.localeCompare(a.date))[0]?.catheter;
  const cathText = caths.length ? caths.map(c => catheterLine(c, now)).join('; ')
    : legacyCath && (legacyCath.type || legacyCath.size) ? 'Катетер ' + [legacyCath.type, legacyCath.size].filter(Boolean).join(' ')
    : data ? 'Катетер не записан' : '';

  const save = async (override = false) => {
    if (busy.current) return;
    setError('');
    if (urineMode === 'ml' && !str('urine').trim()) { setError('Моча: введите объём в мл'); return; }
    busy.current = true; setSaving(true); onSaving(true);
    try {
      await saveRound(patient.id, {
        values, pain: { scaleId, score: pain },
        ...(override && confirm ? { feedOverride: true, replaceConfirmed: confirm.signature } : {}),
      }, me);
      onDirty(false);
      onNext();
    } catch (e) {
      if (e instanceof NeedsConfirm) setConfirm(e);
      else { setConfirm(null); setError(errorText(e)); }
    } finally { busy.current = false; setSaving(false); onSaving(false); }
  };

  const pm: [string, string][] = [[PM_YES, PM_YES], [PM_NO, PM_NO]];
  const extra = (xs: string[]): [string, string][] => xs.filter(x => x !== PM_YES && x !== PM_NO).map(x => [x, x]);
  const num = (id: string, label: string, decimal = false) =>
    <Field label={label} value={str(id)} placeholder={prev(id)} inputMode={decimal ? 'decimal' : 'numeric'} onChange={x => set(id, x)} />;

  return (
    <div className="card round-card">
      <div className="round-patient">
        <h2>{patient.name || 'Без клички'}</h2>
        <div className="muted">{[patient.species, weight ? weight.replace('.', ',') + ' кг' : 'вес не указан', wardLabel(wardOf(patient)), patient.code].filter(Boolean).join(' · ')}</div>
        <div className="muted small">{hourLabel(slot)}:00{ban ? ' · ' + feedBanLabel(ban, today) : ''}</div>
      </div>
      {!me && <InitialsPicker compact />}
      <fieldset className="round-fields" disabled={saving}>
        {num('temp', 'Т, °C', true)}
        {num('pulse', 'ЧСС')}
        {num('rr', 'ЧДД')}
        <div className="round-bp">
          <Field label="САД" value={bp.sys} placeholder={pb?.sys} inputMode="numeric" onChange={x => set('bp', makeBp(x, bp.dia, ''))} />
          <Field label="ДАД" value={bp.dia} placeholder={pb?.dia} inputMode="numeric" onChange={x => set('bp', makeBp(bp.sys, x, ''))} />
          <Field label="МАД" value={bp.mapManual ? bp.map : ''} placeholder={bp.map || pb?.map || ''} inputMode="numeric" onChange={x => set('bp', makeBp(bp.sys, bp.dia, x))} />
        </div>
        <Choice label="Слизистые" value={mucosa.mucosa} previous={prevMucosa.mucosa} options={mucosaList.map(m => [m.name, m.name])} onChange={x => set('mucosa', formatMucosa(x, mucosa.crt))} />
        <Choice label="СНК" value={mucosa.crt} previous={prevMucosa.crt} options={CRT_OPTIONS.map(c => [c, c])} onChange={x => set('mucosa', formatMucosa(mucosa.mucosa, x))} />
        <div className={scales.length > 1 ? 'round-pain' : ''}>
          {scales.length > 1 && <label className="field"><span className="fl">Шкала боли</span>
            <select aria-label="Шкала боли" value={scaleId} onChange={e => { setScaleId(e.target.value); setPain(''); setConfirm(null); }}>
              {scales.map(s => <option key={s.id} value={s.id}>{painShort(s.id)}</option>)}
            </select></label>}
          <Field label={'Боль' + (scale ? ' ' + painShort(scale.id) + ', ' + scale.totalMin + '–' + scale.totalMax : '')} value={pain} inputMode="numeric"
            placeholder={prevPain ? painScoreText(prevPain.scaleId, prevPain.total, prevPain.totalMax) : ''}
            onChange={x => { setPain(x); setConfirm(null); setError(''); }} />
        </div>
        <div className={urineMode === 'ml' ? 'round-pain' : ''}>
          <Choice label="Моча" value={urineMode} previous={prev('urine')} options={[['+', PM_YES], ['−', PM_NO], ['ml', 'мл']]}
            onChange={x => { setUrineMode(x); set('urine', x === 'ml' ? '' : x); }} />
          {urineMode === 'ml' && <Field label="Объём, мл" value={str('urine')} inputMode="decimal" onChange={x => set('urine', x)} />}
        </div>
        <Choice label="Стул" value={str('stool')} previous={prev('stool')} options={[...pm, ...stoolOptions().map(o => [stoolValue(o.score), stoolValue(o.score)] as [string, string]), ...extra(stoolL)]} onChange={x => set('stool', x)} />
        <Choice label="Аппетит" value={str('appetite')} previous={prev('appetite')} options={pm} onChange={x => set('appetite', x)} />
        <Choice label="Рвота" value={str('vomit')} previous={prev('vomit')} options={[...pm, ...extra(vomitL)]} onChange={x => set('vomit', x)} />
        {num('glucose', 'Глюкоза, ммоль/л', true)}
        <Choice label="qSOFA, 0–3" value={str('qsofa')} previous={prev('qsofa')} options={['0', '1', '2', '3'].map(x => [x, x])} onChange={x => set('qsofa', x)} />
        <Choice label="Катетер" value={str('catheter')} previous={prev('catheter')} options={pm} onChange={x => set('catheter', x)} />
        <div className="muted small round-cath">{cathText}</div>
      </fieldset>
      {error && <div className="round-error" role="alert">{error}</div>}
      {confirm && <div className="info" role="alert" style={{ marginTop: 10 }}>{confirm.message}
        <div className="round-confirm"><button type="button" className="btn pri" disabled={saving || !me} onClick={() => void save(true)}>Всё равно сохранить</button><button type="button" className="btn sec" onClick={() => setConfirm(null)}>Отмена</button></div>
      </div>}
      <div className="round-actions">
        <button type="button" className="btn sec" disabled={saving} onClick={() => {
          if (dirty) onDiscard(onNext); else onNext();
        }}>Пропустить</button>
        <button type="button" className="btn pri" disabled={saving || !me} onClick={() => void save(false)}>{saving ? 'Сохраняю…' : 'Сохранить → следующий'}</button>
      </div>
    </div>
  );
}
