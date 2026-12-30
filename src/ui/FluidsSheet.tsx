import { clockIso, clockNow } from '../core/clock';
// Мастер жидкостной терапии листа ОРИТ: Оценка ОЦК → Дегидратация → Расчёт → Инфузия → Контроль.
// Источник: AAHA 2024 Fluid Therapy Guidelines. В лист попадает только то, что врач сохранил кнопкой.
import { useEffect, useMemo, useState } from 'react';
import type { MarkEvent, Patient, PatientDay } from '../db/db';
import { addFluidStep, assignFluidInfusion } from '../db/fluids';
import { clinicClock, hhmm } from '../core/day';
import { fromLocalInput, toLocalInput } from '../core/timeinput';
import {
  BOLUS_MINUTES, BOLUS_TEXT, CAT_COMPENSATORY_NOTE, CAT_OVERLOAD_NOTE, DEHYD_ESTIMATE_NOTE, DEHYD_HINTS, DEHYD_LEVELS, FORMULA_LABEL, FORMULA_NOTE,
  MONITOR_PARAMS, PERFUSION_ENDPOINTS, PERF_LABEL, SHOCK_TABLE, STAGE_LABEL, STAGE_ORDER, T1_HYPERVOLEMIA_HINT, T1_HYPOVOLEMIA,
  bolusRangeMl, buildFluidPlans, deficitMl, fluidPlan, fluidReminders, fluidStepLines, fmt, lastOf, maintenanceMlDay, speciesOf, suggestStage,
  type BccData, type BolusAcceptData, type BolusData, type CalcData, type ControlData, type DehydData, type FluidPlan, type FluidSpecies,
  type InfusionAssignData, type MaintFormula, type PerfData, type PerfResult, type ReassessData, type ShockStage,
} from '../core/fluids';
import { Field, Sheet, useInitials, useSaveGuard } from './common';
import { MeLine, NeedInitials } from './sheets';

const STEPS = ['Оценка ОЦК', 'Дегидратация', 'Расчёт', 'Инфузия', 'Контроль'];
const num = (s: string): number | null => { const v = Number(s.replace(',', '.').trim()); return s.trim() && isFinite(v) ? v : null; };
const fmtDT = (iso: string) => { const d = new Date(iso); return String(clinicClock(d).getDate()).padStart(2, '0') + '.' + String(clinicClock(d).getMonth() + 1).padStart(2, '0') + ' ' + hhmm(d); };
const fkey = (sp: FluidSpecies) => 'icu.fluid.formula.' + sp;
const lastFormula = (sp: FluidSpecies): MaintFormula | null => { try { const v = localStorage.getItem(fkey(sp)); return v === 'a' || v === 'b' || v === 'c' ? v : null; } catch { return null; } };

export function planForDay(events: readonly MarkEvent[], dayId: string): FluidPlan | null {
  return buildFluidPlans(events.filter(e => e.kind === 'fluid' && e.patientDayId === dayId))[0] ?? null;
}

type SaveFn = (op: Parameters<typeof addFluidStep>[2], data: Parameters<typeof addFluidStep>[3]) => Promise<boolean>;

export function FluidsSheet({ day, patient, events, weightKg, locked, initialStep, onClose }: {
  day: PatientDay; patient: Patient | undefined; events: MarkEvent[]; weightKg: number | null; locked: boolean; initialStep?: number; onClose: () => void;
}) {
  const [me] = useInitials();
  const plan = useMemo(() => planForDay(events, day.id), [events, day.id]);
  const planId = plan?.id ?? 'fluid:' + day.id;
  const spAuto = speciesOf(patient?.species, day.normGroup);
  const [spPick, setSpPick] = useState<FluidSpecies | null>(null);
  const sp = spAuto ?? spPick;
  const [step, setStep] = useState(initialStep ?? 0);
  const [err, setErr] = useState('');
  const [recheck, setRecheck] = useState<'bcc' | 'dehyd' | null>(null);
  const save: SaveFn = async (op, data) => {
    if (!me) { setErr('Сначала выберите, кто отмечает'); return false; }
    try { await addFluidStep(day, planId, op, data, me); setErr(''); return true; } catch (x) { setErr((x as Error).message); return false; }
  };
  const bcc = lastOf<BccData>(plan, 'bcc');
  const dehyd = lastOf<DehydData>(plan, 'dehyd');

  return (
    <Sheet title="Жидкостная терапия" onClose={onClose} wide>
      <div className="muted small" style={{ marginBottom: 8 }}>AAHA 2024 Fluid Therapy Guidelines (JAAHA 60:131–163){weightKg ? ' · вес дня ' + fmt(weightKg, 2) + ' кг' : ' · нет веса на эти сутки'}</div>
      <div className="actions flsteps" style={{ marginTop: 0, marginBottom: 12 }}>
        {STEPS.map((s, i) => <button key={s} type="button" className={'btn sm ' + (step === i ? 'pri' : 'sec')} onClick={() => { setStep(i); setErr(''); }}>{i}. {s}</button>)}
      </div>
      {!sp && <div className="info">Вид не указан. Для расчётов выберите вид: <div className="seg" style={{ marginTop: 6 }}>
        <button className={spPick === 'dog' ? 'on' : ''} onClick={() => setSpPick('dog')}>собака</button><button className={spPick === 'cat' ? 'on' : ''} onClick={() => setSpPick('cat')}>кошка</button></div></div>}
      {locked && <div className="info">Карта закрыта — записи не добавляются.</div>}
      {!locked && <NeedInitials />}
      {sp && step === 0 && <BccStep sp={sp} plan={plan} weightKg={weightKg} me={me} locked={locked} save={save} recheck={recheck === 'bcc'} setRecheck={v => setRecheck(v ? 'bcc' : null)} goDehyd={() => setStep(1)} setErr={setErr} />}
      {sp && step === 1 && <DehydStep plan={plan} me={me} locked={locked} save={save} recheck={recheck === 'dehyd'} setRecheck={v => setRecheck(v ? 'dehyd' : null)} next={() => setStep(2)} setErr={setErr} />}
      {sp && step === 2 && <CalcStep sp={sp} plan={plan} weightKg={weightKg} locked={locked} save={save} next={() => setStep(3)} setErr={setErr} bcc={bcc?.data ?? null} dehyd={dehyd?.data ?? null} />}
      {sp && step === 3 && <InfusionStep day={day} planId={planId} plan={plan} me={me} locked={locked} next={() => setStep(4)} setErr={setErr} />}
      {sp && step === 4 && <ControlStep plan={plan} me={me} locked={locked} save={save} setErr={setErr} recheckBcc={() => { setRecheck('bcc'); setStep(0); }} recheckDehyd={() => { setRecheck('dehyd'); setStep(1); }} />}
      {err && <div className="err">{err}</div>}
      {plan && plan.steps.length > 0 && <details style={{ marginTop: 16 }}><summary className="muted">Записи плана ({plan.steps.length})</summary>
        <div className="fllog">{plan.steps.flatMap(s => fluidStepLines(s).map((l, i) => <div key={s.id + i}>{l}</div>))}</div></details>}
    </Sheet>
  );
}

// ───────── Шаг 0 ─────────
function BccStep({ sp, plan, weightKg, me, locked, save, recheck, setRecheck, goDehyd, setErr }: {
  sp: FluidSpecies; plan: FluidPlan | null; weightKg: number | null; me: string; locked: boolean; save: SaveFn; recheck: boolean; setRecheck: (v: boolean) => void; goDehyd: () => void; setErr: (s: string) => void;
}) {
  const [saving, guard] = useSaveGuard();
  const bcc = lastOf<BccData>(plan, 'bcc');
  const [picks, setPicks] = useState<Record<string, ShockStage[]>>({});
  const [t1, setT1] = useState<string[]>([]);
  const [stage, setStage] = useState<ShockStage | 'none' | ''>('');
  const sug = suggestStage(sp, picks);
  const showForm = !bcc || recheck;
  const confirm = async () => {
    if (!stage) { setErr('Выберите стадию или «признаков гиповолемии нет»'); return; }
    const now = clockIso();
    if (await save('bcc', { species: sp, weightKg, picks, t1, suggested: sug.stage, confirmed: stage, confirmedBy: me, confirmedAt: now, recheck } satisfies BccData)) { setRecheck(false); setPicks({}); setT1([]); setStage(''); }
  };
  return <div>
    <div className="h" style={{ margin: '0 0 8px' }}><span>Признаки по стадиям гиповолемического шока · {sp === 'dog' ? 'собака' : 'кошка'}</span></div>
    {bcc && !recheck && <div className="info">Сохранено {fmtDT(bcc.data.confirmedAt)} · {bcc.data.confirmedBy}: <b>{bcc.data.confirmed === 'none' ? 'признаков гиповолемии нет' : 'стадия — ' + STAGE_LABEL[bcc.data.confirmed]}</b></div>}
    {showForm && !locked && <>
      <div className="muted small">Отметьте ячейки табл. 2 (с. 136), которые совпадают с пациентом. Программа подскажет стадию, решение за врачом.</div>
      <div className="flparams">{SHOCK_TABLE[sp].map(p => {
        const groups: { text: string; stages: ShockStage[] }[] = [];
        for (const s of STAGE_ORDER) { const t = p.cells[s]; if (!t) continue; const g = groups.find(x => x.text === t); if (g) g.stages.push(s); else groups.push({ text: t, stages: [s] }); }
        if (!groups.length) return null;
        return <div key={p.id} className="flparam"><div className="muted small">{p.label}</div><div className="seg">{groups.map(g => {
          const on = g.stages.some(s => (picks[p.id] ?? []).includes(s));
          return <button key={g.text} type="button" className={on ? 'on' : ''} onClick={() => setPicks(pp => { const cur = pp[p.id] ?? []; const any = g.stages.some(s => cur.includes(s)); return { ...pp, [p.id]: any ? cur.filter(s => !g.stages.includes(s)) : [...cur.filter(s => !g.stages.includes(s)), ...g.stages] }; })}>{g.text}</button>;
        })}</div></div>;
      })}</div>
      {sp === 'cat' && <div className="muted small">{CAT_COMPENSATORY_NOTE}</div>}
      <div className="muted small" style={{ marginTop: 10 }}>Дополнительно, табл. 1 (с. 136), признаки гиповолемии:</div>
      <div className="flhints">{T1_HYPOVOLEMIA.map(h => <label key={h.criteria} className="check flcheck"><input type="checkbox" checked={t1.includes(h.criteria)} onChange={() => setT1(x => x.includes(h.criteria) ? x.filter(y => y !== h.criteria) : [...x, h.criteria])} /><span><b>{h.criteria}:</b> {h.text}</span></label>)}</div>
      <div className="muted small" style={{ marginTop: 6 }}>{T1_HYPERVOLEMIA_HINT}</div>

      <div className={'flsug ' + (stage ? '' : 'amber')} style={{ marginTop: 12 }}>
        <div>Программа предлагает: <b>{sug.stage ? STAGE_LABEL[sug.stage] : sug.tie ? 'неоднозначно — выберите сами' : 'нет отметок'}</b></div>
        <div className="muted small">Стадия подтверждается врачом{stage ? '' : ' · проверьте и подтвердите'}</div>
        <div className="seg" style={{ marginTop: 8 }}>
          {STAGE_ORDER.map(s => <button key={s} type="button" className={stage === s ? 'on' : ''} onClick={() => setStage(s)}>{STAGE_LABEL[s]}</button>)}
          <button type="button" className={stage === 'none' ? 'on' : ''} onClick={() => setStage('none')}>признаков гиповолемии нет</button>
        </div>
      </div>
      <MeLine />
      <div className="actions"><button className="btn pri" disabled={!me || !stage || saving} onClick={guard(confirm)}>Сохранить оценку ОЦК</button>
        {recheck && <button className="btn sec" onClick={() => setRecheck(false)}>Отмена</button>}</div>
    </>}
    {bcc && !recheck && !locked && <div className="actions"><button className="btn sec" onClick={() => setRecheck(true)}>Повторить оценку ОЦК</button></div>}
    {bcc && !recheck && bcc.data.confirmed !== 'none' && <BolusBlock sp={sp} plan={plan} weightKg={weightKg} me={me} locked={locked} save={save} goDehyd={goDehyd} setErr={setErr} />}
    {bcc && !recheck && bcc.data.confirmed === 'none' && <div className="actions"><button className="btn sec" onClick={goDehyd}>Далее: дегидратация →</button></div>}
  </div>;
}

function BolusBlock({ sp, plan, weightKg, me, locked, save, goDehyd, setErr }: { sp: FluidSpecies; plan: FluidPlan | null; weightKg: number | null; me: string; locked: boolean; save: SaveFn; goDehyd: () => void; setErr: (s: string) => void }) {
  const [saving, guard] = useSaveGuard();
  const accept = lastOf<BolusAcceptData>(plan, 'bolusAccept');
  const boluses = plan?.steps.filter(s => s.op === 'bolus') ?? [];
  const lastBolus = boluses[boluses.length - 1];
  const perf = lastBolus ? plan!.steps.filter(s => s.op === 'perf' && (s.data as PerfData).bolusId === lastBolus.id).pop() : undefined;
  const range = bolusRangeMl(sp, weightKg);
  const [bSolution, setBSolution] = useState('');
  const [bMl, setBMl] = useState('');
  const [bMin, setBMin] = useState(String(BOLUS_MINUTES));
  const [bStart, setBStart] = useState(() => toLocalInput(clockNow()));
  const [perfRes, setPerfRes] = useState<PerfResult | ''>('');
  const [perfNote, setPerfNote] = useState('');
  const repeat = !!perf && (perf.data as PerfData).result !== 'normal';
  const doAccept = async () => {
    if (!range || !weightKg) { setErr('Нужен вес дня'); return; }
    await save('bolusAccept', { species: sp, weightKg, rangeMl: range, acceptedBy: me, acceptedAt: clockIso() } satisfies BolusAcceptData);
  };
  const doBolus = async () => {
    const ml = num(bMl), mi = num(bMin), st = fromLocalInput(bStart);
    if (!bSolution.trim()) { setErr('Укажите раствор'); return; }
    if (!ml || ml <= 0) { setErr('Укажите объём болюса, мл'); return; }
    if (!mi || mi <= 0) { setErr('Укажите длительность, мин'); return; }
    if (!st) { setErr('Укажите время начала'); return; }
    if (await save('bolus', { solution: bSolution.trim(), ml, minutes: mi, startAt: st.toISOString(), by: me, repeat: boluses.length > 0, rangeMl: range } satisfies BolusData)) setBMl('');
  };
  const doPerf = async () => {
    if (!perfRes || !lastBolus) { setErr('Выберите результат переоценки'); return; }
    if (await save('perf', { result: perfRes, note: perfNote.trim(), by: me, at: clockIso(), bolusId: lastBolus.id } satisfies PerfData)) { setPerfRes(''); setPerfNote(''); }
  };
  const bolusForm = !locked && <div className="info" style={{ marginTop: 10 }}>
    <div className="fields">
      <Field label="Раствор" value={bSolution} onChange={setBSolution} wide />
      <Field label={range ? 'Объём, мл (рекомендация ' + fmt(range[0]) + '–' + fmt(range[1]) + ')' : 'Объём, мл'} value={bMl} inputMode="decimal" className="big" onChange={v => setBMl(v.replace(/[^\d.,]/g, ''))} />
      <Field label="Длительность, мин" value={bMin} inputMode="numeric" onChange={v => setBMin(v.replace(/\D/g, ''))} />
      <Field label="Время начала" type="datetime-local" value={bStart} onChange={setBStart} wide />
    </div>
    <MeLine />
    <div className="actions"><button className="btn pri" disabled={!me || saving} onClick={guard(doBolus)}>Записать болюс</button></div>
  </div>;
  return <div style={{ marginTop: 14 }}>
    <div className="h" style={{ margin: '0 0 8px' }}><span>Болюс</span></div>
    {!accept && <div className="flsug amber">
      <div>Рекомендация: изотонический кристаллоид <b>{BOLUS_TEXT[sp]}</b> за {BOLUS_MINUTES} мин{range ? <> = <b>{fmt(range[0])}–{fmt(range[1])} мл</b></> : ' · нужен вес дня'}</div>
      <div className="muted small">AAHA 2024, табл. 9, с. 142 · затем оценить перфузию, при необходимости повторить · проверьте и примите</div>
      {sp === 'cat' && <div className="muted small" style={{ marginTop: 4 }}>{CAT_OVERLOAD_NOTE}</div>}
      {!locked && <div className="actions"><button className="btn pri" disabled={!me || !range || saving} onClick={guard(doAccept)}>Принять</button><button className="btn sec" onClick={goDehyd}>Болюс не нужен → дегидратация</button></div>}
    </div>}
    {accept && <div className="muted small">Рекомендация принята {fmtDT(accept.data.acceptedAt)} · {accept.data.acceptedBy}: {fmt(accept.data.rangeMl[0])}–{fmt(accept.data.rangeMl[1])} мл (табл. 9, с. 142)</div>}
    {accept && sp === 'cat' && <div className="muted small">{CAT_OVERLOAD_NOTE}</div>}
    {boluses.map(b => { const d = b.data as BolusData; return <div key={b.id} className="segrow" style={{ marginTop: 6 }}><b>{d.repeat ? 'Повторный болюс' : 'Болюс'}: {d.solution}, {fmt(d.ml)} мл за {d.minutes} мин</b><small className="muted">начало {fmtDT(d.startAt)} · {d.by} · окончание {hhmm(new Date(new Date(d.startAt).getTime() + d.minutes * 60000))}</small></div>; })}
    {accept && !lastBolus && bolusForm}
    {lastBolus && !perf && !locked && <div className="info" style={{ marginTop: 10 }}>
      <b>Переоценка перфузии после болюса</b>
      <div className="muted small">Конечные точки: {PERFUSION_ENDPOINTS}. Оценивать по окончании болюса (AAHA 2024, табл. 7, с. 140).</div>
      <div className="seg" style={{ marginTop: 8 }}>
        <button type="button" className={perfRes === 'normal' ? 'on' : ''} onClick={() => setPerfRes('normal')}>нормализовалось</button>
        <button type="button" className={perfRes === 'improved' ? 'on' : ''} onClick={() => setPerfRes('improved')}>лучше, но не норма</button>
        <button type="button" className={perfRes === 'notImproved' ? 'on' : ''} onClick={() => setPerfRes('notImproved')}>без улучшения</button>
      </div>
      <div className="fields" style={{ marginTop: 8 }}><Field label="Заметка (необязательно)" value={perfNote} onChange={setPerfNote} wide /></div>
      <MeLine />
      <div className="actions"><button className="btn pri" disabled={!me || !perfRes || saving} onClick={guard(doPerf)}>Сохранить переоценку</button></div>
    </div>}
    {perf && <div className="info" style={{ marginTop: 10 }}>Перфузия после болюса: <b>{PERF_LABEL[(perf.data as PerfData).result]}</b> · {fmtDT(perf.time)} · {perf.by}
      {(perf.data as PerfData).result === 'normal'
        ? <div className="actions"><button className="btn pri" onClick={goDehyd}>К шагу «Дегидратация» →</button></div>
        : <div className="muted small" style={{ marginTop: 4 }}>По гайду: повторить болюс того же или меньшего объёма и снова переоценить (табл. 7, с. 140).</div>}
    </div>}
    {repeat && !locked && bolusForm}
  </div>;
}

// ───────── Шаг 1 ─────────
function DehydStep({ plan, me, locked, save, recheck, setRecheck, next, setErr }: { plan: FluidPlan | null; me: string; locked: boolean; save: SaveFn; recheck: boolean; setRecheck: (v: boolean) => void; next: () => void; setErr: (s: string) => void }) {
  const [saving, guard] = useSaveGuard();
  const saved = lastOf<DehydData>(plan, 'dehyd');
  const [checked, setChecked] = useState<string[]>([]);
  const [pct, setPct] = useState('');
  const suggested = checked.length ? DEHYD_LEVELS.filter(l => checked.includes(l.id)).map(l => l.label).join(' / ') : null;
  const showForm = (!saved || recheck) && !locked;
  const confirm = async () => {
    const v = num(pct);
    if (v == null || v < 0) { setErr('Укажите % дегидратации'); return; }
    if (await save('dehyd', { checked, suggested, pct: v, pctLabel: fmt(v) + '%', confirmedBy: me, confirmedAt: clockIso(), recheck } satisfies DehydData)) { setRecheck(false); setChecked([]); setPct(''); }
  };
  return <div>
    <div className="muted small">Оценка интерстициальной дегидратации по осмотру, табл. 3, с. 137 · {DEHYD_ESTIMATE_NOTE}.</div>
    {saved && !recheck && <div className="info" style={{ marginTop: 8 }}>Подтверждено {fmtDT(saved.data.confirmedAt)} · {saved.data.confirmedBy}: <b>{saved.data.pctLabel}</b></div>}
    {showForm && <>
      <div className="flhints" style={{ marginTop: 8 }}>{DEHYD_LEVELS.map(l => <label key={l.id} className="check flcheck"><input type="checkbox" checked={checked.includes(l.id)} onChange={() => setChecked(c => c.includes(l.id) ? c.filter(x => x !== l.id) : [...c, l.id])} /><span><b>{l.label}</b> — {l.signs.join(', ')}</span></label>)}</div>
      {DEHYD_HINTS.map(h => <div key={h} className="muted small">· {h}</div>)}
      <div className="flsug amber" style={{ marginTop: 10 }}>
        <div>Предложено по отмеченному: <b>{suggested ?? '—'}</b></div>
        <div className="fields" style={{ marginTop: 6 }}><Field label="% дегидратации (подтверждает врач)" value={pct} inputMode="decimal" className="big" onChange={v => setPct(v.replace(/[^\d.,]/g, ''))} /></div>
        <div className="muted small">Впишите итоговый % и подтвердите · проверьте и примите</div>
      </div>
      <MeLine />
      <div className="actions"><button className="btn pri" disabled={!me || num(pct) == null || saving} onClick={guard(confirm)}>Подтвердить %</button>{recheck && <button className="btn sec" onClick={() => setRecheck(false)}>Отмена</button>}</div>
    </>}
    {saved && !recheck && <div className="actions">{!locked && <button className="btn sec" onClick={() => setRecheck(true)}>Повторить оценку</button>}<button className="btn sec" onClick={next}>Далее: расчёт →</button></div>}
  </div>;
}

// ───────── Шаг 2 ─────────
function CalcStep({ sp, plan, weightKg, locked, save, next, setErr, bcc, dehyd }: { sp: FluidSpecies; plan: FluidPlan | null; weightKg: number | null; locked: boolean; save: SaveFn; next: () => void; setErr: (s: string) => void; bcc: BccData | null; dehyd: DehydData | null }) {
  const [saving, guard] = useSaveGuard();
  const saved = lastOf<CalcData>(plan, 'calc');
  const [hours, setHours] = useState<12 | 24 | null>(null);
  const [losses, setLosses] = useState('');
  const [lossH, setLossH] = useState('');
  const [formula, setFormula] = useState<MaintFormula | null>(null);
  const [ped, setPed] = useState(false);
  const remembered = lastFormula(sp);
  const pct = dehyd?.pct ?? null;
  const boluses = plan?.steps.filter(s => s.op === 'bolus') ?? [];
  const lossMl = num(losses) ?? 0;
  const lossHours = num(lossH) ?? hours ?? 0;
  const maint = formula && weightKg ? maintenanceMlDay(sp, weightKg, formula, ped) : null;
  const res = weightKg && pct != null && hours && maint != null ? fluidPlan({ weightKg, dehydPct: pct, rehydHours: hours, lossesMl: lossMl, lossesHours: lossHours, maintMlDay: maint }) : null;
  const doSave = async () => {
    if (!res || !weightKg || pct == null || !hours || !formula || maint == null) { setErr('Нужны вес, подтверждённый % дегидратации, срок восполнения и формула'); return; }
    if (lossMl > 0 && !(lossHours > 0)) { setErr('Укажите, за сколько часов учитывать потери'); return; }
    try { localStorage.setItem(fkey(sp), formula); } catch { /* нет хранилища */ }
    if (await save('calc', { weightKg, dehydPct: pct, rehydHours: hours, lossesMl: lossMl, lossesHours: lossMl > 0 ? lossHours : hours, species: sp, formula, formulaLabel: FORMULA_LABEL[sp][formula] + (ped ? (sp === 'dog' ? ' × 3' : ' × 2,5') : ''), pediatric: ped, maintMlDay: maint, result: res, by: '', at: clockIso() } satisfies CalcData)) next();
  };
  return <div>
    <div className="flrow"><span>1. Ресусцитация</span><b>{bcc ? (bcc.confirmed === 'none' ? 'признаков гиповолемии нет' : 'стадия — ' + STAGE_LABEL[bcc.confirmed]) : 'оценка ОЦК не сохранена'}{boluses.length ? ' · болюсов: ' + boluses.length : ''}</b></div>
    <div className="flrow"><span>2. Регидратация</span><b>{weightKg && pct != null ? 'дефицит = ' + fmt(weightKg, 2) + ' кг × ' + fmt(pct) + '% = ' + fmt(deficitMl(weightKg, pct)) + ' мл' : 'нужны вес дня и подтверждённый % дегидратации'}</b></div>
    <div className="seg" style={{ margin: '6px 0' }}><span className="muted small" style={{ alignSelf: 'center' }}>Восполнить за:</span>{([12, 24] as const).map(h => <button key={h} type="button" className={hours === h ? 'on' : ''} onClick={() => setHours(h)}>{h} ч</button>)}</div>
    <div className="fields">
      <Field label="Текущие потери, мл" value={losses} inputMode="decimal" onChange={v => setLosses(v.replace(/[^\d.,]/g, ''))} />
      <Field label={hours ? 'Потери за, ч (пусто — за ' + hours + ' ч)' : 'Потери за, ч'} value={lossH} inputMode="decimal" onChange={v => setLossH(v.replace(/[^\d.,]/g, ''))} />
    </div>
    <div className="flrow" style={{ marginTop: 10 }}><span>3. Поддержка за 24 ч</span><b>{remembered && !formula ? 'в прошлый раз: ' + FORMULA_LABEL[sp][remembered] : ''}</b></div>
    <div className="flforms">{(['a', 'b', 'c'] as MaintFormula[]).map(f => <button key={f} type="button" className={'flform ' + (formula === f ? 'on' : '')} onClick={() => setFormula(f)}>
      <span>{FORMULA_LABEL[sp][f]}</span><b>{weightKg ? fmt(maintenanceMlDay(sp, weightKg, f, ped)) + ' мл/сут' : '—'}</b></button>)}</div>
    <label className="check" style={{ marginTop: 8 }}><input type="checkbox" checked={ped} onChange={e => setPed(e.target.checked)} /><span>{sp === 'dog' ? 'щенок ×3' : 'котёнок ×2,5'}</span></label>
    <div className="muted small" style={{ marginTop: 4 }}>{FORMULA_NOTE} Табл. 9, с. 142.</div>
    <div className="info" style={{ marginTop: 12 }}>{res ? <>
      <div>Дефицит {fmt(res.deficitMl)} мл / {hours} ч = <b>{fmt(res.rehydMlH)} мл/ч</b></div>
      <div>Поддержка {fmt(maint)} мл / 24 ч = <b>{fmt(res.maintMlH)} мл/ч</b></div>
      <div>Потери {fmt(lossMl)} мл / {fmt(lossHours)} ч = <b>{fmt(res.lossesMlH)} мл/ч</b></div>
      <div style={{ fontSize: 26, marginTop: 6 }}>Итого <b>{fmt(res.totalMlH)} мл/ч</b></div>
    </> : <span className="muted">Итог появится, когда выбраны срок восполнения и формула{pct == null ? ', и подтверждён % дегидратации' : ''}{!weightKg ? ', и есть вес дня' : ''}.</span>}</div>
    {saved && <div className="muted small" style={{ marginTop: 6 }}>Сохранённый расчёт {fmtDT(saved.time)} · {saved.by}: {fmt(saved.data.result.totalMlH)} мл/ч</div>}
    {!locked && <><MeLine /><div className="actions"><button className="btn pri" disabled={!res || saving} onClick={guard(doSave)}>Сохранить расчёт</button></div></>}
  </div>;
}

// ───────── Шаг 3 ─────────
function InfusionStep({ day, planId, plan, me, locked, next, setErr }: { day: PatientDay; planId: string; plan: FluidPlan | null; me: string; locked: boolean; next: () => void; setErr: (s: string) => void }) {
  const [saving, guard] = useSaveGuard();
  const calc = lastOf<CalcData>(plan, 'calc');
  const assigned = plan?.steps.filter(s => s.op === 'infusion') ?? [];
  const calcMlH = calc ? Math.round(calc.data.result.totalMlH * 10) / 10 : null;
  const [solution, setSolution] = useState('');
  const [rate, setRate] = useState(calcMlH != null ? String(calcMlH).replace('.', ',') : '');
  const [start, setStart] = useState(() => toLocalInput(clockNow()));
  useEffect(() => { if (calcMlH != null && !rate) setRate(String(calcMlH).replace('.', ',')); }, [calcMlH]);
  const doAssign = async () => {
    const r = num(rate), st = fromLocalInput(start);
    if (!solution.trim()) { setErr('Укажите раствор'); return; }
    if (!r || r <= 0) { setErr('Укажите скорость, мл/ч'); return; }
    if (!st) { setErr('Укажите время старта'); return; }
    if (!me) { setErr('Сначала выберите, кто отмечает'); return; }
    try { await assignFluidInfusion(day, planId, { solution, rateMlH: r, calcMlH, startAt: st }, me); setErr(''); next(); } catch (x) { setErr((x as Error).message); }
  };
  return <div>
    <div className="info">{calcMlH != null ? <>Расчётная скорость: <b>{fmt(calcMlH)} мл/ч</b> ({fmtDT(calc!.time)} · {calc!.by})</> : 'Расчёт ещё не сохранён — скорость можно ввести вручную.'}</div>
    {assigned.map(a => { const d = a.data as InfusionAssignData; return <div key={a.id} className="segrow" style={{ marginTop: 6 }}><b>{d.solution}, {fmt(d.rateMlH)} мл/ч</b><small className="muted">старт {fmtDT(d.startAt)} · {d.by}</small></div>; })}
    {!locked && <>
      <div className="fields" style={{ marginTop: 10 }}>
        <Field label="Раствор" value={solution} onChange={setSolution} wide />
        <Field label="Скорость, мл/ч" value={rate} inputMode="decimal" className="big" onChange={v => setRate(v.replace(/[^\d.,]/g, ''))} />
        <Field label="Время старта" type="datetime-local" value={start} onChange={setStart} />
      </div>
      <div className="muted small" style={{ marginTop: 4 }}>Создаётся обычная инфузия листа ОРИТ.</div>
      <MeLine />
      <div className="actions"><button className="btn pri" disabled={!me || saving} onClick={guard(doAssign)}>Сохранить и назначить инфузию</button></div>
    </>}
  </div>;
}

// ───────── Шаг 4 ─────────
function ControlStep({ plan, me, locked, save, setErr, recheckBcc, recheckDehyd }: { plan: FluidPlan | null; me: string; locked: boolean; save: SaveFn; setErr: (s: string) => void; recheckBcc: () => void; recheckDehyd: () => void }) {
  const [saving, guard] = useSaveGuard();
  const control = lastOf<ControlData>(plan, 'control');
  const reassess = plan?.steps.filter(s => s.op === 'reassess') ?? [];
  const lastRe = reassess[reassess.length - 1]?.data as ReassessData | undefined;
  const dueIso = lastRe ? lastRe.nextDueAt : control?.data.dueAt ?? null;
  const [due, setDue] = useState('');
  const [params, setParams] = useState<Record<string, string>>({});
  const [note, setNote] = useState('');
  const [nextDue, setNextDue] = useState('');
  const saveDue = async () => { const d = fromLocalInput(due); if (!d) { setErr('Укажите время переоценки'); return; } await save('control', { dueAt: d.toISOString(), by: me, at: clockIso() } satisfies ControlData); };
  const saveRe = async () => {
    const n = nextDue ? fromLocalInput(nextDue) : null;
    if (nextDue && !n) { setErr('Проверьте время следующей переоценки'); return; }
    if (await save('reassess', { params, note: note.trim(), by: me, at: clockIso(), nextDueAt: n ? n.toISOString() : null } satisfies ReassessData)) { setParams({}); setNote(''); setNextDue(''); }
  };
  return <div>
    <div className={'flsug ' + (dueIso ? '' : 'amber')}>
      <div>{dueIso ? <>Переоценка жидкостного статуса: <b>{fmtDT(dueIso)}</b></> : 'Время переоценки не задано · проверьте и укажите'}</div>
      {!locked && <div className="fields" style={{ marginTop: 6 }}><Field label={dueIso ? 'Изменить время переоценки' : 'Время переоценки'} type="datetime-local" value={due} onChange={setDue} wide /></div>}
      {!locked && <div className="actions"><button className="btn pri" disabled={!me || !due || saving} onClick={guard(saveDue)}>Сохранить время переоценки</button></div>}
    </div>
    <div className="h" style={{ margin: '14px 0 6px' }}><span>Переоценка · показатели табл. 4, с. 137</span></div>
    <div className="fields">{MONITOR_PARAMS.map(p => <Field key={p.id} label={p.label} value={params[p.id] ?? ''} onChange={v => setParams(x => ({ ...x, [p.id]: v }))} />)}</div>
    <div className="fields" style={{ marginTop: 8 }}><Field label="Заметка (необязательно)" value={note} onChange={setNote} wide />
      <Field label="Следующая переоценка (необязательно)" type="datetime-local" value={nextDue} onChange={setNextDue} wide /></div>
    {!locked && <div className="actions"><button className="btn sec" onClick={recheckBcc}>Повторить оценку ОЦК</button><button className="btn sec" onClick={recheckDehyd}>Повторить оценку дегидратации</button></div>}
    {!locked && <><MeLine /><div className="actions"><button className="btn pri" disabled={!me || saving} onClick={guard(saveRe)}>Сохранить переоценку</button></div></>}
    {reassess.length > 0 && <div className="fllog" style={{ marginTop: 10 }}>{reassess.flatMap(s => fluidStepLines(s).map((l, i) => <div key={s.id + i}>{l}</div>))}</div>}
  </div>;
}

/** Карточка «Жидкостная терапия» на листе суток: последняя запись плана и напоминания (тёмно-синие, как просрочки). */
export function FluidsCard({ day, events, now, locked, setOpen }: { day: PatientDay; events: MarkEvent[]; now: Date; locked: boolean; setOpen: (o: { t: 'fluids'; step?: number }) => void }) {
  const plan = planForDay(events, day.id);
  const rem = fluidReminders(plan, now);
  const last = plan?.steps[plan.steps.length - 1];
  const dehyd = lastOf<DehydData>(plan, 'dehyd');
  const calc = lastOf<CalcData>(plan, 'calc');
  return (
    <div className="card" style={{ textAlign: 'left' }}>
      <div className="h" style={{ margin: '0 0 8px' }}><span>Жидкостная терапия</span><button className="link" onClick={() => setOpen({ t: 'fluids' })}>{plan ? 'Открыть' : locked ? 'Открыть' : '+ Начать'}</button></div>
      {!plan && <div className="muted">Оценка ОЦК → дегидратация → расчёт → инфузия → контроль · AAHA 2024</div>}
      {plan && <div className="muted small">
        {dehyd ? 'Дегидратация ' + dehyd.data.pctLabel + ' · ' : ''}{calc ? 'расчёт ' + fmt(calc.data.result.totalMlH) + ' мл/ч · ' : ''}{last ? 'последняя запись ' + hhmm(last.time) + ' · ' + last.by : ''}
      </div>}
      {rem.length > 0 && <div className="flrem">{rem.map(r => <button key={r.kind} type="button" onClick={() => setOpen({ t: 'fluids', step: r.kind === 'perf' ? 0 : 4 })}>⏱ {r.text} · с {hhmm(new Date(r.at))}</button>)}</div>}
    </div>
  );
}
