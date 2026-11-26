import { useEffect, useState, type ReactNode } from 'react';
import { getCurrentInitials, getInitialsList, setCurrentInitials, setInitialsList } from '../db/db';

export function useNow(ms = 20000): Date {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => { const t = setInterval(() => setNow(new Date()), ms); return () => clearInterval(t); }, [ms]);
  return now;
}

const listeners = new Set<() => void>();
export function useInitials(): [string, (s: string) => void] {
  const [v, setV] = useState(getCurrentInitials());
  useEffect(() => { const f = () => setV(getCurrentInitials()); listeners.add(f); return () => { listeners.delete(f); }; }, []);
  return [v, (s: string) => { setCurrentInitials(s); listeners.forEach(f => f()); }];
}

export function Sheet({ title, onClose, children, right }: { title: string; onClose: () => void; children: ReactNode; right?: ReactNode }) {
  return (
    <div className="ov" onClick={onClose}>
      <div className="sheet" role="dialog" aria-label={title} onClick={e => e.stopPropagation()}>
        <div className="sh"><h2>{title}</h2><div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>{right}<button className="link" onClick={onClose}>Закрыть</button></div></div>
        {children}
      </div>
    </div>
  );
}

export function Field({ label, value, onChange, placeholder, type = 'text', inputMode, className, wide, autoFocus, onClear }: {
  label: string; value: string; onChange: (v: string) => void; placeholder?: string; type?: string;
  inputMode?: 'decimal' | 'numeric' | 'text'; className?: string; wide?: boolean; autoFocus?: boolean; onClear?: () => void;
}) {
  return (
    <div className={`field ${className ?? ''} ${wide ? 'w' : ''}`}>
      <label>{label}</label>
      <input type={type} value={value} placeholder={placeholder} inputMode={inputMode} autoFocus={autoFocus} onChange={e => onChange(e.target.value)} />
      {onClear && <button className="x" aria-label="Не переносить" onClick={onClear}>×</button>}
    </div>
  );
}

/** Выбор инициалов прямо в листе: список хранится только на этом устройстве. */
export function InitialsPicker({ compact }: { compact?: boolean }) {
  const [me, setMe] = useInitials();
  const [list, setList] = useState(getInitialsList());
  const [nw, setNw] = useState('');
  const add = () => {
    const t = nw.trim().toUpperCase(); if (!t) return;
    const l = list.includes(t) ? list : [...list, t];
    setInitialsList(l); setList(l); setMe(t); setNw('');
  };
  const del = (s: string) => { const l = list.filter(x => x !== s); setInitialsList(l); setList(l); if (me === s) setMe(''); };
  return (
    <div>
      {!compact && <div className="muted small" style={{ marginBottom: 8 }}>Кто отмечает</div>}
      <div className="seg">
        {list.map(s => <button key={s} className={me === s ? 'on' : ''} onClick={() => setMe(s)} onDoubleClick={() => !compact && del(s)}>{s}</button>)}
      </div>
      <div style={{ display: 'flex', gap: 8, marginTop: 8 }}>
        <Field label="Новые инициалы" value={nw} onChange={setNw} placeholder="например, АК" className="" />
        <button className="btn sec" onClick={add} disabled={!nw.trim()}>Добавить</button>
      </div>
      {!compact && list.length > 0 && <div className="muted small" style={{ marginTop: 6 }}>Двойное касание по инициалам — удалить из списка.</div>}
    </div>
  );
}

export function Toast({ text, onDone }: { text: string; onDone: () => void }) {
  useEffect(() => { const t = setTimeout(onDone, 2200); return () => clearTimeout(t); }, [text, onDone]);
  return <div className="toast">{text}</div>;
}
