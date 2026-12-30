import { useMemo } from 'react';
import type { InfEvent, MarkEvent, PatientDay, Prescription } from '../db/db';
import { buildSummary } from '../core/summary';
import { isProcedure } from '../core/procedures';
import type { Drug } from '../core/reference';
import type { Freq } from '../core/freq';
import type { CellState } from '../core/state';
import type { Open } from './DayScreen';

function stateText(state: CellState, time: string, actual?: string): string {
  if (state === 'done') return '✓ ' + (actual || time);
  if (state === 'skipped') return '– ' + time + ' пропущено';
  if (state === 'overdue') return '⏱ ' + time;
  return time;
}

export function DaySummary({ day, rxs, events, infEvents, drugs, freqs, weightKg, now, win, locked, feedBan, setOpen }: {
  day: PatientDay; rxs: Prescription[]; events: MarkEvent[]; infEvents: InfEvent[]; drugs: Drug[]; freqs: Freq[];
  weightKg: number | null; now: Date; win: number | null; locked: boolean; feedBan: string; setOpen: (o: Open) => void;
}) {
  const s = useMemo(() => buildSummary({ day, rxs, events, infEvents, drugs, freqs, weightKg, now, win }), [day, rxs, events, infEvents, drugs, freqs, weightKg, now, win]);
  const drugMeds = s.meds.filter(m => !isProcedure(m.rx));
  const procMeds = s.meds.filter(m => isProcedure(m.rx));
  return (
    <div className="card summary" id="day-summary">
      {(day.allergies?.trim() || day.attention?.trim() || feedBan) && <div className="sum-row">
        {day.allergies?.trim() && <div><b>Аллергии:</b> {day.allergies}</div>}
        {day.attention?.trim() && <div><b>Внимание:</b> {day.attention}</div>}
        {feedBan && <div><b>{feedBan}</b></div>}
      </div>}
      <h2>Назначения</h2>
      {drugMeds.length === 0 && <div className="sum-row muted">—</div>}
      {drugMeds.map(m => (
        <div className="sum-row" key={m.rx.id}>
          <div className="sum-line">
            <button type="button" className="sum-name" disabled={locked} onClick={() => setOpen({ t: 'rx', rx: m.rx })}>{m.rx.drug}</button>
            <span>{[m.dose, m.rx.route, m.frequency].filter(Boolean).join(' · ')}</span>
            {m.rx.ownerSupply && <span className="pill own">Свой</span>}
            {m.rx.awaitingDoctorConfirm && <span className="pill amber">Ждёт врача</span>}
            {m.checkFrequency && <span className="pill amber">проверь кратность · справочник: {m.refPerDay} р/сут</span>}
          </div>
          {m.slots.length > 0 && <div className="sum-slots">{m.slots.map(x => (
            <button type="button" key={x.slot} className={'sum-slot ' + x.state} disabled={locked}
              aria-label={m.rx.drug + ' ' + x.time}
              onClick={() => setOpen({ t: 'mark', task: { kind: 'rx', rowId: m.rx.id, slot: x.slot } })}>
              {x.future ? '⚠ ' + x.future : stateText(x.state, x.time, x.actual)}
            </button>
          ))}</div>}
        </div>
      ))}
      {procMeds.length > 0 && <>
        <h2>Манипуляции</h2>
        {procMeds.map(m => (
          <div className="sum-row" key={m.rx.id}>
            <div className="sum-line">
              <button type="button" className="sum-name" disabled={locked} onClick={() => setOpen({ t: 'proc', rx: m.rx })}>{m.rx.drug}</button>
              <span>{[m.dose, m.frequency].filter(Boolean).join(' · ')}</span>
            </div>
            {m.slots.length > 0 && <div className="sum-slots">{m.slots.map(x => (
              <button type="button" key={x.slot} className={'sum-slot ' + x.state} disabled={locked}
                aria-label={m.rx.drug + ' ' + x.time}
                onClick={() => setOpen({ t: 'mark', task: { kind: 'rx', rowId: m.rx.id, slot: x.slot } })}>
                {x.future ? '⚠ ' + x.future : stateText(x.state, x.time, x.actual)}
              </button>
            ))}</div>}
          </div>
        ))}
      </>}
      <h2>Инфузии</h2>
      {s.infusions.length === 0 && <div className="sum-row muted">—</div>}
      {s.infusions.map((v, i) => (
        <div className="sum-row sum-line" key={v.id || 'legacy' + i}>
          {v.id ? <button type="button" className="sum-name" onClick={() => setOpen({ t: 'inf', infusionId: v.id })}>{v.solution}</button> : <b>{v.solution}</b>}
          <span>{[v.additives, v.text, v.status === 'active' && v.start ? 'с ' + v.start : ''].filter(Boolean).join(' · ')}</span>
        </div>
      ))}
      <h2>Анализы и заборы крови</h2>
      {s.labs.length === 0 && <div className="sum-row muted">—</div>}
      {s.labs.map(l => (
        <div className="sum-row" key={l.key}>
          <button type="button" className="sum-lab" disabled={locked} onClick={() => setOpen(l.orderId ? { t: 'order', id: l.orderId } : { t: 'lab', slot: l.slot })}>
            <span className={l.state === 'overdue' ? 'sum-late' : ''}>{l.state === 'done' ? '✓ ' + l.time : l.state === 'overdue' ? '⏱ ' + l.time : l.time}</span>
            <span>{l.label}{l.state === 'done' && l.actual && l.actual !== l.time ? ' · выполнено ' + l.actual : ''}{l.state === 'skipped' ? ' · не выполнено' : ''}</span>
          </button>
        </div>
      ))}
      <h2>Последние показатели</h2>
      <div className="sum-vitals">
        {s.vitals.map(v => <div key={v.id}><span className="muted">{v.label}</span><b>{v.value}</b>{v.time && <span className="muted">{v.time}</span>}</div>)}
      </div>
    </div>
  );
}
