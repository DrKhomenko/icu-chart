import { activeStaff } from '../core/lists';
import { clockNow, onClockChange } from '../core/clock';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { DraftBar, useBackGuard, useSheetDraft } from './draftUi';
import { SheetDraftNotify, SheetWriteError } from './FailedWrites';
import { useLiveQuery } from 'dexie-react-hooks';
import { getCurrentInitials, getInitialsList, REF_FALLBACK, refList, setCurrentInitials, setInitialsList, type RefKind, type RefMap } from '../db/db';

const FALLBACK = Object.fromEntries((Object.keys(REF_FALLBACK) as RefKind[]).map(k => [k, REF_FALLBACK[k]()])) as unknown as RefMap;
/** Справочник из базы; пока не загружен или не сохранён — встроенное значение (кратности, слизистые) или пусто. */
export function useRefList<K extends RefKind>(kind: K): RefMap[K] { return (useLiveQuery(() => refList(kind), [kind]) ?? FALLBACK[kind]) as RefMap[K]; }

export function useNow(ms = 20000): Date {
  const [now, setNow] = useState(() => clockNow());
  useEffect(() => {
    const tick = () => { if (!document.hidden) setNow(clockNow()); };
    let t: ReturnType<typeof setInterval> | undefined;
    const vis = () => {
      if (t) clearInterval(t);
      t = undefined;
      if (!document.hidden) { tick(); t = setInterval(tick, ms); }
    };
    if (!document.hidden) t = setInterval(tick, ms);
    document.addEventListener('visibilitychange', vis);
    const off = onClockChange(tick);
    return () => { if (t) clearInterval(t); off(); document.removeEventListener('visibilitychange', vis); };
  }, [ms]);
  return now;
}

const listeners = new Set<() => void>();
/** Синхронная блокировка повторного сохранения, в том числе двух нажатий в одном кадре. */
export function useSaveGuard() {
  const busy = useRef(false);
  const [saving, setSaving] = useState(false);
  const guard = <A extends unknown[], R>(fn: (...args: A) => Promise<R>) => async (...args: A): Promise<R | undefined> => {
    if (busy.current) return undefined;
    busy.current = true; setSaving(true);
    try { return await fn(...args); }
    finally { busy.current = false; setSaving(false); }
  };
  return [saving, guard] as const;
}

export function useInitials(): [string, (s: string) => void] {
  const [v, setV] = useState(getCurrentInitials());
  useEffect(() => { const f = () => setV(getCurrentInitials()); listeners.add(f); return () => { listeners.delete(f); }; }, []);
  return [v, (s: string) => { setCurrentInitials(s); listeners.forEach(f => f()); }];
}

/** Листы без ввода данных: черновик им не нужен. */
const NO_DRAFT = /^(Настройки|Проверка данных|Справочники.*|Доступен .*|Сутки.*|Выбор шкалы|Кто отмечает)$/;

export function Sheet({ title, onClose, children, right, wide, className, draft }: { title: string; onClose: () => void; children: ReactNode; right?: ReactNode; wide?: boolean; className?: string; draft?: boolean }) {
  const ref = useRef<HTMLDivElement | null>(null);
  const useDraft = draft ?? !NO_DRAFT.test(title);
  useBackGuard(onClose);
  const d = useSheetDraft(ref, title, useDraft);
  return (
    <div className="ov" onClick={onClose}>
      <div ref={ref} className={['sheet', wide ? 'wide' : '', className].filter(Boolean).join(' ')} role="dialog" aria-label={title} onClick={e => e.stopPropagation()}>
        <div className="sh"><h2>{title}</h2><div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>{right}<button className="link" onClick={onClose}>Закрыть</button></div></div>
        {d.offer && <DraftBar t={d.offer.t} pending onContinue={() => void d.cont()} onDelete={d.del} />}
        <SheetDraftNotify />
        {children}
        <SheetWriteError rootRef={ref} title={title} />
      </div>
    </div>
  );
}

export function Field({ label, value, onChange, placeholder, type = 'text', inputMode, className, wide, autoFocus }: {
  label: string; value: string; onChange: (v: string) => void; placeholder?: string; type?: string;
  inputMode?: 'decimal' | 'numeric' | 'text'; className?: string; wide?: boolean; autoFocus?: boolean;
}) {
  return (
    <div className={`field ${className ?? ''} ${wide ? 'w' : ''}`}>
      <label>{label}</label>
      <input type={type} value={value} placeholder={placeholder} inputMode={inputMode} autoFocus={autoFocus} onChange={e => onChange(e.target.value)} />
    </div>
  );
}

/** Выбор по справочнику сотрудников (если он заполнен): подставляет ФИО в поле. */
export function StaffPick({ value, onPick }: { value: string; onPick: (v: string) => void }) {
  const staff = activeStaff(useRefList('staff'));
  if (!staff.length) return null;
  return <div className="w" style={{ gridColumn: '1/-1' }}><div className="seg">{staff.map(m => { const v = m.fullName || m.initials; return <button key={m.initials} className={value === v ? 'on' : ''} onClick={() => onPick(v)}>{v}{m.role ? <small style={{ opacity: .7, marginLeft: 6 }}>{m.role}</small> : null}</button>; })}</div></div>;
}

/** Выбор инициалов: сотрудники из справочника + локальные инициалы этого устройства. Удаление локальных — явной кнопкой с подтверждением. */
export function InitialsPicker({ compact }: { compact?: boolean }) {
  const [me, setMe] = useInitials();
  const staff = activeStaff(useRefList('staff'));
  const [list, setList] = useState(getInitialsList());
  const [nw, setNw] = useState('');
  const [confirmDel, setConfirmDel] = useState(false);
  const add = () => {
    const t = nw.trim().toUpperCase(); if (!t) return;
    const l = list.includes(t) ? list : [...list, t];
    setInitialsList(l); setList(l); setMe(t); setNw('');
  };
  const del = (s: string) => { const l = list.filter(x => x !== s); setInitialsList(l); setList(l); if (me === s) setMe(''); setConfirmDel(false); };
  const all = [...staff.map(x => x.initials), ...list.filter(x => !staff.some(m => m.initials === x))];
  const person = staff.find(x => x.initials === me);
  const canDelete = !compact && !!me && list.includes(me) && !person;
  return (
    <div>
      {!compact && <div className="muted small" style={{ marginBottom: 8 }}>Кто отмечает</div>}
      <div className="seg">
        {all.map(s => <button key={s} className={me === s ? 'on' : ''} onClick={() => { setMe(s); setConfirmDel(false); }}>{s}</button>)}
      </div>
      {person && (person.fullName || person.role) && <div className="muted small" style={{ marginTop: 6 }}>{[person.fullName, person.role].filter(Boolean).join(' · ')}</div>}
      <div style={{ display: 'flex', gap: 8, marginTop: 8 }}>
        <Field label="Новые инициалы" value={nw} onChange={setNw} placeholder="например, АК" className="" />
        <button className="btn sec" onClick={add} disabled={!nw.trim()}>Добавить</button>
      </div>
      {canDelete && !confirmDel && <div className="actions"><button className="btn danger" onClick={() => setConfirmDel(true)}>Удалить «{me}»</button></div>}
      {canDelete && confirmDel && <div className="info" style={{ marginTop: 12 }}>Удалить «{me}» из списка на этом устройстве? Уже сделанные отметки останутся.
        <div className="actions"><button className="btn danger" onClick={() => del(me)}>Да, удалить</button><button className="btn sec" onClick={() => setConfirmDel(false)}>Отмена</button></div></div>}
      {!compact && staff.length > 0 && <div className="muted small" style={{ marginTop: 6 }}>Сотрудники из справочника не удаляются здесь — они правятся в Настройках → Справочники.</div>}
    </div>
  );
}

export function Toast({ text, onDone }: { text: string; onDone: () => void }) {
  useEffect(() => { const t = setTimeout(onDone, 2200); return () => clearTimeout(t); }, [text, onDone]);
  return <div className="toast">{text}</div>;
}
