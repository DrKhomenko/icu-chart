import { blockedForBilling, FUTURE_WARNING, futureTimeText, isLatestFuture } from '../core/futureTime';
import { useState } from 'react';
import type { InfEvent, MarkEvent, Outcome, Prescription } from '../db/db';
import { useInitials } from './common';
import { autoSyringes, billedShift, emptyDraft, givenDrugs, givenMarks, halfDayConsumables, halfDayText, halfRange, infusionsInHalf, LINE_ITEMS, MANUAL_ITEMS, needsLineHint, SYRINGES, withAutoSyringes, type Half, type HalfDraft } from '../core/halfDayBilling';
import type { PrintSheetModel } from '../core/print';
import { Sheet } from './common';
import { buildEnoteShiftSummary, defaultShift } from '../core/enoteShift';
import { buildEnoteLabsPayload, collectDayLabs, sendEnoteLabs, type DayLabEntry } from '../core/enoteLabs';

async function copyText(s: string): Promise<boolean> {
  try { await navigator.clipboard.writeText(s); return true; } catch { /* iPad по HTTP — ниже */ }
  const ta = document.createElement('textarea');
  ta.value = s; ta.setAttribute('readonly', ''); ta.style.position = 'fixed'; ta.style.opacity = '0';
  document.body.appendChild(ta); ta.select(); ta.setSelectionRange(0, s.length);
  const ok = document.execCommand('copy');
  ta.remove();
  return ok;
}

const SHIFT_BTNS: [Half, string][] = [[0, 'День 09–19'], [1, 'Ночь 19–09']];

/** Передача смены и черновик списания для E-note. В данные карты ничего не пишет. */
export function EnoteExportSheet({ model, prevModel = null, now = new Date(), date, rxs, events, infEvents, prevEvents, prevRxs, hasPrev, outcome = null, cathEvents = [], drugs = [], onClose, onPrint }: { model: PrintSheetModel; prevModel?: PrintSheetModel | null; now?: Date; date: string; rxs: Prescription[]; events?: MarkEvent[]; infEvents?: InfEvent[]; prevEvents?: MarkEvent[]; prevRxs?: Prescription[]; hasPrev?: boolean; outcome?: Outcome | null; cathEvents?: MarkEvent[]; drugs?: { name: string; bolusUnit?: string; criUnit?: string }[]; onClose: () => void; onPrint: () => void }) {
  const [tab, setTab] = useState<'day' | 'half' | 'labs'>('day');
  const dayLabs = collectDayLabs(events ?? []);
  const [shift, setShift] = useState<Half>(() => defaultShift(now));
  const [showText, setShowText] = useState(false);
  const [sending, setSending] = useState(false);
  const [status, setStatus] = useState('');
  const dayText = buildEnoteShiftSummary(model, prevModel, date, shift, {
    events: [...(events ?? []), ...(prevEvents ?? []), ...cathEvents],
    infEvents: infEvents ?? [],
    outcome,
    now,
  });

  const send = () => {
    setSending(true);
    setStatus('Передаю…');
    // Копируем сразу в момент клика, иначе Safari сбросит user gesture за 1,2 с.
    const copied = copyText(dayText);
    let done = false;
    const onMsg = (ev: MessageEvent) => {
      const m = ev.data;
      if (ev.source !== window || !m || m.source !== 'enote-bridge') return;
      if (m.type === 'ENOTE_HISTORY_STORED') {
        done = true;
        setSending(false);
        setStatus('Передано — откройте приём в E-note и нажмите «Вставить».');
      }
    };
    window.addEventListener('message', onMsg);
    window.postMessage({
      source: 'icu-chart',
      type: 'ENOTE_HISTORY',
      payload: { name: model.patientName, code: model.code, owner: model.ownerName, dateRu: date.split('-').reverse().join('.'), text: dayText },
    }, location.origin);
    setTimeout(async () => {
      window.removeEventListener('message', onMsg);
      if (done) return;
      setSending(false);
      if (await copied) setStatus('Скопировано — вставьте в «Анамнез» в E-note.');
      else { setShowText(true); setStatus('Не удалось скопировать — выделите текст ниже вручную.'); }
    }, 1200);
  };

  return (
    <Sheet title="В E-note" onClose={onClose} wide={tab === 'half' || showText}>
      <div style={{ display: 'flex', gap: 16, marginBottom: 14 }}>
        <button type="button" className="link" style={{ opacity: tab === 'day' ? 1 : 0.45 }} onClick={() => { setTab('day'); setStatus(''); }}>Смена</button>
        <button type="button" className="link" style={{ opacity: tab === 'half' ? 1 : 0.45 }} onClick={() => { setTab('half'); setStatus(''); }}>Списание</button>
        <button type="button" className="link" style={{ opacity: tab === 'labs' ? 1 : 0.45 }} onClick={() => { setTab('labs'); setStatus(''); }}>Анализы{dayLabs.length ? ` (${dayLabs.length})` : ''}</button>
      </div>
      {tab === 'labs' ? (
        <LabsDraft labs={dayLabs} date={date} model={model} copyText={copyText} onMsg={setStatus} msg={status} />
      ) : tab === 'half' ? (
        <HalfDayDraft date={date} now={now} model={model} rxs={rxs} events={events ?? []} infEvents={infEvents ?? []} prevEvents={prevEvents ?? []} prevRxs={prevRxs ?? []} hasPrev={!!hasPrev} drugs={drugs} copyText={copyText} onMsg={setStatus} msg={status} />
      ) : (
        <div>
          <div className="seg" style={{ marginBottom: 14 }}>
            {SHIFT_BTNS.map(([h, label]) => (
              <button key={h} type="button" className={shift === h ? 'on' : ''} onClick={() => { setShift(h); setStatus(''); }}>{label}</button>
            ))}
          </div>
          {dayText.split('\n').filter(l => l.startsWith(FUTURE_WARNING)).map(l => <div key={l} className="banner" role="alert" style={{ marginBottom: 12 }}><b>{l}</b></div>)}
          <button type="button" className="btn pri full" disabled={sending} onClick={send}>Передать в E-note</button>
          {status && <div className="muted small" role="status" style={{ marginTop: 10 }}>{status}</div>}
          <div style={{ display: 'flex', gap: 16, marginTop: 14, flexWrap: 'wrap' }}>
            <button type="button" className="link" onClick={() => setShowText(v => !v)}>{showText ? 'Скрыть текст' : 'Показать текст'}</button>
            <button type="button" className="link" onClick={() => { onClose(); onPrint(); }}>Печать / PDF</button>
          </div>
          {showText && (
            <div style={{ marginTop: 10 }}>
              <textarea value={dayText} readOnly rows={14} spellCheck={false}
                style={{ width: '100%', boxSizing: 'border-box', fontSize: 16, lineHeight: 1.45, fontFamily: 'inherit' }} aria-label="Текст смены для E-note" />
              <div style={{ marginTop: 6 }}>
                <button type="button" className="link" onClick={async () => setStatus((await copyText(dayText)) ? 'Скопировано ✓' : 'Не удалось — выделите текст вручную')}>Скопировать текст</button>
              </div>
            </div>
          )}
        </div>
      )}
    </Sheet>
  );
}

/** Черновик списания за смену: отдаёт структурированный список мосту E-note, без моста копирует текст. */
function HalfDayDraft({ date, now, model, rxs, events, infEvents, prevEvents, prevRxs, hasPrev, drugs, copyText, onMsg, msg }: { date: string; now: Date; model: PrintSheetModel; rxs: Prescription[]; events: MarkEvent[]; infEvents: InfEvent[]; prevEvents: MarkEvent[]; prevRxs: Prescription[]; hasPrev: boolean; drugs: { name: string; bolusUnit?: string; criUnit?: string }[]; copyText: (s: string) => Promise<boolean>; onMsg: (s: string) => void; msg: string }) {
  const [me] = useInitials();
  const [half, setHalf] = useState<Half>(() => defaultShift(now));
  const [drafts, setDrafts] = useState<Record<Half, HalfDraft>>(() => ({ 0: emptyDraft(), 1: emptyDraft() }));
  const [text, setText] = useState<string | null>(null);
  const [showText, setShowText] = useState(false);
  const [sending, setSending] = useState(false);
  const d = drafts[half];
  const { from, to, label } = halfRange(date, half);
  // Дневная смена начинается в 09:00 — это ещё предыдущий лист ОРИТ.
  const shiftRxs = half === 0 ? [...prevRxs, ...rxs] : rxs;
  const shiftEvents = half === 0 ? [...prevEvents, ...events] : events;
  const given = givenDrugs(shiftRxs, shiftEvents, from, to);
  const infusions = infusionsInHalf(infEvents, from, to);
  const marks = givenMarks(shiftRxs, shiftEvents, from, to);
  const auto = autoSyringes(marks, shiftEvents, drugs);
  const billed = billedShift({ marks, events: shiftEvents, infEvents, infusions, from, to, now, drugs });
  const eff = withAutoSyringes(d, auto);
  const lineHint = needsLineHint(shiftEvents, infEvents, from, to);
  const upd = (f: (x: HalfDraft) => HalfDraft) => { setDrafts({ ...drafts, [half]: f(d) }); setText(null); };
  const autoText = halfDayText({ label, date, patient: model.patientName, code: model.code, drugs: given, infusions, draft: eff, lineHint });
  const shown = text ?? autoText;
  const num = (v: string) => v.replace(/[^\d.,]/g, '');
  const send = () => {
    setSending(true);
    onMsg('Передаю…');
    const copied = copyText(shown);
    const { items, notes } = halfDayConsumables({ drugs: given, infusions, draft: eff, billed });
    let done = false;
    const onMsgEv = (ev: MessageEvent) => {
      const m = ev.data;
      if (ev.source !== window || !m || m.source !== 'enote-bridge') return;
      if (m.type === 'ENOTE_CONSUMABLES_STORED') {
        done = true;
        setSending(false);
        onMsg('Передано — откройте вкладку «Расходные материалы» в E-note и нажмите «Заполнить».');
      }
    };
    window.addEventListener('message', onMsgEv);
    window.postMessage({
      source: 'icu-chart',
      type: 'ENOTE_CONSUMABLES',
      payload: { name: model.patientName, code: model.code, owner: model.ownerName, dateRu: date.split('-').reverse().join('.'), shiftLabel: label, items, notes, text: shown },
    }, location.origin);
    setTimeout(async () => {
      window.removeEventListener('message', onMsgEv);
      if (done) return;
      setSending(false);
      if (await copied) onMsg('Скопировано — перенесите в «Расходные материалы» в E-note.');
      else { setShowText(true); onMsg('Не удалось скопировать — выделите текст ниже вручную.'); }
    }, 1200);
  };
  const qty = (name: string, key: 'pads' | 'gloves', unit: string) => (
    <label className="hd-row"><span>{name}, {unit}</span>
      <input inputMode="decimal" value={d[key].value} className={d[key].editedBy ? '' : 'hd-default'} onChange={e => upd(x => ({ ...x, [key]: { value: num(e.target.value), editedBy: me || '—' } }))} />
      {!d[key].editedBy && d[key].value.trim() && <small className="muted">по умолчанию</small>}
      {d[key].editedBy && <small className="muted">{d[key].editedBy}</small>}
    </label>);
  const field = (group: 'syringes' | 'line' | 'manual', name: string, caption: string) => (
    <label className="hd-row" key={name}><span>{caption}</span>
      <input inputMode="decimal" value={eff[group][name] ?? ''} className={group === 'syringes' && !d.syringeEdited?.[name] && auto[name] > 0 ? 'hd-default' : ''}
        onChange={e => upd(x => ({ ...x, [group]: { ...x[group], [name]: num(e.target.value) }, ...(group === 'syringes' ? { syringeEdited: { ...x.syringeEdited, [name]: true } } : {}) }))} />
      {group === 'syringes' && !d.syringeEdited?.[name] && auto[name] > 0 && <small className="muted">по умолчанию</small>}</label>);
  return (
    <div className="hd">
      {shiftEvents.filter(e => blockedForBilling(e, shiftEvents, now.getTime()) && isLatestFuture(e, shiftEvents)).map(e => (
        <div className="banner" role="alert" key={e.id}>
          <b>{shiftRxs.find(r => r.id === e.rowId)?.drug ?? 'Введение'}: {futureTimeText(e, now.getTime())}</b>
          <div>Не включено в списание до подтверждения в окне отметки.</div>
        </div>
      ))}
      <div className="seg" style={{ marginBottom: 10 }}>
        {SHIFT_BTNS.map(([h, title]) => <button key={h} type="button" className={half === h ? 'on' : ''} onClick={() => { setHalf(h); setText(null); onMsg(''); }}>{title}</button>)}
      </div>
      {half === 0 && !hasPrev && <div className="muted small">Листа за предыдущие сутки нет — утро 09:00–12:00 в черновик не попало.</div>}
      {qty('Пелёнки', 'pads', 'шт.')}
      {qty('Перчатки', 'gloves', 'пар')}
      <div className="muted small" style={{ marginTop: 8 }}>Шприцы, шт.</div>
      {SYRINGES.map(s => field('syringes', s, `${s} мл`))}
      <div className="muted small" style={{ marginTop: 8 }}>{lineHint ? 'В эту смену ставили катетер или начинали инфузию — проверьте систему, удлинитель и катетер.' : 'Система, удлинитель, катетер'}</div>
      {LINE_ITEMS.map(n => field('line', n, n))}
      <div className="muted small" style={{ marginTop: 8 }}>Добавить вручную</div>
      {MANUAL_ITEMS.map(n => field('manual', n, n))}
      <div className="actions">
        <button type="button" className="btn pri full" disabled={sending} onClick={send}>Передать списание в E-note</button>
      </div>
      {msg && <div className="muted small" role="status" style={{ marginTop: 8 }}>{msg}</div>}
      <div style={{ marginTop: 10 }}>
        <button type="button" className="link" onClick={() => setShowText(v => !v)}>{showText ? 'Скрыть текст' : 'Показать текст'}</button>
      </div>
      {showText && (
        <textarea value={shown} onChange={e => setText(e.target.value)} rows={12} spellCheck={false}
          style={{ width: '100%', boxSizing: 'border-box', fontSize: 16, lineHeight: 1.45, fontFamily: 'inherit', marginTop: 8 }} aria-label="Черновик списания за смену" />
      )}
    </div>
  );
}

/** Передача панелей анализов суток в E-note (ENOTE_LABS) с текстовым фолбэком. */
function LabsDraft({ labs, date, model, copyText, onMsg, msg }: { labs: DayLabEntry[]; date: string; model: PrintSheetModel; copyText: (s: string) => Promise<boolean>; onMsg: (s: string) => void; msg: string }) {
  const [idx, setIdx] = useState(0);
  const [showText, setShowText] = useState(false);
  const [sending, setSending] = useState(false);
  if (!labs.length) {
    return <div className="muted small">За эти сутки сохранённых панелей анализов нет. Внесите их в строке «Анализы» по фото или тексту.</div>;
  }
  const cur = labs[Math.min(idx, labs.length - 1)];
  const payload = buildEnoteLabsPayload(cur.panel, { name: model.patientName, code: model.code, owner: model.ownerName, date });
  const send = () => {
    setSending(true);
    sendEnoteLabs(payload, onMsg, (_viaBridge, copied) => {
      setSending(false);
      if (!copied) setShowText(true);
    });
  };
  return (
    <div>
      {labs.length > 1 && (
        <div className="seg" style={{ marginBottom: 12, flexWrap: "wrap" }}>
          {labs.map((l, i) => (
            <button key={l.id} type="button" className={i === Math.min(idx, labs.length - 1) ? "on" : ""} onClick={() => { setIdx(i); onMsg(""); }}>
              {l.label}
            </button>
          ))}
        </div>
      )}
      <div className="muted small" style={{ marginBottom: 12 }}>{cur.label} · показателей: {payload.items.length}</div>
      <button type="button" className="btn pri full" style={{ minHeight: 44 }} disabled={sending} onClick={send}>Передать в E-note</button>
      {msg && <div className="muted small" role="status" style={{ marginTop: 10 }}>{msg}</div>}
      <div style={{ marginTop: 12 }}>
        <button type="button" className="link" onClick={() => setShowText(v => !v)}>{showText ? "Скрыть текст" : "Показать текст"}</button>
      </div>
      {showText && (
        <div style={{ marginTop: 10 }}>
          <textarea value={payload.text} readOnly rows={12} spellCheck={false}
            style={{ width: "100%", boxSizing: "border-box", fontSize: 16, lineHeight: 1.45, fontFamily: "inherit" }} aria-label="Текст анализа для E-note" />
          <div style={{ marginTop: 6 }}>
            <button type="button" className="link" onClick={async () => onMsg((await copyText(payload.text)) ? "Скопировано ✓" : "Не удалось — выделите текст вручную")}>Скопировать текст</button>
          </div>
        </div>
      )}
    </div>
  );
}
