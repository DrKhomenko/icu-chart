import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { addEvent, latestNorms, type MarkEvent, type PatientDay } from '../db/db';
import { CRT_OPTIONS, formatMucosa, isPmNo, isPmYes, parseMucosa, PM_NO, PM_YES, showPm } from '../core/lists';
import { flagsFor, groupOf } from '../core/norms';
import { hourLabel, slotIndexOf } from '../core/day';
import { MON_ROW_BY_ID } from '../core/rows';
import { isEmptyValue, type MonValue } from '../core/carry';
import { calcMap, makeBp } from '../core/vitals';
import { eventSummary, scoreAssessment, type ScaleAssessment } from '../core/scales';
import { answersForVoiceTotal, checkFieldsLabel, parseVoice, voiceScaleDef, voiceScalesForSpecies, VOICE_ROWS, type VoiceResult, type VoiceScale } from '../core/voice';
import { Field, Sheet, useInitials, useRefList } from './common';
import { MeLine, NeedInitials } from './sheets';
import { speechAvailable, startSpeech, type SpeechHandle } from './speech';

type Step = 'input' | 'review';
const PM_IDS = ['stool', 'urine', 'vomit', 'appetite'];
const hm = (d: Date) => `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
const scaleKey = (i: number) => `scale:${i}`;
const shortScale = (id: string) => id.includes('canine') ? 'CSU, собаки' : id.includes('csu_feline') ? 'CSU, кошки' : id.includes('grimace') ? 'FGS' : id.includes('glasgow') ? 'mGCS' : id;

/** Рендер фразы с подсветкой кусков, из которых взяты поля (зелёным) и сомнительных (янтарным). */
function Phrase({ r, bad }: { r: VoiceResult; bad: Set<string> }) {
  const marks = [
    ...r.fields.flatMap(f => f.spans.map(s => ({ s, bad: bad.has(f.id) }))),
    ...r.scales.flatMap((f, i) => f.spans.map(s => ({ s, bad: bad.has(scaleKey(i)) }))),
  ].sort((a, b) => a.s[0] - b.s[0]);
  const parts: ReactNode[] = []; let pos = 0;
  for (const m of marks) {
    if (m.s[0] < pos) continue;
    if (m.s[0] > pos) parts.push(r.phrase.slice(pos, m.s[0]));
    parts.push(<mark key={m.s[0]} className={m.bad ? 'vmark bad' : 'vmark'}>{r.phrase.slice(m.s[0], m.s[1])}</mark>);
    pos = m.s[1];
  }
  if (pos < r.phrase.length) parts.push(r.phrase.slice(pos));
  return <div className="vphrase">{parts}</div>;
}

function assessmentOf(s: VoiceScale): ScaleAssessment | null {
  const def = s.scaleId ? voiceScaleDef(s.scaleId) : undefined;
  if (!def || s.total == null) return null;
  if (def.scoring_mode === 'single_row_select' || def.scoring_mode === 'single_select') return scoreAssessment(def, s.answers);
  return { scaleId: def.id, total: s.total, totalMax: def.totalMax, answers: {} };
}

/** Голосовой ввод осмотра / переоценки: речь → поля → сверка → «Подтвердить». Прошлые значения не переносятся, ничего не пишется без подтверждения. */
export function VoiceSheet({ day, slot, events, species, onClose, onBack }: { day: PatientDay; slot: number; events: MarkEvent[]; species?: string; onClose: () => void; onBack: () => void }) {
  const [me] = useInitials();
  const norms = useLiveQuery(() => latestNorms(), []);
  const mucosaList = useRefList('mucosa'); const stoolL = useRefList('stool'); const vomitL = useRefList('vomit'); const mentalL = useRefList('mental');
  const lists = useMemo(() => ({ mucosa: mucosaList.map(m => m.name), stool: stoolL, vomit: vomitL, mental: mentalL }), [mucosaList, stoolL, vomitL, mentalL]);
  const [step, setStep] = useState<Step>('input');
  const [text, setText] = useState(''); const [interim, setInterim] = useState('');
  const [listening, setListening] = useState(false); const [err, setErr] = useState('');
  const sp = useRef<SpeechHandle | null>(null); const base = useRef('');
  const canSpeech = useMemo(() => speechAvailable(), []);
  const [res, setRes] = useState<VoiceResult | null>(null);
  const [vals, setVals] = useState<Record<string, MonValue>>({});
  const [scales, setScales] = useState<VoiceScale[]>([]);
  const [dropped, setDropped] = useState<Set<number>>(new Set());
  const [touched, setTouched] = useState<Set<string>>(new Set());
  const [opened, setOpened] = useState<Set<string>>(new Set());
  const [note, setNote] = useState('');
  const [saving, setSaving] = useState(false);
  const firstDoubt = useRef<HTMLElement | null>(null);
  useEffect(() => () => sp.current?.stop(), []);

  const toggleMic = () => {
    if (listening) { sp.current?.stop(); return; }
    setErr(''); base.current = text.trim() ? text.trim() + ' ' : '';
    sp.current = startSpeech({
      onText: (fin, itm) => { setText((base.current + fin).trimEnd()); setInterim(itm); },
      onEnd: () => { setListening(false); setInterim(''); },
      onError: m => { if (m) setErr(m); setListening(false); },
    });
    setListening(!!sp.current);
  };
  const analyze = () => {
    sp.current?.stop();
    const r = parseVoice(text, lists, species);
    const v: Record<string, MonValue> = {}; for (const f of r.fields) v[f.id] = f.value;
    setRes(r); setVals(v); setScales(r.scales); setDropped(new Set()); setTouched(new Set()); setOpened(new Set()); setNote(r.note); setErr(''); setStep('review');
  };

  const current = useMemo(() => {
    const c: Record<string, MarkEvent> = {};
    for (const e of events) if (e.kind === 'mon' && e.slot === slot && (!c[e.rowId] || e.createdAt > c[e.rowId].createdAt)) c[e.rowId] = e;
    return c;
  }, [events, slot]);

  const setVal = (id: string, v: MonValue) => { setVals({ ...vals, [id]: v }); const t = new Set(touched); t.add(id); setTouched(t); };
  const touch = (id: string) => { const t = new Set(touched); t.add(id); setTouched(t); };
  const scaleDoubt = (s: VoiceScale, i: number) => {
    if (dropped.has(i)) return false;
    if (!s.scaleId) return true;
    return !!s.uncertain && !touched.has(scaleKey(i));
  };
  const doubtful = [
    ...(res?.fields ?? []).filter(f => f.uncertain && !touched.has(f.id)).map(f => f.id),
    ...scales.map((s, i) => scaleDoubt(s, i) ? scaleKey(i) : '').filter(Boolean),
  ];
  const toSave = VOICE_ROWS.filter(id => !isEmptyValue(vals[id]));
  const scalesToSave = scales.filter((s, i) => !dropped.has(i) && !!s.scaleId && s.total != null && (() => {
    const d = voiceScaleDef(s.scaleId); return d && Number.isInteger(s.total) && s.total >= d.totalMin && s.total <= d.totalMax;
  })());
  const unparsedToNote = (txt: string) => setNote(n => (n.trim() ? `${n.trim()}; ${txt}` : txt));
  const nowSlot = slotIndexOf(day.date, new Date());
  const canConfirm = !!me && !saving && doubtful.length === 0 && (toSave.length + scalesToSave.length) > 0;

  const patchScale = (i: number, patch: Partial<VoiceScale>, doTouch = true) => {
    setScales(scales.map((s, k) => {
      if (k !== i) return s;
      const n = { ...s, ...patch };
      const def = n.scaleId ? voiceScaleDef(n.scaleId) : undefined;
      if (def && n.total != null) {
        n.totalMax = def.totalMax;
        n.answers = answersForVoiceTotal(def, n.total);
        n.label = def.name_ru;
        const range = !Number.isInteger(n.total) ? 'ожидается целый балл' : (n.total < def.totalMin || n.total > def.totalMax ? `балл ${n.total} вне диапазона шкалы (${def.totalMin}–${def.totalMax})` : undefined);
        n.uncertain = range;
      }
      return n;
    }));
    if (doTouch) touch(scaleKey(i));
  };

  const confirm = async () => {
    if (!canConfirm) return;
    setSaving(true);
    try {
      const at = new Date(); const group = groupOf(day, species);
      for (const id of toSave) {
        const value = vals[id]; const flags = norms && group ? flagsFor(id, value, norms.data, group) : {};
        await addEvent({ patientDayId: day.id, kind: 'mon', rowId: id, slot, time: at.toISOString(), value, status: 'done', authorInitials: me,
          ...(note.trim() ? { note: note.trim() } : {}), ...(norms && group ? { normsVersionId: norms.id, flags } : {}) });
      }
      for (const s of scalesToSave) {
        const def = voiceScaleDef(s.scaleId)!;
        const a = assessmentOf(s);
        if (!a || a.total == null) continue;
        await addEvent({ patientDayId: day.id, kind: 'scale', rowId: def.id, slot, time: at.toISOString(), value: eventSummary(def, a, species), status: 'done', authorInitials: me, scale: a });
      }
      onClose();
    } catch (e) { setErr(e instanceof Error ? e.message : 'Не удалось записать'); setSaving(false); }
  };

  const editor = (id: string) => {
    const row = MON_ROW_BY_ID[id]; const v = vals[id]; const sv = typeof v === 'string' ? v : '';
    if (id === 'bp') {
      const bp = (typeof v === 'object' && v) ? v : { sys: '', dia: '', map: '', mapManual: false };
      const upd = (k: 'sys' | 'dia' | 'map', x: string) => { const n = { ...bp, [k]: x }; setVal(id, makeBp(n.sys, n.dia, k === 'map' ? x : (bp.mapManual ? bp.map : ''))); };
      const auto = calcMap(bp.sys, bp.dia);
      return <div className="bp3">
        <Field label="САД" value={bp.sys} inputMode="numeric" onChange={x => upd('sys', x)} />
        <Field label="ДАД" value={bp.dia} inputMode="numeric" onChange={x => upd('dia', x)} />
        <Field label={bp.mapManual ? 'МАД (названо)' : 'МАД авто'} value={bp.mapManual ? bp.map : ''} inputMode="numeric" placeholder={auto != null ? String(auto) : ''} onChange={x => upd('map', x)} />
      </div>;
    }
    if (id === 'mucosa') {
      const m = parseMucosa(sv); const setM = (mu: string, crt: string) => setVal(id, formatMucosa(mu, crt));
      return <div>
        <div className="swgrid">{mucosaList.map(x => <button key={x.name} className={`swb ${m.mucosa === x.name ? 'on' : ''}`} onClick={() => setM(m.mucosa === x.name ? '' : x.name, m.crt)}><i style={{ background: x.color }} />{x.name}</button>)}</div>
        <div className="crt" style={{ marginTop: 10 }}>{CRT_OPTIONS.map(c => <button key={c} className={m.crt === c ? 'on' : ''} onClick={() => setM(m.mucosa, m.crt === c ? '' : c)}>{c}</button>)}</div>
      </div>;
    }
    const opts = id === 'stool' ? stoolL : id === 'vomit' ? vomitL : id === 'mental' ? mentalL : [];
    if (PM_IDS.includes(id) || (id === 'mental' && opts.length)) {
      return <div className="seg">
        {PM_IDS.includes(id) && <>
          <button className={isPmYes(sv) ? 'on' : ''} onClick={() => setVal(id, isPmYes(sv) ? '' : PM_YES)}>{PM_YES}</button>
          <button className={isPmNo(sv) ? 'on' : ''} onClick={() => setVal(id, isPmNo(sv) ? '' : PM_NO)}>{PM_NO}</button>
        </>}
        {opts.map(x => <button key={x} className={sv === x ? 'on' : ''} onClick={() => setVal(id, sv === x ? '' : x)}>{x}</button>)}
        {sv && !isPmYes(sv) && !isPmNo(sv) && !opts.includes(sv) && <span className="muted small">Сейчас: {showPm(sv)}</span>}
      </div>;
    }
    return <Field label={row.unit || row.label} value={sv} inputMode={row.kind === 'num' ? (row.decimal ? 'decimal' : 'numeric') : 'text'} onChange={x => setVal(id, x)} />;
  };

  firstDoubt.current = null;
  const bindDoubt = (el: HTMLDivElement | null, doubt: boolean) => { if (el && doubt && !firstDoubt.current) firstDoubt.current = el; };
  const scrollFirst = () => firstDoubt.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  const bad = new Set(doubtful);
  const pickable = voiceScalesForSpecies(species);

  return (
    <Sheet title={`Надиктовать · ${hourLabel(slot)}:00`} onClose={onClose} right={<button className="link" onClick={onBack}>К полям</button>}>
      <NeedInitials />
      {step === 'input' && <>
        <div className="muted small" style={{ marginBottom: 10 }}>
          Назовите показатели: «пульс сто сорок восемь, дыхание сорок, температура тридцать восемь и пять, слизистые бледные, СНК три секунды, боль по CSU 2». Распознаются строки листа и баллы шкал CSU, FGS и mGCS; что не названо — останется пустым. Прошлые значения не подставляются.
        </div>
        {canSpeech && <div className="actions" style={{ marginTop: 0 }}>
          <button className={`btn ${listening ? 'danger' : 'pri'}`} onClick={toggleMic}>{listening ? '■ Остановить' : '🎙 Говорить'}</button>
        </div>}
        {listening && <div className="vlive"><span className="vdot" /> Слушаю…{interim && <span> {interim}</span>}</div>}
        <div className="field w" style={{ marginTop: 12 }}>
          <label>{canSpeech ? 'Распознанный текст (можно поправить)' : 'Текст осмотра'}</label>
          <textarea rows={5} value={text} onChange={e => setText(e.target.value)} placeholder="Нажмите микрофон на клавиатуре iPad и диктуйте сюда или вставьте текст" style={{ fontSize: 18 }} />
        </div>
        {!canSpeech && <div className="muted small" style={{ marginTop: 8 }}>В этом браузере нет встроенного распознавания. Нажмите микрофон на клавиатуре iPad (нужна включённая «Диктовка») или вставьте текст.</div>}
        {err && <div className="err">{err}</div>}
        <div className="actions"><button className="btn ok" disabled={!text.trim() || listening} onClick={analyze}>Разобрать</button></div>
      </>}
      {step === 'review' && res && <>
        <div className="info" style={{ marginBottom: 10 }}>Сверьте с тем, что вы сказали. В лист ничего не записано, пока вы не нажмёте «Подтвердить». Янтарные поля нужно проверить.</div>
        <div className="muted small" style={{ margin: '0 2px 4px' }}>Распознанная фраза</div>
        <Phrase r={res} bad={bad} />
        {nowSlot !== slot && <div className="info" style={{ marginTop: 10 }}>Запись пойдёт в клетку {hourLabel(slot)}:00, время записи — сейчас ({hm(new Date())}).</div>}
        <div className="vrows">
          {VOICE_ROWS.map(id => {
            const row = MON_ROW_BY_ID[id]; const f = res.fields.find(x => x.id === id);
            const cur = current[id] && current[id].status !== 'void' && !current[id].carried ? current[id].value : null;
            const curTxt = cur == null ? '' : typeof cur === 'string' ? showPm(cur) : `${cur.sys}/${cur.dia}`;
            if (!f && !opened.has(id)) return (
              <div key={id} className="vrow empty">
                <div className="vh"><b>{row.label}</b><span className="vtag">не прозвучало</span>
                  <button className="link" style={{ marginLeft: 'auto', minHeight: 0 }} onClick={() => setOpened(new Set(opened).add(id))}>Ввести</button></div>
              </div>);
            const doubt = !!f?.uncertain && !touched.has(id);
            return (
              <div key={id} className={`vrow ${doubt ? 'doubt' : ''} ${f ? '' : 'empty'}`} ref={el => bindDoubt(el, doubt)}>
                <div className="vh"><b>{row.label}</b>{row.unit && <small className="muted">{row.unit}</small>}
                  {f ? <span className="vsrc">из: «{f.source}»</span> : <span className="vtag">не прозвучало</span>}</div>
                {f?.uncertain && <div className={doubt ? 'vwhy' : 'muted small'}>{doubt ? '⚠ ' : '✓ проверено · '}{f.uncertain}</div>}
                {editor(id)}
                {doubt && <div className="actions" style={{ marginTop: 8 }}>
                  <button className="btn sec" disabled={isEmptyValue(vals[id])} onClick={() => touch(id)}>Верно</button>
                  <button className="btn sec" onClick={() => setVal(id, '')}>Не записывать</button>
                </div>}
                {curTxt && <div className="muted small" style={{ marginTop: 6 }}>В этом часу уже записано: {curTxt}. Новая запись будет последней.</div>}
              </div>);
          })}
          {scales.map((s, i) => {
            if (dropped.has(i)) return null;
            const doubt = scaleDoubt(s, i);
            const def = s.scaleId ? voiceScaleDef(s.scaleId) : undefined;
            return (
              <div key={scaleKey(i)} className={`vrow ${doubt ? 'doubt' : ''}`} ref={el => bindDoubt(el, doubt)}>
                <div className="vh"><b>{s.label}</b>{def && <small className="muted">{def.totalMin}–{def.totalMax}</small>}
                  <span className="vsrc">из: «{s.source}»</span></div>
                {s.uncertain && <div className={doubt ? 'vwhy' : 'muted small'}>{doubt ? '⚠ ' : '✓ проверено · '}{s.uncertain}</div>}
                {(!s.scaleId || pickable.length > 0) && !def && (
                  <div className="seg" style={{ marginBottom: 8 }}>
                    {pickable.map(sc => <button key={sc.id} onClick={() => patchScale(i, { scaleId: sc.id, uncertain: undefined }, true)}>{shortScale(sc.id)}</button>)}
                  </div>
                )}
                <Field label="Балл" value={s.total == null ? '' : String(s.total)} inputMode="numeric" onChange={x => {
                  const n = Number(x.trim().replace(',', '.'));
                  patchScale(i, { total: x.trim() === '' || !isFinite(n) ? null : n });
                }} />
                {doubt && <div className="actions" style={{ marginTop: 8 }}>
                  <button className="btn sec" disabled={!s.scaleId || s.total == null} onClick={() => touch(scaleKey(i))}>Верно</button>
                  <button className="btn sec" onClick={() => setDropped(new Set(dropped).add(i))}>Не записывать</button>
                </div>}
              </div>);
          })}
        </div>
        {res.unparsed.length > 0 && <div className="vrow unp">
          <div className="vh"><b>Не разобрано</b></div>
          {res.unparsed.map((u, i) => <div key={i} className="vun"><span>«{u.text}»</span><button className="link" style={{ minHeight: 0 }} onClick={() => unparsedToNote(u.text)}>В заметку</button></div>)}
          <div className="muted small" style={{ marginTop: 6 }}>Эти слова не попали ни в одно поле. В лист пойдёт только то, что вы добавите в заметку.</div>
        </div>}
        <div className="fields" style={{ marginTop: 10 }}><Field label="Заметка к этому часу" value={note} onChange={setNote} wide /></div>
        {err && <div className="err">{err}</div>}
        <MeLine />
        <div className="actions vactions">
          <button className="btn ok" disabled={!canConfirm} onClick={confirm}>Подтвердить{toSave.length + scalesToSave.length ? ` (${toSave.length + scalesToSave.length})` : ''}</button>
          {doubtful.length > 0 && <button type="button" className="vcheck" onClick={scrollFirst}>{checkFieldsLabel(doubtful.length)}</button>}
          <button className="btn sec" onClick={() => setStep('input')}>Назад к тексту</button>
        </div>
        {!toSave.length && !scalesToSave.length && <div className="muted small" style={{ marginTop: 8 }}>Нет ни одного значения для записи.</div>}
      </>}
    </Sheet>
  );
}
