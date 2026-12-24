import { useState } from 'react';
import type { InfEvent, MarkEvent, Outcome, Prescription } from '../db/db';
import { useInitials } from './common';
import { emptyDraft, givenDrugs, halfDayText, halfRange, infusionsInHalf, LINE_ITEMS, MANUAL_ITEMS, needsLineHint, SYRINGES, type Half, type HalfDraft } from '../core/halfDayBilling';
import { buildEnoteBillingSummary, buildEnoteDaySummary } from '../core/enoteExport';
import type { PrintSheetModel } from '../core/print';
import { Sheet } from './common';
import { buildSheetPdf } from '../core/sheetPdf';
import { buildEnoteShiftSummary } from '../core/enoteShift';

async function copyText(s: string): Promise<boolean> {
  try { await navigator.clipboard.writeText(s); return true; } catch { /* iPad по HTTP — ниже */ }
  const ta = document.createElement('textarea');
  ta.value = s; ta.setAttribute('readonly', ''); ta.style.position = 'fixed'; ta.style.opacity = '0';
  document.body.appendChild(ta); ta.select(); ta.setSelectionRange(0, s.length);
  const ok = document.execCommand('copy');
  ta.remove();
  return ok;
}

/** Выписка суток для E-note: текст правится перед копированием, в данные карты ничего не пишет. */
export function EnoteExportSheet({ model, prevModel = null, pdfReady = true, now = new Date(), date, rxs, events, infEvents, prevEvents, prevRxs, hasPrev, outcome = null, cathEvents = [], onClose, onPrint }: { model: PrintSheetModel; prevModel?: PrintSheetModel | null; pdfReady?: boolean; now?: Date; date: string; rxs: Prescription[]; events?: MarkEvent[]; infEvents?: InfEvent[]; prevEvents?: MarkEvent[]; prevRxs?: Prescription[]; hasPrev?: boolean; outcome?: Outcome | null; cathEvents?: MarkEvent[]; onClose: () => void; onPrint: () => void }) {
  const [tab, setTab] = useState<'day' | 'bill' | 'half'>('day');
  const [day, setDay] = useState(() => buildEnoteDaySummary(model, date));
  const [bill, setBill] = useState(() => buildEnoteBillingSummary(rxs, model, events ?? []));
  const [msg, setMsg] = useState('');
  const [preview, setPreview] = useState(false);
  const [shift, setShift] = useState<Half | null>(() => { const h = now.getHours(); return h >= 9 && h < 19 ? 1 : 0; });
  const dayText = shift == null ? day : buildEnoteShiftSummary(model, prevModel, date, shift, { events: [...(events ?? []), ...(prevEvents ?? []), ...cathEvents], infEvents: infEvents ?? [], outcome, now });
  const text = tab === 'day' ? dayText : bill;
  const copy = async () => { setMsg((await copyText(text)) ? 'Скопировано ✓' : 'Не удалось — выделите текст и скопируйте вручную'); setTimeout(() => setMsg(''), 2500); };
  return (
    <Sheet title="Для E-note" onClose={onClose} wide>
      <div style={{ display: 'flex', gap: 16, marginBottom: 10, flexWrap: 'wrap' }}>
        <button type="button" className="link" style={{ opacity: tab === 'day' ? 1 : 0.5 }} onClick={() => setTab('day')}>Дневник суток</button>
        {bill && <button type="button" className="link" style={{ opacity: tab === 'bill' ? 1 : 0.5 }} onClick={() => setTab('bill')}>К списанию (Чек)</button>}
        <button type="button" className="link" style={{ opacity: tab === 'half' ? 1 : 0.5 }} onClick={() => setTab('half')}>Списание за смену</button>
      </div>
      {tab === 'half' ? <HalfDayDraft date={date} model={model} rxs={rxs} events={events ?? []} infEvents={infEvents ?? []} prevEvents={prevEvents ?? []} prevRxs={prevRxs ?? []} hasPrev={!!hasPrev} copyText={copyText} onMsg={setMsg} /> : <textarea value={text} onChange={e => (tab === 'day' ? (shift == null ? setDay : () => {}) : setBill)(e.target.value)} readOnly={tab === 'day' && shift != null} rows={18} spellCheck={false}
        style={{ width: '100%', boxSizing: 'border-box', fontSize: 15, lineHeight: 1.45, fontFamily: 'inherit' }} aria-label="Текст для E-note" />}
      <div style={{ display: 'flex', gap: 12, alignItems: 'center', marginTop: 12, flexWrap: 'wrap' }}>
        {tab !== 'half' && <button type="button" className="btn" onClick={copy}>Скопировать для E-note</button>}
        <button type="button" className="btn sec" onClick={() => { onClose(); onPrint(); }}>Печать / PDF суток</button>
        {tab === 'day' && <button type="button" className="btn sec" onClick={() => setPreview(v => !v)}>В E-note</button>}
        {msg && <span className="muted small" role="status">{msg}</span>}
      </div>
      {tab === 'day' && <div style={{ display: 'flex', gap: 12, marginBottom: 8 }}>
        <button type="button" className="link" style={{ opacity: shift == null ? 1 : 0.5 }} onClick={() => setShift(null)}>Сутки</button>
        {([0, 1] as Half[]).map(h => <button key={h} type="button" className="link" style={{ opacity: shift === h ? 1 : 0.5 }} onClick={() => setShift(h)}>{halfRange(date, h).label}</button>)}
      </div>}
      {preview && tab === 'day' && <EnoteTransferPreview model={model} date={date} text={dayText} pdfReady={pdfReady} />}
    </Sheet>
  );
}

/** Черновик списания за смену: сотрудник проверяет и правит, затем копирует в E-note сам. */
function HalfDayDraft({ date, model, rxs, events, infEvents, prevEvents, prevRxs, hasPrev, copyText, onMsg }: { date: string; model: PrintSheetModel; rxs: Prescription[]; events: MarkEvent[]; infEvents: InfEvent[]; prevEvents: MarkEvent[]; prevRxs: Prescription[]; hasPrev: boolean; copyText: (s: string) => Promise<boolean>; onMsg: (s: string) => void }) {
  const [me] = useInitials();
  const [half, setHalf] = useState<Half>(0);
  const [drafts, setDrafts] = useState<Record<Half, HalfDraft>>(() => ({ 0: emptyDraft(), 1: emptyDraft() }));
  const [text, setText] = useState<string | null>(null);
  const d = drafts[half];
  const { from, to, label } = halfRange(date, half);
  // Дневная смена начинается в 09:00 — это ещё предыдущий лист ОРИТ.
  const shiftRxs = half === 0 ? [...prevRxs, ...rxs] : rxs;
  const shiftEvents = half === 0 ? [...prevEvents, ...events] : events;
  const drugs = givenDrugs(shiftRxs, shiftEvents, from, to);
  const infusions = infusionsInHalf(infEvents, from, to);
  const lineHint = needsLineHint(shiftEvents, infEvents, from, to);
  const upd = (f: (x: HalfDraft) => HalfDraft) => { setDrafts({ ...drafts, [half]: f(d) }); setText(null); };
  const auto = halfDayText({ label, date, patient: model.patientName, code: model.code, drugs, infusions, draft: d, lineHint });
  const shown = text ?? auto;
  const num = (v: string) => v.replace(/[^\d.,]/g, '');
  const qty = (name: string, key: 'pads' | 'gloves', unit: string) => (
    <label className="hd-row"><span>{name}, {unit}</span>
      <input inputMode="decimal" value={d[key].value} className={d[key].editedBy ? '' : 'hd-default'} onChange={e => upd(x => ({ ...x, [key]: { value: num(e.target.value), editedBy: me || '—' } }))} />
      {!d[key].editedBy && d[key].value.trim() && <small className="muted">по умолчанию</small>}
      {d[key].editedBy && <small className="muted">{d[key].editedBy}</small>}
    </label>);
  const field = (group: 'syringes' | 'line' | 'manual', name: string, caption: string) => (
    <label className="hd-row" key={name}><span>{caption}</span>
      <input inputMode="decimal" value={d[group][name] ?? ''} onChange={e => upd(x => ({ ...x, [group]: { ...x[group], [name]: num(e.target.value) } }))} /></label>);
  return (
    <div className="hd">
      <div style={{ display: 'flex', gap: 12, marginBottom: 8 }}>
        {([0, 1] as Half[]).map(h => <button key={h} type="button" className="link" style={{ opacity: half === h ? 1 : 0.5 }} onClick={() => { setHalf(h); setText(null); }}>{halfRange(date, h).label}</button>)}
      </div>
      <div className="hd-period">{label}</div>
      {half === 0 && !hasPrev && <div className="muted small">Листа за предыдущие сутки нет — утро 09:00–12:00 в черновик не попало.</div>}
      {qty('Пелёнки', 'pads', 'шт.')}
      {qty('Перчатки', 'gloves', 'пар')}
      <div className="muted small" style={{ marginTop: 8 }}>Шприцы, шт.</div>
      {SYRINGES.map(s => field('syringes', s, `${s} мл`))}
      <div className="muted small" style={{ marginTop: 8 }}>{lineHint ? 'В эту смену ставили катетер или начинали инфузию — проверьте систему, удлинитель и катетер.' : 'Система, удлинитель, катетер'}</div>
      {LINE_ITEMS.map(n => field('line', n, n))}
      <div className="muted small" style={{ marginTop: 8 }}>Добавить вручную</div>
      {MANUAL_ITEMS.map(n => field('manual', n, n))}
      <div className="muted small" style={{ marginTop: 8 }}>Обработки и ингаляции: проверьте, были ли они в эту смену, и допишите в текст.</div>
      <textarea value={shown} onChange={e => setText(e.target.value)} rows={12} spellCheck={false}
        style={{ width: '100%', boxSizing: 'border-box', fontSize: 15, lineHeight: 1.45, fontFamily: 'inherit', marginTop: 10 }} aria-label="Черновик списания за смену" />
      <div className="actions"><button type="button" className="btn" onClick={async () => { onMsg((await copyText(shown)) ? 'Скопировано ✓' : 'Не удалось — выделите текст и скопируйте вручную'); setTimeout(() => onMsg(''), 2500); }}>Скопировать для E-note</button></div>
    </div>
  );
}

/** Предпросмотр переноса суток в E-note. Сам ничего не отправляет: мост пока не умеет писать в E-note. */
function EnoteTransferPreview({ model, date, text, pdfReady }: { model: PrintSheetModel; date: string; text: string; pdfReady: boolean }) {
  const [pdf, setPdf] = useState<{ url: string; name: string } | null>(null);
  const [err, setErr] = useState('');
  const [sent, setSent] = useState('');
  const send = () => {
    setSent('Передаю…');
    let done = false;
    const onMsg = (ev: MessageEvent) => {
      const m = ev.data;
      if (ev.source !== window || !m || m.source !== 'enote-bridge') return;
      if (m.type === 'ENOTE_HISTORY_STORED') { done = true; setSent('Текст передан мосту. Откройте приём в E-note.'); }
    };
    window.addEventListener('message', onMsg);
    window.postMessage({ source: 'icu-chart', type: 'ENOTE_HISTORY', payload: { name: model.patientName, code: model.code, owner: model.ownerName, dateRu: date.split('-').reverse().join('.'), text } }, location.origin);
    setTimeout(() => { window.removeEventListener('message', onMsg); if (!done) setSent('Мост не ответил. Нужна версия моста 1.1.0 в этом браузере.'); }, 1500);
  };
  const [pdfSent, setPdfSent] = useState('');
  const sendPdf = async () => {
    setPdfSent('Передаю…');
    try {
      const blob = await buildSheetPdf();
      const bytes = new Uint8Array(await blob.arrayBuffer());
      let bin = ''; for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
      const dateRu = date.split('-').reverse().join('.');
      const fileName = `Лист ОРИТ ${model.patientName} ${dateRu}.pdf`.replace(/[\\/:*?"<>|]/g, ' ');
      let done = false;
      const onMsg = (ev: MessageEvent) => {
        const m = ev.data;
        if (ev.source !== window || !m || m.source !== 'enote-bridge') return;
        if (m.type === 'ENOTE_PDF_STORED') { done = true; setPdfSent('PDF передан мосту. Откройте в E-note карточку животного → «Сохранённые документы» → новую запись хранилища.'); }
      };
      window.addEventListener('message', onMsg);
      window.postMessage({ source: 'icu-chart', type: 'ENOTE_PDF', payload: { name: model.patientName, code: model.code, owner: model.ownerName, dateRu, fileName, base64: btoa(bin) } }, location.origin);
      setTimeout(() => { window.removeEventListener('message', onMsg); if (!done) setPdfSent('Мост не ответил. Нужна версия моста 1.2.0 в этом браузере.'); }, 1500);
    } catch { setPdfSent('Не удалось собрать PDF.'); }
  };
  const make = async () => {
    setErr('');
    try {
      const blob = await buildSheetPdf();
      if (pdf) URL.revokeObjectURL(pdf.url);
      const name = `Лист ОРИТ ${model.patientName} ${date.split('-').reverse().join('.')}.pdf`.replace(/[\\/:*?"<>|]/g, ' ');
      setPdf({ url: URL.createObjectURL(blob), name });
    } catch { setErr('Не удалось собрать PDF. Можно сохранить лист через «Печать / PDF суток».'); }
  };
  return (
    <div style={{ marginTop: 12 }}>
      <div>{[model.patientName, model.code && '№ карты ' + model.code].filter(Boolean).join(' · ')} · сутки {date.split('-').reverse().join('.')} (12:00–11:00)</div>
      <div className="muted small" style={{ marginTop: 6 }}>PDF листа суток → «Сохранённые документы», вид данных «ОРИТ». {pdfReady ? <button type="button" className="link" onClick={make}>Собрать PDF</button> : <span>Предлагается после 12:00, когда начнутся новые сутки и этот лист закроется.</span>}{pdf && <> · <a href={pdf.url} download={pdf.name}>Скачать {pdf.name}</a></>}{pdfReady && <> · <button type="button" className="link" onClick={sendPdf}>Передать PDF в E-note</button></>}{pdfSent && <> · <span role="status">{pdfSent}</span></>}{err && <> · {err}</>}</div>
      <div className="muted small">Текст ниже → «Анамнез», поле «Дополнительная информация». Если там уже есть текст, новый дописывается ниже, старый не затирается.</div>
      <pre style={{ whiteSpace: 'pre-wrap', fontFamily: 'inherit', fontSize: 14, lineHeight: 1.4, margin: '8px 0' }}>{text}</pre>
      <div style={{ marginTop: 8 }}><button type="button" className="btn" onClick={send}>Передать текст в E-note</button>{sent && <span className="muted small" role="status" style={{ marginLeft: 8 }}>{sent}</span>}</div>
      <div className="muted small" style={{ marginTop: 6 }}>После передачи откройте в E-note приём этого пациента, вкладка «Анамнез», и нажмите «Вставить в „Дополнительная информация“». Проводит запись сотрудник после проверки. PDF передаётся мосту 1.2.0: в новой записи «Хранилище дополнительных данных» нажмите «Подставить PDF», проверьте вид данных «ОРИТ» и запишите сами.</div>
    </div>
  );
}
