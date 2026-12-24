import { useState } from 'react';
import type { MarkEvent, Prescription } from '../db/db';
import { buildEnoteBillingSummary, buildEnoteDaySummary } from '../core/enoteExport';
import type { PrintSheetModel } from '../core/print';
import { Sheet } from './common';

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
export function EnoteExportSheet({ model, date, rxs, events, onClose, onPrint }: { model: PrintSheetModel; date: string; rxs: Prescription[]; events?: MarkEvent[]; onClose: () => void; onPrint: () => void }) {
  const [tab, setTab] = useState<'day' | 'bill'>('day');
  const [day, setDay] = useState(() => buildEnoteDaySummary(model, date));
  const [bill, setBill] = useState(() => buildEnoteBillingSummary(rxs, model, events));
  const [msg, setMsg] = useState('');
  const text = tab === 'day' ? day : bill;
  const copy = async () => { setMsg((await copyText(text)) ? 'Скопировано ✓' : 'Не удалось — выделите текст и скопируйте вручную'); setTimeout(() => setMsg(''), 2500); };
  return (
    <Sheet title="Для E-note" onClose={onClose} wide>
      {bill && <div style={{ display: 'flex', gap: 16, marginBottom: 10 }}>
        <button type="button" className="link" style={{ opacity: tab === 'day' ? 1 : 0.5 }} onClick={() => setTab('day')}>Дневник суток</button>
        <button type="button" className="link" style={{ opacity: tab === 'bill' ? 1 : 0.5 }} onClick={() => setTab('bill')}>К списанию (Чек)</button>
      </div>}
      <textarea value={text} onChange={e => (tab === 'day' ? setDay : setBill)(e.target.value)} rows={18} spellCheck={false}
        style={{ width: '100%', boxSizing: 'border-box', fontSize: 15, lineHeight: 1.45, fontFamily: 'inherit' }} aria-label="Текст для E-note" />
      <div style={{ display: 'flex', gap: 12, alignItems: 'center', marginTop: 12, flexWrap: 'wrap' }}>
        <button type="button" className="btn" onClick={copy}>Скопировать для E-note</button>
        <button type="button" className="btn sec" onClick={() => { onClose(); onPrint(); }}>Печать / PDF суток</button>
        {msg && <span className="muted small" role="status">{msg}</span>}
      </div>
    </Sheet>
  );
}
