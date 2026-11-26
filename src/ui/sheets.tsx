import { useMemo, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { latestNorms, latestRef } from '../db/db';
import { DEFAULT_FREQS, FREQ_KIND_LABEL, freqByLabel, freqSlots, type Freq } from '../core/freq';
import { flagsFor, groupLabel, groupOf, NORM_GROUPS, defaultGroup, type NormGroup } from '../core/norms';
import { addEvent, db, nowIso, updateWithLog, uuid, deviceId, type MarkEvent, type Patient, type PatientDay, type Prescription } from '../db/db';
import { HOURS, hhmm, hourLabel, SLOTS, slotStart, slotsEvery, slotIndexOf } from '../core/day';
import { MON_ROWS, MON_ROW_BY_ID, SPECIES, STATUSES } from '../core/rows';
import { applyCarryForward, isEmptyValue, previousValues, type MonValue } from '../core/carry';
import { calcMap, makeBp } from '../core/vitals';
import { parseWeight, validateMark } from '../core/validate';
import { monSlots, nextRxInHour, stateOf, type Task } from '../core/compute';
import { STATE_LABEL } from '../core/state';
import { Field, InitialsPicker, Sheet, Toast, useInitials } from './common';
import { Dot, showValue } from './DayScreen';

function NeedInitials() { const [me] = useInitials(); return me ? null : <div style={{ margin: '12px 0' }}><div className="err" style={{ marginBottom: 8 }}>Сначала выберите, кто отмечает</div><InitialsPicker compact /></div>; }
function MeLine() { const [me] = useInitials(); return me ? <div className="muted small" style={{ marginTop: 10 }}>Запишется от: <b style={{ color: 'var(--txt)' }}>{me}</b></div> : null; }

/** 1005 → 10:05 при вводе цифрами. */
function normTime(x: string): string { const d = x.replace(/\D/g, '').slice(0, 4); return d.length > 2 ? `${d.slice(0, d.length - 2)}:${d.slice(-2)}` : d; }
/** «ЧЧ:ММ» внутри суток листа: ближайшее к клетке время. */
export function timeNearSlot(dayKey: string, slot: number, hm: string): Date {
  const base = slotStart(dayKey, slot);
  const [h, m] = hm.split(':').map(Number);
  const d = new Date(base); d.setHours(h || 0, m || 0, 0, 0);
  const diff = d.getTime() - base.getTime();
  if (diff > 12 * 3600000) d.setDate(d.getDate() - 1);
  if (diff < -12 * 3600000) d.setDate(d.getDate() + 1);
  return d;
}

export function HeaderSheet({ day, patient, onClose }: { day: PatientDay; patient?: Patient; onClose: () => void }) {
  const [me] = useInitials();
  const [f, setF] = useState({ date: day.date, hospitalDay: day.hospitalDay, doctor: day.doctor, problems: day.problems, status: day.status, attention: day.attention,
    normGroup: day.normGroup ?? '', cType: day.catheter.type, cSize: day.catheter.size, cPlaced: day.catheter.placedOn, code: patient?.code ?? '', name: patient?.name ?? '', species: patient?.species ?? '' });
  const s = (k: keyof typeof f) => (v: string) => setF({ ...f, [k]: v });
  const save = async () => {
    await updateWithLog(db.days, 'сутки', day.id, day, { date: f.date, hospitalDay: f.hospitalDay, doctor: f.doctor, problems: f.problems, status: f.status, attention: f.attention, normGroup: f.normGroup as NormGroup | '',
      catheter: { type: f.cType, size: f.cSize, placedOn: f.cPlaced } }, me);
    if (patient) await updateWithLog(db.patients, 'пациент', day.id, patient, { code: f.code, name: f.name, species: f.species }, me);
    onClose();
  };
  return (
    <Sheet title="Шапка листа" onClose={onClose}>
      <NeedInitials />
      <div className="fields">
        <Field label="Кличка" value={f.name} onChange={s('name')} />
        <Field label="Код" value={f.code} onChange={s('code')} />
        <div className="w"><div className="seg">{SPECIES.map(x => <button key={x} className={f.species === x ? 'on' : ''} onClick={() => s('species')(x)}>{x}</button>)}</div></div>
        <Field label="Дата суток" type="date" value={f.date} onChange={s('date')} />
        <Field label="День стационара" value={f.hospitalDay} inputMode="numeric" onChange={s('hospitalDay')} />
        <Field label="Ответственный врач" value={f.doctor} onChange={s('doctor')} wide />
        <div className="w"><div className="muted small" style={{ margin: '4px 2px 6px' }}>Статус</div><div className="seg">{STATUSES.map(x => <button key={x} className={f.status === x ? 'on' : ''} onClick={() => s('status')(f.status === x ? '' : x)}>{x}</button>)}</div></div>
        <div className="w"><div className="muted small" style={{ margin: '4px 2px 6px' }}>Группа норм</div><div className="seg">
          <button className={f.normGroup === '' ? 'on' : ''} onClick={() => s('normGroup')('')}>По виду{defaultGroup(f.species) ? ` (${groupLabel(defaultGroup(f.species)).toLowerCase()})` : ''}</button>
          {NORM_GROUPS.map(x => <button key={x.id} className={f.normGroup === x.id ? 'on' : ''} onClick={() => s('normGroup')(x.id)}>{x.label}</button>)}</div></div>
        <Field label="Проблемы" value={f.problems} onChange={s('problems')} wide />
        <Field label="Внимание" value={f.attention} onChange={s('attention')} wide />
        <Field label="Катетер: тип" value={f.cType} onChange={s('cType')} />
        <Field label="Катетер: размер" value={f.cSize} onChange={s('cSize')} />
        <Field label="Дата постановки катетера" type="date" value={f.cPlaced} onChange={s('cPlaced')} wide />
      </div>
      <MeLine />
      <div className="actions"><button className="btn pri" disabled={!me} onClick={save}>Сохранить</button></div>
    </Sheet>
  );
}

export function WeightSheet({ day, onClose }: { day: PatientDay; onClose: () => void }) {
  const [me] = useInitials(); const [v, setV] = useState(''); const [err, setErr] = useState('');
  const save = async () => {
    const r = parseWeight(v); if (!r.ok) { setErr(r.error); return; }
    if (!me) { setErr('Выберите инициалы'); return; }
    const at = new Date();
    await addEvent({ patientDayId: day.id, kind: 'weight', rowId: 'dayWeight', slot: slotIndexOf(day.date, at) ?? 0, time: at.toISOString(), value: String(r.kg), status: 'done', authorInitials: me });
    onClose();
  };
  return (
    <Sheet title="Вес на сегодня" onClose={onClose}>
      <NeedInitials />
      <Field label="Вес, кг" value={v} inputMode="decimal" onChange={x => { setV(x); setErr(''); }} className="big" autoFocus />
      {err && <div className="err">{err}</div>}
      <div className="muted small" style={{ marginTop: 8 }}>Запишется с текущим временем и инициалами. 0 кг не принимается.</div>
      <MeLine />
      <div className="actions"><button className="btn pri" onClick={save}>Сохранить вес</button></div>
    </Sheet>
  );
}

export function FreqSheet({ day, rowId, onClose }: { day: PatientDay; rowId: string; onClose: () => void }) {
  const [me] = useInitials(); const cur = day.rowFreq[rowId];
  const [every, setEvery] = useState(cur?.everyH ? String(cur.everyH) : ''); const [from, setFrom] = useState(cur?.fromHour ?? 12);
  const preview = slotsEvery(Number(every) || null, from).map(hourLabel).join(', ');
  const save = async (clear = false) => {
    const rowFreq = { ...day.rowFreq };
    if (clear || !Number(every)) delete rowFreq[rowId]; else rowFreq[rowId] = { everyH: Number(every), fromHour: from };
    await updateWithLog(db.days, 'кратность', day.id, day, { rowFreq }, me); onClose();
  };
  return (
    <Sheet title={`${MON_ROW_BY_ID[rowId].label}: кратность`} onClose={onClose}>
      <NeedInitials />
      <Field label="Каждые, ч" value={every} inputMode="numeric" onChange={x => setEvery(x.replace(/\D/g, ''))} placeholder="задаёт врач" />
      <div className="muted small" style={{ margin: '12px 2px 6px' }}>Начиная с часа</div>
      <div className="seg">{HOURS.map(h => <button key={h} className={from === h ? 'on' : ''} onClick={() => setFrom(h)}>{h === 0 ? 24 : h}</button>)}</div>
      {preview && <div className="info" style={{ marginTop: 12 }}>Измерения в {preview}</div>}
      <MeLine />
      <div className="actions"><button className="btn sec" disabled={!me || !cur} onClick={() => save(true)}>Убрать</button><button className="btn pri" disabled={!me} onClick={() => save()}>Сохранить</button></div>
    </Sheet>
  );
}

export function RxSheet({ day, rx, onClose }: { day: PatientDay; rx?: Prescription; onClose: () => void }) {
  const [me] = useInitials();
  const routes = useLiveQuery(() => latestRef('routes'), []) ?? [];
  const drugs = useLiveQuery(() => latestRef('drugs'), []) ?? [];
  const freqs: readonly Freq[] = useLiveQuery(() => latestRef('freqs'), []) ?? DEFAULT_FREQS;
  const [f, setF] = useState({ drug: rx?.drug ?? '', concentration: rx?.concentration ?? '', concUnit: rx?.concUnit ?? 'мг/мл', doseMgKg: rx?.doseMgKg ?? '', route: rx?.route ?? '',
    frequency: rx?.frequency ?? '', windowMin: rx?.windowMin ? String(rx.windowMin) : '', prescribedBy: rx?.prescribedBy ?? '' });
  const [slots, setSlots] = useState<number[]>(rx?.slots ?? []);
  const [firstHour, setFirstHour] = useState<number | null>(rx?.slots.length ? HOURS[rx.slots[0]] : null);
  const [kind, setKind] = useState(rx?.freqKind ?? 'timed');
  const [confirmCancel, setConfirmCancel] = useState(false);
  const s = (k: keyof typeof f) => (v: string) => setF({ ...f, [k]: v });
  const noSlots = kind === 'prn' || kind === 'cri';
  const ok = f.drug.trim() && f.prescribedBy.trim() && (slots.length > 0 || noSlots) && me;
  const pickFreq = (fr: Freq, hour: number | null) => { setKind(fr.kind); setF(x => ({ ...x, frequency: fr.label })); setSlots(freqSlots(fr, hour)); };
  const curFreq = freqByLabel(freqs, f.frequency);
  const toggle = (i: number) => setSlots(slots.includes(i) ? slots.filter(x => x !== i) : [...slots, i].sort((a, b) => a - b));
  const save = async () => {
    const data = { ...f, drug: f.drug.trim(), windowMin: Number(f.windowMin) || null, freqKind: kind, slots };
    if (rx) await updateWithLog(db.prescriptions, 'назначение', day.id, rx, data, me);
    else {
      const rec: Prescription = { id: uuid(), patientDayId: day.id, ...data, createdAt: nowIso(), deviceId: deviceId(), cancelledAt: null, cancelledBy: null };
      await db.prescriptions.add(rec);
      await db.edits.add({ id: uuid(), entity: 'назначение', entityId: rec.id, patientDayId: day.id, field: 'создано', oldValue: '', newValue: rec.drug, authorInitials: me, at: nowIso(), deviceId: deviceId() });
    }
    onClose();
  };
  const cancelRx = async () => { if (!rx) return; await updateWithLog(db.prescriptions, 'назначение', day.id, rx, { cancelledAt: nowIso(), cancelledBy: me }, me); onClose(); };
  return (
    <Sheet title={rx ? rx.drug : 'Новое назначение'} onClose={onClose}>
      {rx?.cancelledAt && <div className="info" style={{ marginBottom: 12 }}>Отменено {new Date(rx.cancelledAt).toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })} · {rx.cancelledBy}</div>}
      <NeedInitials />
      <div className="fields">
        <div className="field w"><label>Препарат{drugs.length ? ' (можно выбрать из справочника)' : ''}</label>
          <input list="drug-ref" value={f.drug} autoFocus={!rx} onChange={e => {
            const v = e.target.value, d = drugs.find(x => x.name.toLowerCase() === v.trim().toLowerCase());
            setF(d ? { ...f, drug: d.name, concentration: f.concentration || d.concentration, concUnit: d.concUnit || f.concUnit, route: f.route || d.defaultRoute } : { ...f, drug: v });
          }} />
          <datalist id="drug-ref">{drugs.map(d => <option key={d.name} value={d.name} />)}</datalist></div>
        <Field label="Концентрация" value={f.concentration} inputMode="decimal" onChange={s('concentration')} />
        <div className="field"><label>Единица</label><select value={f.concUnit} onChange={e => s('concUnit')(e.target.value)}><option>мг/мл</option><option>%</option><option>мкг/мл</option><option>ЕД/мл</option></select></div>
        <Field label="Доза, мг/кг" value={f.doseMgKg} inputMode="decimal" onChange={s('doseMgKg')} />
        {routes.length > 0
          ? <div className="w"><div className="muted small" style={{ margin: '4px 2px 6px' }}>Путь введения</div><div className="seg">{routes.map(r => <button key={r} className={f.route === r ? 'on' : ''} onClick={() => s('route')(f.route === r ? '' : r)}>{r}</button>)}</div></div>
          : <Field label="Путь" value={f.route} onChange={s('route')} placeholder="список путей — Настройки → Справочники" />}
        <Field label="Окно, ± мин" value={f.windowMin} inputMode="numeric" onChange={x => s('windowMin')(x.replace(/\D/g, ''))} placeholder="из настроек" />
        <Field label="Кто назначил" value={f.prescribedBy} onChange={s('prescribedBy')} wide />
      </div>
      <div className="muted small" style={{ margin: '14px 2px 6px' }}>Кратность</div>
      <div className="seg">{freqs.map(fr => <button key={fr.label} className={f.frequency === fr.label ? 'on' : ''} onClick={() => pickFreq(fr, firstHour)}>{fr.label}</button>)}</div>
      {curFreq && <div className="muted small" style={{ marginTop: 6 }}>{FREQ_KIND_LABEL[curFreq.kind]}{curFreq.fixedHours.length ? ` · часы клиники: ${curFreq.fixedHours.join(', ')}` : ''}</div>}
      {!noSlots && <>
        <div className="muted small" style={{ margin: '12px 2px 6px' }}>{curFreq?.fixedHours.length ? 'Часы выполнения (часы клиники, можно поправить касанием)' : 'Первый час, остальные расставятся сами'}</div>
        {!curFreq?.fixedHours.length && <div className="seg">{HOURS.map(h => <button key={h} className={firstHour === h ? 'on' : ''} onClick={() => { setFirstHour(h); if (curFreq) setSlots(freqSlots(curFreq, h)); else setSlots([HOURS.indexOf(h)]); }}>{h === 0 ? 0 : h}</button>)}</div>}
        <div className="muted small" style={{ margin: '12px 2px 6px' }}>Часы в сетке (касанием можно добавить или убрать)</div>
        <div className="seg">{Array.from({ length: SLOTS }, (_, i) => <button key={i} className={slots.includes(i) ? 'on' : ''} onClick={() => toggle(i)}>{hourLabel(i)}</button>)}</div>
      </>}
      {noSlots && <div className="info" style={{ marginTop: 10 }}>{kind === 'prn' ? 'По требованию: кружков нет, каждое введение отмечается в сетке с временем.' : 'Постоянная инфузия: кружков нет, строка показывает полосу «CRI — см. инфузию».'}</div>}
      <div className="muted small" style={{ marginTop: 8 }}>Пересчёт мг/кг → мл по весу дня появится на этапе 3.</div>
      <MeLine />
      <div className="actions">
        {rx && !rx.cancelledAt && (confirmCancel
          ? <button className="btn danger" disabled={!me} onClick={cancelRx}>Точно отменить</button>
          : <button className="btn danger" onClick={() => setConfirmCancel(true)}>Отменить назначение</button>)}
        {!rx?.cancelledAt && <button className="btn pri" disabled={!ok} onClick={save}>Сохранить</button>}
      </div>
    </Sheet>
  );
}

type Draft = Record<string, MonValue | undefined>;
export function QuickEntry({ day, slot, events, species, onClose, onSlot }: { species?: string; day: PatientDay; slot: number; events: MarkEvent[]; onClose: () => void; onSlot: (s: number) => void }) {
  const [me] = useInitials();
  const norms = useLiveQuery(() => latestNorms(), []);
  const mon = useMemo(() => events.filter(e => e.kind === 'mon'), [events]);
  const prev = useMemo(() => previousValues(mon, slot), [mon, slot]);
  const current = useMemo(() => { const c: Record<string, MarkEvent> = {}; for (const e of mon) if (e.slot === slot && (!c[e.rowId] || e.createdAt > c[e.rowId].createdAt)) c[e.rowId] = e; return c; }, [mon, slot]);
  const plannedRows = MON_ROWS.filter(r => monSlots(day, r.id).includes(slot));
  const [all, setAll] = useState(plannedRows.length === 0);
  const rows = all ? MON_ROWS : plannedRows;
  const [draft, setDraft] = useState<Draft>(() => { const d: Draft = {}; for (const [k, e] of Object.entries(current)) if (e.status !== 'void' && !e.carried) d[k] = e.value ?? undefined; return d; });
  const [cleared, setCleared] = useState<Set<string>>(new Set());
  const set = (id: string, v: MonValue) => setDraft({ ...draft, [id]: v });
  const clear = (id: string) => { const n = new Set(cleared); n.add(id); setCleared(n); };
  const save = async (next: boolean) => {
    const results = applyCarryForward(rows.map(r => r.id).filter(id => !current[id] || current[id].carried || current[id].status === 'void' || !isEmptyValue(draft[id])), draft, prev, cleared);
    const at = new Date();
    for (const r of results) {
      const c = current[r.rowId];
      if (c && JSON.stringify(c.value) === JSON.stringify(r.value) && !!c.carried === r.carried) continue;
      const group = groupOf(day, species);
      const flags = norms && group ? flagsFor(r.rowId, r.value, norms.data, group) : {};
      await addEvent({ patientDayId: day.id, kind: 'mon', rowId: r.rowId, slot, time: at.toISOString(), value: r.value, status: 'done', carried: r.carried, authorInitials: me,
        ...(norms && group ? { normsVersionId: norms.id, flags } : {}) });
    }
    if (next && slot < SLOTS - 1) onSlot(slot + 1); else onClose();
  };
  const ph = (id: string) => cleared.has(id) ? '' : (() => { const v = prev[id]; return v == null ? '' : typeof v === 'string' ? v : `${v.sys}/${v.dia}`; })();
  return (
    <Sheet key={slot} title={`Мониторинг · ${hourLabel(slot)}:00`} onClose={onClose}
      right={plannedRows.length > 0 ? <button className="link" onClick={() => setAll(!all)}>{all ? 'По плану' : 'Все строки'}</button> : undefined}>
      <NeedInitials />
      <div className="muted small" style={{ marginBottom: 10 }}>Серым — прошлое значение. Пустое поле перенесётся по «Далее», × — не переносить.</div>
      <div className="qe">
        {rows.map(r => {
          const v = draft[r.id]; const p = ph(r.id); const canClear = !!p && isEmptyValue(v);
          if (r.kind === 'bp') {
            const bp = (typeof v === 'object' && v) ? v : { sys: '', dia: '', map: '', mapManual: false };
            const pv = cleared.has(r.id) ? null : (typeof prev[r.id] === 'object' ? prev[r.id] as Exclude<MonValue, string> : null);
            const upd = (k: 'sys' | 'dia' | 'map', x: string) => { const n = { ...bp, [k]: x }; set(r.id, makeBp(n.sys, n.dia, k === 'map' ? x : (bp.mapManual ? bp.map : ''))); };
            const auto = calcMap(bp.sys, bp.dia);
            return <div className="qrow" key={r.id}><div className="ql">{r.label}<small>{r.unit}</small></div><div className="bp3">
              <Field label="САД" value={bp.sys} inputMode="numeric" placeholder={pv?.sys} onChange={x => upd('sys', x)} />
              <Field label="ДАД" value={bp.dia} inputMode="numeric" placeholder={pv?.dia} onChange={x => upd('dia', x)} />
              <Field label={bp.mapManual ? 'МАД вручную' : 'МАД авто'} value={bp.mapManual ? bp.map : ''} inputMode="numeric" placeholder={auto != null ? String(auto) : pv?.map} onChange={x => upd('map', x)}
                onClear={canClear ? () => clear(r.id) : undefined} />
            </div></div>;
          }
          const sv = typeof v === 'string' ? v : '';
          return <div className="qrow" key={r.id}><div className="ql">{r.label}{r.unit && <small>{r.unit}</small>}</div>
            {r.kind === 'pm'
              ? <div className="pmrow"><div className="seg">{['+', '−'].map(x => <button key={x} className={sv === x ? 'on' : ''} onClick={() => set(r.id, sv === x ? '' : x)}>{x}</button>)}</div>
                <Field label="или текст" value={sv === '+' || sv === '−' ? '' : sv} placeholder={p} onChange={x => set(r.id, x)} onClear={canClear ? () => clear(r.id) : undefined} /></div>
              : <Field label={r.label} value={sv} placeholder={p} inputMode={r.kind === 'num' ? (r.decimal ? 'decimal' : 'numeric') : 'text'} onChange={x => set(r.id, x)} onClear={canClear ? () => clear(r.id) : undefined} />}
          </div>;
        })}
      </div>
      <MeLine />
      <div className="actions"><button className="btn sec" disabled={!me} onClick={() => save(true)}>Далее и след. час</button><button className="btn pri" disabled={!me} onClick={() => save(false)}>Далее</button></div>
    </Sheet>
  );
}

export function MarkSheet({ day, task, rxs, events, weightKg, now, win, onClose, onNext }: { day: PatientDay; task: Task; rxs: Prescription[]; events: MarkEvent[]; weightKg: number | null; now: Date; win: number | null; onClose: () => void; onNext: (t: Task) => void }) {
  const [me] = useInitials();
  const rx = rxs.find(r => r.id === task.rowId)!;
  const st = stateOf(task, day, rxs, events, now, win);
  const last = events.filter(e => e.kind === 'rx' && e.rowId === task.rowId && e.slot === task.slot).sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
  const [mode, setMode] = useState<'done' | 'skipped'>('done');
  const [time, setTime] = useState(hhmm(now)); const [dose, setDose] = useState(''); const [reason, setReason] = useState('');
  const [err, setErr] = useState(''); const [toast, setToast] = useState('');
  const closed = st === 'done' || st === 'skipped';
  const confirm = async () => {
    const e = validateMark({ status: mode, reason, authorInitials: me, dose }); if (e) { setErr(e); return; }
    if (mode === 'done' && !/^([01]?\d|2[0-3]):[0-5]\d$/.test(time)) { setErr('Время в формате ЧЧ:ММ'); return; }
    const ev = await addEvent({ patientDayId: day.id, kind: 'rx', rowId: rx.id, slot: task.slot, time: timeNearSlot(day.date, task.slot, time).toISOString(),
      value: mode === 'done' ? dose.trim() : null, status: mode, reason: mode === 'skipped' ? reason.trim() : undefined, authorInitials: me });
    const next = nextRxInHour(task, day, rxs, [...events, ev], now, win);
    if (next) { setToast(`Дальше: ${rxs.find(r => r.id === next.rowId)?.drug}`); setDose(''); setReason(''); setMode('done'); setErr(''); onNext(next); }
    else onClose();
  };
  const voidMark = async () => { if (!me) { setErr('Выберите инициалы'); return; } await addEvent({ patientDayId: day.id, kind: 'rx', rowId: rx.id, slot: task.slot, time: new Date().toISOString(), value: null, status: 'void', authorInitials: me }); };
  return (
    <Sheet key={task.rowId + task.slot} title={`${rx.drug} · ${hourLabel(task.slot)}:00`} onClose={onClose}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 12 }}><Dot st={st} /><b style={{ fontSize: 17 }}>{STATE_LABEL[st] || 'не запланировано'}</b></div>
      <div className="info">{[rx.concentration && `${rx.concentration} ${rx.concUnit}`, rx.doseMgKg && `${rx.doseMgKg} мг/кг`, rx.route, rx.frequency].filter(Boolean).join(' · ') || 'Без деталей'}
        <div className="muted small">Назначил: {rx.prescribedBy} · вес дня: {weightKg ? `${String(weightKg).replace('.', ',')} кг` : 'не внесён'}</div></div>
      {closed && last ? <>
        <div className="info" style={{ marginTop: 10 }}>
          {last.status === 'done' ? <>Сделано в <b>{hhmm(last.time)}</b> · <b>{last.authorInitials}</b>{last.value ? <> · {String(last.value)}</> : null}</>
            : <>Пропущено · <b>{last.authorInitials}</b> · причина: <b>{last.reason}</b></>}
        </div>
        <NeedInitials />
        {err && <div className="err">{err}</div>}
        <div className="actions"><button className="btn danger" disabled={!me} onClick={voidMark}>Отменить отметку</button></div>
      </> : <>
        <div className="seg status" style={{ marginTop: 14 }}>
          <button className={mode === 'done' ? 'on ok' : ''} onClick={() => setMode('done')}>✓ Сделано</button>
          <button className={mode === 'skipped' ? 'on skip' : ''} onClick={() => setMode('skipped')}>– Пропущено</button>
        </div>
        <div className="fields" style={{ marginTop: 12 }}>
          {mode === 'done' ? <>
            <Field label="Время, ЧЧ:ММ" value={time} inputMode="numeric" onChange={x => { setTime(normTime(x)); setErr(''); }} />
            <Field label="Факт. доза / объём (обязательно)" value={dose} onChange={x => { setDose(x); setErr(''); }} placeholder="напр. 0,47 мл" />
          </> : <Field label="Причина (обязательно)" value={reason} onChange={x => { setReason(x); setErr(''); }} wide autoFocus />}
        </div>
        <NeedInitials />
        {mode === 'done' && !dose.trim() && <div className="muted small" style={{ marginTop: 8 }}>Укажите фактическую дозу или объём</div>}
        {err && <div className="err">{err}</div>}
        <MeLine />
        <div className="actions"><button className={`btn ${mode === 'done' ? 'ok' : 'skip'}`} disabled={!me || (mode === 'done' && !dose.trim())} onClick={confirm}>Подтвердить</button></div>
      </>}
      {toast && <Toast text={toast} onDone={() => setToast('')} />}
    </Sheet>
  );
}

export function LabSheet({ day, slot, events, onClose }: { day: PatientDay; slot: number; events: MarkEvent[]; onClose: () => void }) {
  const [me] = useInitials();
  const cur = events.filter(e => e.kind === 'lab' && e.slot === slot).sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
  const [v, setV] = useState(cur && cur.status !== 'void' ? String(cur.value ?? '') : '');
  const save = async () => { await addEvent({ patientDayId: day.id, kind: 'lab', rowId: 'labs', slot, time: new Date().toISOString(), value: v.trim(), status: v.trim() ? 'done' : 'void', authorInitials: me }); onClose(); };
  return (
    <Sheet title={`Анализы · ${hourLabel(slot)}:00`} onClose={onClose}>
      <NeedInitials />
      <Field label="Что взято / результат" value={v} onChange={setV} autoFocus />
      <MeLine />
      <div className="actions"><button className="btn pri" disabled={!me} onClick={save}>Сохранить</button></div>
    </Sheet>
  );
}

const BLOCKS = {
  infusion: { title: 'Инфузия', fields: [['solution', 'Раствор'], ['rate', 'Скорость'], ['additives', 'Добавки']] },
  diet: { title: 'Диета', fields: [['diet', 'Диета'], ['dailyVolume', 'Сут. объём'], ['feedings', 'Кол-во кормлений'], ['portion', 'Порция'], ['percentRer', '% от сут. N'], ['water', 'Вода']] },
} as const;
export function BlockSheet({ day, block, onClose }: { day: PatientDay; block: 'infusion' | 'diet'; onClose: () => void }) {
  const [me] = useInitials(); const cfg = BLOCKS[block];
  const [f, setF] = useState<Record<string, string>>({ ...day[block] });
  const save = async () => { await updateWithLog(db.days, cfg.title.toLowerCase(), day.id, day, { [block]: f } as Partial<PatientDay>, me); onClose(); };
  return (
    <Sheet title={cfg.title} onClose={onClose}>
      <NeedInitials />
      <div className="fields">{cfg.fields.map(([k, l], i) => <Field key={k} label={l} value={f[k] ?? ''} onChange={v => setF({ ...f, [k]: v })} wide={i === 0} />)}</div>
      {block === 'infusion' && <div className="muted small" style={{ marginTop: 8 }}>Отрезки старт–стоп и баланс жидкости — этап 3.</div>}
      <MeLine />
      <div className="actions"><button className="btn pri" disabled={!me} onClick={save}>Сохранить</button></div>
    </Sheet>
  );
}
