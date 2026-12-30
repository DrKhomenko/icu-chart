import { dayTime } from '../core/compute';
// Разовые назначения: меню часа, окно «Назначить», окно назначения (выполнить / не выполнено / отменить) и клетка сетки.
import { useState } from 'react';
import { ymd, clinicClock, hourLabel, slotStart } from '../core/day';
import type { CellState } from '../core/state';
import type { MarkEvent, PatientDay } from '../db/db';
import { cancelOrder, completeOrder, placeOrder, reopenOrder, skipOrder } from '../db/orders';
import { buildOrders, hm, liveOrders, orderCellText, orderState, orderTypeOf, ORDER_TYPES, type OrderOp, type OrderView } from '../core/orders';
import { Field, Sheet, useInitials, useSaveGuard } from './common';
import { MeLine, NeedInitials } from './sheets';

export const ORDER_STATE_LABEL: Record<CellState, string> = {
  none: '', planned: 'назначено', due: 'пора', overdue: 'просрочено', done: 'выполнено', skipped: 'не выполнено',
};
const upper = (s: string) => s ? s[0].toUpperCase() + s.slice(1) : s;
const OP_LABEL: Record<OrderOp, string> = { place: 'назначено', done: 'выполнено', notdone: 'не выполнено', cancel: 'назначение отменено', reopen: 'отметка снята' };
const URGENCY: Record<CellState, number> = { overdue: 0, due: 1, planned: 2, skipped: 3, done: 4, none: 5 };

function normTime(x: string): string { const d = x.replace(/\D/g, '').slice(0, 4); return d.length > 2 ? `${d.slice(0, d.length - 2)}:${d.slice(-2)}` : d; }
const dm = (d: Date) => `${String(clinicClock(d).getDate()).padStart(2, '0')}.${String(clinicClock(d).getMonth() + 1).padStart(2, '0')}`;
/** «14:05» или «14:05 · 26.11», если это не те же календарные сутки, что у назначенного времени. */
const stamp = (d: Date, ref: Date) => (ymd(d) === ymd(ref) ? hm(d) : `${hm(d)} · ${dm(d)}`);

/** Клетка сетки. Состояния различимы без цвета: пунктир / жирная рамка / «!» / обычная с инициалами / зачёркнуто. */
export function OrderCell({ o, st, more }: { o: OrderView; st: CellState; more?: number }) {
  const t = orderCellText(o, st);
  return (
    <span className={`oc ${st} ${st === 'done' && t.note ? 'off' : ''}`} title={`${orderTypeOf(o.type).label} · ${ORDER_STATE_LABEL[st]}`}>
      {st === 'overdue' && <b className="bang">⏱</b>}
      <span className="w">{t.main}</span>
      {t.sub ? <span className="s">{t.sub}</span> : null}
      {t.pencil ? <svg className="pen" viewBox="0 0 24 24" aria-label="заметка" role="img"><path d="M4 20l1-4L16 5l3 3L8 19z" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/><path d="M14 7l3 3" stroke="currentColor" stroke-width="2"/></svg> : null}
      {t.note ? <i className="n">{t.note}</i> : null}
      {more ? <b className="more">+{more}</b> : null}
    </span>
  );
}

/** Какое назначение показать в клетке часа/типа: самое срочное; остальные — «+N». */
export function pickForCell(list: OrderView[], now: Date, win: number | null): { o: OrderView; st: CellState; more: number } | null {
  if (!list.length) return null;
  const rated = list.map(o => ({ o, st: orderState(o, now, win) })).sort((a, b) => URGENCY[a.st] - URGENCY[b.st] || a.o.plannedAt.getTime() - b.o.plannedAt.getTime());
  return { ...rated[0], more: rated.length - 1 };
}

/** Тап по часу: две равные кнопки. «Внести» — как прежде, ввод показателей часа. */
export function HourMenu({ slot, events, now, win, onQuick, onOrder, onPain, onMind, onOpenOrder, onClose }: {
  slot: number; events: MarkEvent[]; now: Date; win: number | null;
  onQuick: () => void; onOrder: () => void; onPain: () => void; onMind: () => void; onOpenOrder: (id: string) => void; onClose: () => void;
}) {
  const here = liveOrders(events).filter(o => o.slot === slot);
  return (
    <Sheet title={`${hourLabel(slot)}:00`} onClose={onClose}>
      <div className="hourmenu">
        <button className="btn pri" onClick={onQuick}>Внести</button>
        <button className="btn sec" onClick={onOrder}>Назначить</button>
        <button className="btn sec" onClick={onPain}>Боль</button>
        <button className="btn sec" onClick={onMind}>Сознание</button>
      </div>
      {here.length > 0 && <div className="hmlist">
        <div className="muted small" style={{ marginBottom: 6 }}>Разовые на этот час</div>
        {here.map(o => { const st = orderState(o, now, win); return (
          <button key={o.id} className="orow" onClick={() => onOpenOrder(o.id)}>
            <span><b>{orderTypeOf(o.type).label}</b>{o.note ? <small className="muted"> · {o.note}</small> : null}</span>
            <span className={st === 'overdue' ? 'sum-late' : 'muted'}>{st === 'overdue' ? '⏱ ' : ''}{hm(o.plannedAt)} · {ORDER_STATE_LABEL[st]}</span>
          </button>); })}
      </div>}
    </Sheet>
  );
}

/** «Назначить»: что, время внутри часа, необязательный комментарий. */
export function OrderPlaceSheet({ day, slot, type, onClose }: { day: PatientDay; slot: number; type?: string; onClose: () => void }) {
  const [saving, guard] = useSaveGuard();
  const [me] = useInitials();
  const [t, setT] = useState(type ?? '');
  const [time, setTime] = useState(hm(slotStart(day.date, slot)));
  const [note, setNote] = useState('');
  const [err, setErr] = useState('');
  const save = async () => {
    try { await placeOrder(day, { slot, type: t, time, note, by: me }); onClose(); } catch (e) { setErr(e instanceof Error ? e.message : String(e)); }
  };
  return (
    <Sheet title={`Назначить · ${hourLabel(slot)}:00`} onClose={onClose}>
      <div className="hourmenu">
        {ORDER_TYPES.map(x => <button key={x.id} className={`btn ${t === x.id ? 'pri' : 'sec'}`} onClick={() => { setT(x.id); setErr(''); }}>{x.label}</button>)}
      </div>
      <div className="fields" style={{ marginTop: 12 }}>
        <Field label="Время, ЧЧ:ММ" value={time} inputMode="numeric" onChange={x => { setTime(normTime(x)); setErr(''); }} />
        <Field label="Комментарий (необязательно)" value={note} onChange={setNote} />
      </div>
      <NeedInitials />
      {err && <div className="err">{err}</div>}
      <MeLine />
      <div className="actions"><button className="btn pri" disabled={!me || !t || saving} onClick={guard(save)}>Назначить</button></div>
    </Sheet>
  );
}

/** Окно назначения: статус, аудит (кто и когда), отметка выполнения, «не выполнено» с заметкой, отмена. */
export function OrderSheet({ day, orderId, events, now, win, onOpen, onClose }: {
  day: PatientDay; orderId: string; events: MarkEvent[]; now: Date; win: number | null; onOpen: (id: string) => void; onClose: () => void;
}) {
  const [me] = useInitials();
  const all = buildOrders(events);
  const o = all.find(x => x.id === orderId);
  const [mode, setMode] = useState<'done' | 'skipped'>('done');
  const [time, setTime] = useState(hm(now));
  const [reason, setReason] = useState('');
  const [cancelling, setCancelling] = useState(false);
  const [cReason, setCReason] = useState('');
  const [err, setErr] = useState('');
  if (!o) return <Sheet title="Назначение" onClose={onClose}><div className="empty">Не найдено</div></Sheet>;
  const st = orderState(o, dayTime(day, now), win);
  const type = orderTypeOf(o.type);
  const siblings = all.filter(x => x.status !== 'cancelled' && x.slot === o.slot && x.type === o.type && x.id !== o.id);
  const run = async (f: () => Promise<unknown>) => { try { await f(); setErr(''); setCancelling(false); setReason(''); } catch (e) { setErr(e instanceof Error ? e.message : String(e)); } };
  const confirm = () => run(async () => {
    if (mode === 'done') await completeOrder(day, o, { time, by: me });
    else await skipOrder(day, o, { reason, by: me });
    onClose();
  });
  return (
    <Sheet title={`${type.label} · ${hourLabel(o.slot)}:00`} onClose={onClose}>
      {siblings.length > 0 && <div className="seg" style={{ marginBottom: 10 }}>
        {[o, ...siblings].map(x => <button key={x.id} className={x.id === o.id ? 'on' : ''} onClick={() => onOpen(x.id)}>{hm(x.plannedAt)}</button>)}
      </div>}
      <div style={{ marginBottom: 12 }}><b className={st === 'overdue' ? 'sum-late' : undefined} style={{ fontSize: 20 }}>{ORDER_STATE_LABEL[st] ? (st === 'overdue' ? '⏱ ' : '') + upper(ORDER_STATE_LABEL[st]) : 'Отменено'}</b></div>
      <div className="info">
        <div>Назначено на <b>{hm(o.plannedAt)}</b>{o.note ? <> · {o.note}</> : null}</div>
        <div className="muted small">Назначил: <b style={{ color: 'var(--txt)' }}>{o.orderedBy}</b> · {stamp(o.orderedAt, o.plannedAt)}</div>
        {o.status === 'done' && <div style={{ marginTop: 6 }}>Выполнил: <b>{o.doneBy}</b> в <b>{stamp(o.doneAt!, o.plannedAt)}</b></div>}
        {o.status === 'skipped' && <div style={{ marginTop: 6 }}>Не выполнено · <b>{o.closedBy}</b> · заметка: <b>{o.reason}</b></div>}
        {o.status === 'cancelled' && <div style={{ marginTop: 6 }}>Назначение отменено · <b>{o.closedBy}</b>{o.reason ? <> · {o.reason}</> : null}</div>}
      </div>

      {o.status === 'open' && <>
        <div className="seg status" style={{ marginTop: 14 }}>
          <button className={mode === 'done' ? 'on ok' : ''} onClick={() => { setMode('done'); setErr(''); }}>✓ Выполнено</button>
          <button className={mode === 'skipped' ? 'on skip' : ''} onClick={() => { setMode('skipped'); setErr(''); }}>– Не выполнено</button>
        </div>
        <div className="fields" style={{ marginTop: 12 }}>
          {mode === 'done'
            ? <Field label="Фактическое время, ЧЧ:ММ" value={time} inputMode="numeric" onChange={x => { setTime(normTime(x)); setErr(''); }} />
            : <label className="note-field w"><span className="fl">Заметка — почему не выполнено (обязательно)</span><textarea rows={3} value={reason} autoFocus onChange={e => { setReason(e.target.value); setErr(''); }} /></label>}
        </div>
        <NeedInitials />
        {err && <div className="err">{err}</div>}
        <MeLine />
        <div className="actions">
          <button className={`btn ${mode === 'done' ? 'ok' : 'skip'}`} disabled={!me || (mode === 'skipped' && !reason.trim())} onClick={confirm}>Подтвердить</button>
        </div>
        {!cancelling
          ? <div className="actions"><button className="btn danger" onClick={() => setCancelling(true)}>Отменить назначение</button></div>
          : <div style={{ marginTop: 14 }}>
            <Field label="Причина отмены (необязательно)" value={cReason} onChange={setCReason} wide />
            <div className="actions"><button className="btn danger" disabled={!me} onClick={() => run(async () => { await cancelOrder(day, o, { by: me, reason: cReason }); onClose(); })}>Отменить назначение</button>
              <button className="btn sec" onClick={() => setCancelling(false)}>Не отменять</button></div>
          </div>}
      </>}
      {(o.status === 'done' || o.status === 'skipped') && <>
        <NeedInitials />
        {err && <div className="err">{err}</div>}
        <div className="actions"><button className="btn danger" disabled={!me} onClick={() => run(() => reopenOrder(day, o, { by: me }))}>Снять отметку</button></div>
      </>}

      <div className="ohist"><div className="muted small" style={{ margin: '14px 0 4px' }}>История</div>
        {o.steps.map((s, i) => <div key={i} className="small"><b>{stamp(s.at, o.plannedAt)} {s.by}</b> · {OP_LABEL[s.op]}{s.op === 'done' ? ` в ${hm(s.time)}` : ''}{s.reason ? (s.op === 'notdone' ? ` · заметка: ${s.reason}` : ` · ${s.reason}`) : ''}</div>)}
      </div>
    </Sheet>
  );
}
