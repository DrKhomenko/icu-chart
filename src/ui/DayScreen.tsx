import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { db, getDefaultWindow, livePhotos, type MarkEvent, type PatientDay, type Photo, type Prescription } from '../db/db';
import { catheterDay, hhmm, hourLabel, isNightSlot, isThirdHour, minutesIntoDay, ruDate, SLOTS, slotIndexOf } from '../core/day';
import { crtShort, mucosaColor, parseMucosa, rxParts, showPm, type Mucosa, type RxLike } from '../core/lists';
import { monSlots, rxSlots, stateOf, type Task } from '../core/compute';
import { MON_ROWS } from '../core/rows';
import { severityLabel, severityOf } from '../core/severity';
import { groupLabel, groupOf } from '../core/norms';
import type { CellState } from '../core/state';
import type { MonValue } from '../core/carry';
import { useNow, useRefList } from './common';
import { PhotoSheet } from './PhotoSheet';
import { FreqSheet, HeaderSheet, LabSheet, MarkSheet, QuickEntry, RxSheet, BlockSheet, WeightSheet } from './sheets';

export type Open =
  | { t: 'header' } | { t: 'weight' } | { t: 'freq'; rowId: string } | { t: 'rx'; rx?: Prescription }
  | { t: 'quick'; slot: number } | { t: 'mark'; task: Task } | { t: 'lab'; slot: number } | { t: 'infusion' } | { t: 'diet' }
  | { t: 'photo'; scope: 'patient' | 'row'; slot?: number; caption?: string } | null;

/** mon — замер: просрочка только красным контуром, без заливки и «!». Красная заливка с «!» — только у назначений. */
export function Dot({ st, small, mon }: { st: CellState; small?: boolean; mon?: boolean }) {
  if (st === 'none') return null;
  const ch = st === 'done' ? '✓' : st === 'overdue' ? (mon ? '' : '!') : st === 'skipped' ? '–' : '';
  return <span className={`dot ${st} ${small ? 'sm' : ''} ${mon ? 'mon' : ''}`}>{small ? '' : ch}</span>;
}

export function showValue(v: MonValue | null, rowId = '', flags?: Record<string, 'up' | 'down'>): { main: string; sub?: string; oor: boolean } {
  const ar = (k: string) => (flags?.[k] === 'up' ? ' ↑' : flags?.[k] === 'down' ? ' ↓' : '');
  const oor = !!flags && Object.keys(flags).length > 0;
  if (v == null) return { main: '', oor: false };
  if (typeof v === 'string') return { main: v + ar(rowId), oor };
  return { main: `${v.sys}/${v.dia}${ar('sys') || ar('dia')}`, sub: v.map ? `(${v.map})${v.mapManual ? '*' : ''}${ar('map')}` : undefined, oor };
}

export function DayScreen({ dayId, onBack, topRight }: { dayId: string; onBack: () => void; topRight: ReactNode }) {
  const now = useNow();
  const data = useLiveQuery(async () => {
    const day = await db.days.get(dayId);
    if (!day) return null;
    const [patient, rxs, events, edits, photos] = await Promise.all([
      db.patients.get(day.patientId), db.prescriptions.where('patientDayId').equals(dayId).sortBy('createdAt'),
      db.events.where('patientDayId').equals(dayId).toArray(), db.edits.where('patientDayId').equals(dayId).reverse().sortBy('at'),
      db.photos.where('patientId').equals(day.patientId).toArray(),
    ]);
    return { day, patient, rxs, events, edits, photos: livePhotos(photos) };
  }, [dayId]);
  const [open, setOpen] = useState<Open>(null);
  const [showLog, setShowLog] = useState(false);
  const win = getDefaultWindow();
  if (data === undefined) return null;
  if (data === null) return <div className="main"><button className="back" onClick={onBack}>‹ Пациенты</button><div className="empty">Лист не найден</div></div>;
  const { day, patient, rxs, events, edits, photos } = data;
  const pPhoto = photos.filter(p => p.scope === 'patient').sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
  const weights = events.filter(e => e.kind === 'weight' && e.status !== 'void').sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const w = weights[0];
  const cDay = catheterDay(day.catheter.placedOn, day.date);
  const nowSlot = slotIndexOf(day.date, now);

  return (
    <>
      <div className="top">
        <button className="back" onClick={onBack}>‹ Пациенты</button>
        <h1>{patient?.name || 'Без клички'} <span className="muted" style={{ fontWeight: 500, fontSize: 17 }}>{patient?.species}</span></h1>
        {topRight}
      </div>
      <div className="main">
        <div className="card">
          <div className="head">
            <button className="ppic" onClick={() => setOpen({ t: 'photo', scope: 'patient' })} aria-label="Фото пациента">{pPhoto ? <img src={pPhoto.thumb} alt="Фото пациента" /> : <span>＋<br />фото</span>}</button>
            <div className="kv"><span>Дата</span><b>{ruDate(day.date)}</b></div>
            <div className="kv"><span>День стационара</span><b>{day.hospitalDay || '—'}</b></div>
            <div className="kv"><span>Статус</span><b>{day.status || '—'}</b></div>
            <div className="kv"><span>Тяжесть</span><b>{severityLabel(severityOf(day))}</b>
              {!w && <button className="pill amber" onClick={() => setOpen({ t: 'weight' })}>Нет веса на эти сутки</button>}</div>
            <div className="kv"><span>Группа норм</span><b>{groupLabel(groupOf(day, patient?.species))}</b></div>
            <div className="kv"><span>Код</span><b>{patient?.code || '—'}</b></div>
            <div className="kv"><span>Ответственный врач</span><b>{day.doctor || '—'}</b></div>
            <button className="kv" style={{ textAlign: 'left' }} onClick={() => setOpen({ t: 'weight' })}>
              <span>Вес дня, кг</span><b className="bigw">{w ? String(w.value).replace('.', ',') : '—'}</b>
              {w && <span>{`${new Date(w.time).toLocaleDateString('ru-RU', { day: '2-digit', month: '2-digit' })} ${hhmm(w.time)} · ${w.authorInitials}`}</span>}
            </button>
            <div className="kv"><span>Катетер</span><b>{[day.catheter.type, day.catheter.size].filter(Boolean).join(' ') || '—'}</b>
              {day.catheter.placedOn && <span>с {ruDate(day.catheter.placedOn)} · день {cDay ?? '—'}</span>}</div>
            <div className="kv wide"><span>Проблемы</span><b>{day.problems || '—'}</b></div>
            {day.attention && <div className="kv wide att"><span>Внимание</span><b>{day.attention}</b></div>}
          </div>
          <div style={{ marginTop: 10 }}><button className="link" onClick={() => setOpen({ t: 'header' })}>Изменить шапку</button></div>
        </div>

        <div className="h"><span>Сетка суток 12:00 → 11:00</span><span className="muted" style={{ textTransform: 'none', letterSpacing: 0 }}>Сейчас {hhmm(now)}</span></div>
        <Grid day={day} rxs={rxs} events={events} photos={photos} now={now} win={win} nowSlot={nowSlot} setOpen={setOpen} />
        <div className="legend">
          <span><Dot st="planned" small />запланировано</span><span><Dot st="due" small />пора</span><span><Dot st="overdue" />назначение просрочено</span><span><Dot st="overdue" mon />замер просрочен</span>
          <span><Dot st="done" small />сделано</span><span><Dot st="skipped" small />пропущено с причиной</span>
          <span>серым — перенесено с прошлого часа · * — МАД вручную · касание часа — ввод</span>
        </div>

        <div className="blocks">
          <button className="card" style={{ textAlign: 'left' }} onClick={() => setOpen({ t: 'infusion' })}>
            <div className="h" style={{ margin: '0 0 8px' }}><span>Инфузия</span><span className="link">Изменить</span></div>
            <div className="head"><div className="kv"><span>Раствор</span><b>{day.infusion.solution || '—'}</b></div>
              <div className="kv"><span>Скорость</span><b>{day.infusion.rate ? `${day.infusion.rate} ${day.infusion.rateUnit ?? ''}`.trim() : '—'}</b></div>
              <div className="kv wide"><span>Добавки</span><b>{day.infusion.additives || '—'}</b></div></div>
          </button>
          <button className="card" style={{ textAlign: 'left' }} onClick={() => setOpen({ t: 'diet' })}>
            <div className="h" style={{ margin: '0 0 8px' }}><span>Диета</span><span className="link">Изменить</span></div>
            <div className="head"><div className="kv wide"><span>Диета</span><b>{day.diet.diet || '—'}</b></div>
              <div className="kv"><span>Сут. объём</span><b>{day.diet.dailyVolume || '—'}</b></div>
              <div className="kv"><span>Кормлений</span><b>{day.diet.feedings || '—'}</b></div>
              <div className="kv"><span>Порция</span><b>{day.diet.portion || '—'}</b></div>
              <div className="kv"><span>% от сут. N</span><b>{day.diet.percentRer || '—'}</b></div>
              <div className="kv"><span>Вода</span><b>{day.diet.water || '—'}</b></div></div>
          </button>
        </div>

        <div className="h"><span>Журнал правок</span><button className="link" onClick={() => setShowLog(!showLog)}>{showLog ? 'Скрыть' : `Показать (${edits.length})`}</button></div>
        {showLog && <div className="card log">{edits.length === 0 ? <span className="muted">Правок нет</span> : edits.map(e =>
          <div key={e.id}><b>{hhmm(e.at)} {e.authorInitials}</b> · {e.entity}.{e.field}: <span className="muted">{e.oldValue || '∅'}</span> → {e.newValue || '∅'}</div>)}</div>}
      </div>
      <Sheets open={open} setOpen={setOpen} day={day} patient={patient} rxs={rxs} events={events} weightKg={w ? Number(w.value) : null} now={now} win={win} />
    </>
  );
}

function Grid({ day, rxs, events, photos, now, win, nowSlot, setOpen }: { day: PatientDay; rxs: Prescription[]; events: MarkEvent[]; photos: Photo[]; now: Date; win: number | null; nowSlot: number | null; setOpen: (o: Open) => void }) {
  const slots = useMemo(() => Array.from({ length: SLOTS }, (_, i) => i), []);
  const mins = minutesIntoDay(day.date, now);
  const monLatest = useMemo(() => {
    const m = new Map<string, MarkEvent>();
    for (const e of events) if (e.kind === 'mon' || e.kind === 'lab') {
      const k = `${e.kind}|${e.rowId}|${e.slot}`; const b = m.get(k);
      if (!b || e.createdAt > b.createdAt) m.set(k, e);
    }
    return m;
  }, [events]);
  const wrap = useRef<HTMLDivElement>(null);
  const scrolled = useRef(false);
  useEffect(() => {
    const el = wrap.current; if (!el || scrolled.current || mins == null) return;
    scrolled.current = true;
    const cw = parseFloat(getComputedStyle(el).getPropertyValue('--cw')) || 46;
    el.scrollLeft = Math.max(0, (mins / 60) * cw - el.clientWidth / 2);
  }, [mins]);
  const mucosa = useRefList('mucosa');
  const nc = (i: number, extra = '') => `gc ${isNightSlot(i) ? 'nt' : ''} ${isThirdHour(i) ? 'g3' : ''} ${extra}`;
  const rowPhotos = photos.filter(p => p.scope === 'row');
  const captions = [...new Map(rowPhotos.sort((a, b) => a.createdAt.localeCompare(b.createdAt)).map(p => [p.caption.toLowerCase(), p.caption])).values()];
  const freqText = (id: string) => { const f = day.rowFreq[id]; return f?.everyH ? `каждые ${f.everyH} ч с ${f.fromHour}:00` : 'кратность не задана'; };
  const freqShort = (id: string) => { const f = day.rowFreq[id]; return f?.everyH ? ` · ${f.everyH} ч` : ''; };
  return (
    <div className="gridwrap" ref={wrap}>
      <div className="grid">
        {mins != null && <div className="now" style={{ left: `calc(var(--lw) + var(--cw) * ${mins / 60})` }} />}
        <div className="gr hr"><div className="gl" />
          {slots.map(i => <button key={i} className={nc(i, nowSlot === i ? 'cur' : '')} onClick={() => setOpen({ t: 'quick', slot: i })}>{hourLabel(i)}</button>)}</div>
        <div className="gr sec"><div className="gl">Мониторинг</div>{slots.map(i => <div key={i} className={nc(i)} style={{ minHeight: 34 }} />)}</div>
        {MON_ROWS.map(r => (
          <div className="gr" key={r.id}>
            <button className="gl" onClick={() => setOpen({ t: 'freq', rowId: r.id })}><span className="n full">{r.label}</span><span className="s full">{freqText(r.id)}</span><span className="n short">{r.short}{freqShort(r.id)}</span></button>
            {slots.map(i => {
              const e = monLatest.get(`mon|${r.id}|${i}`);
              const val = e && e.status !== 'void' ? showValue(e.value, r.id, e.flags) : null;
              const planned = monSlots(day, r.id).includes(i);
              const st = planned && !val ? stateOf({ kind: 'mon', rowId: r.id, slot: i }, day, rxs, events, now, win) : 'none';
              return (
                <button key={i} className={nc(i, `${e?.carried ? 'carried' : ''} ${r.kind === 'text' ? 'txt' : ''} ${r.kind === 'bp' ? 'bp' : ''} ${val?.oor ? 'oor' : ''}`)} onClick={() => setOpen({ t: 'quick', slot: i })} aria-label={`${r.label} ${hourLabel(i)}`}>
                  {val ? (r.id === 'mucosa' ? <MucosaCell v={e!.value} list={mucosa} /> : <>{r.kind === 'pm' ? showPm(val.main) : val.main}{val.sub && <span className="sub">{val.sub}</span>}</>) : <Dot st={st} small={st === 'planned'} mon />}
                </button>
              );
            })}
          </div>
        ))}
        <div className="gr sec"><div className="gl" style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>Назначения<button className="add" style={{ fontSize: 22, lineHeight: 1, padding: '0 6px' }} aria-label="Добавить назначение" onClick={() => setOpen({ t: 'rx' })}>+</button></div>{slots.map(i => <div key={i} className={nc(i)} style={{ minHeight: 34 }} />)}</div>
        {rxs.length === 0 && <div className="gr"><button className="gl" onClick={() => setOpen({ t: 'rx' })}><span className="n add">+ Назначение</span></button>{slots.map(i => <div key={i} className={nc(i)} />)}</div>}
        {rxs.map(rx => (
          <div className="gr" key={rx.id}>
            <button className={`gl ${rx.cancelledAt ? 'cx' : ''}`} onClick={() => setOpen({ t: 'rx', rx })}>
              <span className="n">{rx.drug}</span>
              <span className="s rxl"><RxLine rx={rx} /></span>
            </button>
            {(rx.freqKind === 'prn' || rx.freqKind === 'cri') && <div className="bandlab"><span className={rx.freqKind === 'cri' ? 'cri' : ''}>{rx.freqKind === 'cri' ? 'CRI — см. инфузию' : 'по требованию'}</span></div>}
            {slots.map(i => {
              const planned = rxSlots(rx, day.date).includes(i);
              const kindx = rx.freqKind;
              const t: Task = { kind: 'rx', rowId: rx.id, slot: i };
              const st = stateOf(t, day, rxs, events, now, win);
              const m = st === 'done' || st === 'skipped' ? events.filter(e => e.kind === 'rx' && e.rowId === rx.id && e.slot === i).sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0] : null;
              return (
                <button key={i} className={nc(i, kindx === 'cri' ? 'criband' : '')} disabled={kindx === 'cri' || (kindx !== 'prn' && !planned && st === 'none')} onClick={() => setOpen({ t: 'mark', task: t })} aria-label={`${rx.drug} ${hourLabel(i)}`}>
                  <Dot st={st} />
                  {m && <span className="sub">{m.authorInitials}</span>}
                  {m && st === 'done' && <span className="sub">{hhmm(m.time)}</span>}
                </button>
              );
            })}
          </div>
        ))}
        <div className="gr"><div className="gl"><span className="n">Анализы</span><span className="s">касание часа — запись</span></div>
          {slots.map(i => { const e = monLatest.get(`lab|labs|${i}`); return <button key={i} className={nc(i, 'txt')} onClick={() => setOpen({ t: 'lab', slot: i })}>{e && e.status !== 'void' ? String(e.value ?? '') : ''}</button>; })}</div>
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
  );
}

function Sheets(p: { open: Open; setOpen: (o: Open) => void; day: PatientDay; patient: import('../db/db').Patient | undefined; rxs: Prescription[]; events: MarkEvent[]; weightKg: number | null; now: Date; win: number | null }) {
  const { open, setOpen } = p; const close = () => setOpen(null);
  if (!open) return null;
  switch (open.t) {
    case 'header': return <HeaderSheet day={p.day} patient={p.patient} onClose={close} />;
    case 'weight': return <WeightSheet day={p.day} onClose={close} />;
    case 'freq': return <FreqSheet day={p.day} rowId={open.rowId} onClose={close} />;
    case 'rx': return <RxSheet day={p.day} rx={open.rx} species={p.patient?.species} onClose={close} />;
    case 'quick': return <QuickEntry key={open.slot} species={p.patient?.species} day={p.day} slot={open.slot} events={p.events} onClose={close} onSlot={s => setOpen({ t: 'quick', slot: s })} />;
    case 'mark': return <MarkSheet day={p.day} task={open.task} rxs={p.rxs} events={p.events} weightKg={p.weightKg} now={p.now} win={p.win} onClose={close} onNext={t => setOpen({ t: 'mark', task: t })} />;
    case 'lab': return <LabSheet day={p.day} slot={open.slot} events={p.events} onClose={close} />;
    case 'infusion': return <BlockSheet day={p.day} block="infusion" weightKg={p.weightKg} onClose={close} />;
    case 'diet': return <BlockSheet day={p.day} block="diet" weightKg={p.weightKg} onClose={close} />;
    case 'photo': return <PhotoSheet key={`${open.scope}${open.slot ?? ''}${open.caption ?? ''}`} day={p.day} patient={p.patient} scope={open.scope} slot={open.slot} caption={open.caption} nowSlot={slotIndexOf(p.day.date, p.now)} onClose={close} />;
  }
}

export function RxLine({ rx }: { rx: RxLike }) {
  return <>{rxParts(rx).map((p, i) => <span key={i}>{i > 0 ? ' · ' : null}{p.kind === 'nodose' ? <span className="pill amber">нет дозы</span> : p.text}</span>)}</>;
}

function MucosaCell({ v, list }: { v: MonValue | null; list: readonly Mucosa[] }) {
  const m = parseMucosa(typeof v === 'string' ? v : '');
  const c = mucosaColor(list, m.mucosa);
  return <>
    {m.mucosa && (c ? <i className="swd" style={{ background: c }} title={m.mucosa} /> : <span className="mtxt">{m.mucosa.slice(0, 5)}</span>)}
    {m.crt && <span className="sub crtc">{crtShort(m.crt)}</span>}
  </>;
}
