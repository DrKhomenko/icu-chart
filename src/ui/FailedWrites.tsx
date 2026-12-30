import { useEffect, useState, useSyncExternalStore, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { useLiveQuery } from 'dexie-react-hooks';
import { db, DraftConflictError, HiddenDraftError, enrichFailedWrite, retryFailedWrite } from '../db/db';
import { discardFailedWrite, draftDate, failedTargetLabel, patientLabel, failedWriteButton, failedWriteRoot, failedWriteSummary, getFailedWrites, refreshFailedWrites, subscribeFailedWrites, takeLostMemoryNotice, dismissLostNotice, type FailedWrite } from '../db/failedWrites';
import { isStorageError } from '../sync/core';
import { errorText } from './errorText';
import { draftScope, removeDraft } from './domDraft';

export function useFailedWrites() {
  return useSyncExternalStore(subscribeFailedWrites, getFailedWrites, getFailedWrites);
}

const MemoryWarning = () => <div><b>значение не сохранено — не закрывайте и не перезагружайте</b><br />Запишите значение на бумагу или освободите место и сохраните его сейчас: после закрытия или перезагрузки страницы оно будет потеряно.</div>;

function closeRoot(root: HTMLElement | null, title: string) {
  if (!root?.isConnected) return;
  removeDraft(draftScope() + '|' + title);
  const close = [...root.querySelectorAll<HTMLButtonElement>(':scope > .sh button')].find(b => b.textContent?.trim() === 'Закрыть');
  close?.click();
}

type Choice = 'current' | 'draft' | 'cancel';
let pendingConflict: { d: FailedWrite; error: DraftConflictError; resolve: (c: Choice) => void } | null = null;
const conflictListeners = new Set<() => void>();
const subscribeConflict = (f: () => void) => { conflictListeners.add(f); return () => { conflictListeners.delete(f); }; };
const getConflict = () => pendingConflict;

type HiddenChoice = string | null;
let pendingHidden: { d: FailedWrite; error: HiddenDraftError; resolve: (c: HiddenChoice) => void } | null = null;

async function saveWithChoice(d: FailedWrite): Promise<boolean> {
  let decision: { choice: 'current' | 'draft'; signature: string } | undefined;
  let redirect: string | undefined;
  let shown = d;
  for (;;) {
    try {
      await retryFailedWrite(d.id, decision, redirect);
      return true;
    } catch (e) {
      if (e instanceof HiddenDraftError) {
        const chosen = await new Promise<HiddenChoice>(resolve => {
          pendingHidden = { d, error: e, resolve };
          conflictListeners.forEach(f => f());
        });
        if (!chosen) return false;
        redirect = chosen;
        decision = undefined;
        const card = e.candidates.find(c => c.key === chosen)!;
        const patient = await db.patients.get(card.patientId);
        shown = { ...d, targets: d.targets?.map(t => card.dayMap[t.dayId] || !t.dayId
          ? { ...t, patientId: card.patientId, patient: patient ? patientLabel(patient) : card.label, dayId: card.dayMap[t.dayId] || '' }
          : t) };
        if (!shown.targets?.length) shown = { ...d, targets: [{ patientId: card.patientId, patient: card.label, dayId: '', date: '' }] };
        continue;
      }
      if (!(e instanceof DraftConflictError)) throw e;
      const choice = await new Promise<Choice>(resolve => {
        pendingConflict = { d: shown, error: e, resolve };
        conflictListeners.forEach(f => f());
      });
      if (choice === 'cancel') return false;
      decision = { choice, signature: e.signature };
    }
  }
}

function HiddenDialog() {
  const pending = useSyncExternalStore(subscribeConflict, () => pendingHidden, () => pendingHidden);
  if (!pending) return null;
  const choose = (c: HiddenChoice) => {
    const p = pendingHidden;
    pendingHidden = null;
    conflictListeners.forEach(f => f());
    p?.resolve(c);
  };
  return createPortal(<div className="ov failed-write-conflict no-print" data-failed-writes>
    <div className="sheet" role="dialog" aria-modal="true" aria-label="Карта скрыта как дубль">
      <h2>Карта скрыта как дубль</h2>
      <p><b>{failedTargetLabel(pending.d)}</b></p>
      <p>{pending.d.title}{failedWriteSummary(pending.d) ? ' — ' + failedWriteSummary(pending.d) : ''}</p>
      <p>{pending.error.candidates.length
        ? 'Выберите активную карту, в которую сохранить черновик за те же сутки, или отмените сохранение.'
        : 'Нет активной карты с открытыми сутками за ту же дату. Черновик останется в списке.'}</p>
      <div className="actions">
        {pending.error.candidates.map(c => <button type="button" className="btn sec" key={c.key} onClick={() => choose(c.key)}>Сохранить в карту: {c.label}</button>)}
        <button type="button" className="btn sec" onClick={() => choose(null)}>Отмена</button>
      </div>
    </div>
  </div>, document.body);
}

export function draftDayState(day: { id: string; closedAt?: string; archivedAt?: string } | undefined, currentDayId: string | null): string {
  if (!day) return '';
  if (day.archivedAt) return ' (скрыта как дубль)';
  if (day.closedAt) return ' (закрытые сутки)';
  return day.id === currentDayId ? ' (открытый лист)' : '';
}

function ConflictDialog() {
  const pending = useSyncExternalStore(subscribeConflict, getConflict, getConflict);
  if (!pending) return null;
  const choose = (c: Choice) => {
    const p = pendingConflict;
    pendingConflict = null;
    conflictListeners.forEach(f => f());
    p?.resolve(c);
  };
  return createPortal(<div className="ov failed-write-conflict no-print" data-failed-writes>
    <div className="sheet" role="dialog" aria-modal="true" aria-label="Какое значение оставить?">
      <h2>Какое значение оставить?</h2>
      <p><b>{failedTargetLabel(pending.d)}</b></p>
      {pending.error.conflicts.map((c, i) => <div key={i} className="failed-write-conflict-item">
        <b>{c.label}</b>
        <div>Сейчас в карте: <b>{c.current}</b></div>
        <div>В черновике: <b>{c.draft}</b></div>
      </div>)}
      <div className="actions">
        <button type="button" className="btn sec" onClick={() => choose('current')}>Оставить значение карты</button>
        <button type="button" className="btn pri" onClick={() => choose('draft')}>Записать значение черновика</button>
        <button type="button" className="btn sec" onClick={() => choose('cancel')}>Отмена — оставить оба</button>
      </div>
    </div>
  </div>, document.body);
}

export function SheetWriteError({ rootRef, title }: { rootRef: RefObject<HTMLDivElement | null>; title: string }) {
  const all = useFailedWrites();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const list = all.filter(d => {
    const r = failedWriteRoot(d.id);
    return !!r && r === rootRef.current;
  });
  useEffect(() => {
    const el = rootRef.current?.querySelector<HTMLElement>(':scope > .failed-write-inline');
    el?.scrollIntoView?.({ block: 'nearest' });
  }, [list.length, rootRef]);
  if (!list.length) return null;

  const retry = async () => {
    if (busy) return;
    setBusy(true); setError(null);
    try {
      const button = failedWriteButton(list[0].id);
      if (button?.isConnected && !button.disabled && rootRef.current?.contains(button)) {
        // Повторяем действие формы: оно берёт текущие значения и выполняет все проверки.
        button.click();
      } else {
        for (const d of list) if (!await saveWithChoice(d)) return;
        closeRoot(rootRef.current, title);
      }
    } catch (e) {
      setError(isStorageError(e) ? 'Места на устройстве всё ещё недостаточно.' : errorText(e));
    } finally {
      window.setTimeout(() => setBusy(false), 300);
    }
  };

  return <div className="failed-write-inline no-print" role="alert" data-failed-writes>
    <b>Не сохранено: на компьютере/планшете нет места.</b>
    {list.map(d => <div key={d.id}>{d.targets?.length ? failedTargetLabel(d) : ''}</div>)}
    {list.every(d => d.persisted !== 'memory')
      ? <div>{list.some(d => d.persisted === 'session')
        ? 'Значение осталось в этом окне и во временном хранилище этой вкладки. Не закрывайте вкладку: постоянное хранилище недоступно. Освободите место и повторите сохранение.'
        : 'Значение осталось в этом окне и в черновике. Освободите место и повторите сохранение.'}</div>
      : <MemoryWarning />}
    {error && <div>{error}</div>}
    <button type="button" className="btn pri" disabled={busy} onClick={() => void retry()}>Повторить сохранение</button>
  </div>;
}

export function FailedWritesPanel({ inline = false, currentDayId = null }: { inline?: boolean; currentDayId?: string | null }) {
  const all = useFailedWrites();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [collapsed, setCollapsed] = useState(false);
  const [lost, setLost] = useState(() => !inline && typeof window !== 'undefined' && takeLostMemoryNotice());
  const [current, setCurrent] = useState<{ dayId: string; patientId: string } | null>(null);

  const list = inline ? all : all.filter(d => !failedWriteRoot(d.id)?.isConnected);
  const dayIds = [...new Set(all.flatMap(d => (d.targets ?? []).map(t => t.dayId).filter(Boolean)))].join('\n');
  const dayStates = useLiveQuery(async () => {
    const out: Record<string, { id: string; closedAt?: string; archivedAt?: string }> = {};
    for (const id of dayIds ? dayIds.split('\n') : []) {
      const day = await db.days.get(id);
      if (day) {
        const patient = await db.patients.get(day.patientId);
        out[id] = { id, closedAt: day.closedAt, archivedAt: day.archivedAt || patient?.archivedAt };
      }
    }
    return out;
  }, [dayIds]);
  useEffect(() => { if (list.length === 0) { setCollapsed(false); setError(null); } }, [list.length]);
  useEffect(() => {
    if (inline) return;
    let alive = true;
    if (currentDayId) void db.days.get(currentDayId).then(d => {
      if (alive) setCurrent(d ? { dayId: currentDayId, patientId: d.patientId } : null);
    }).catch(() => {});
    return () => { alive = false; };
  }, [currentDayId, inline, all.length]);
  useEffect(() => {
    if (inline) return;
    for (const d of all) {
      if (!d.targets?.length || d.targets.some(t => !t.patient || (t.dayId && !t.date))) {
        // Старые черновики из предыдущей версии.
        if (!enrichAttempted.has(d.id)) { enrichAttempted.add(d.id); void enrichFailedWrite(d.id); }
      }
    }
  }, [all, inline]);

  const save = async (items: FailedWrite[]) => {
    if (busy) return;
    setBusy(true); setError(null);
    try {
      for (const d of items) {
        const root = failedWriteRoot(d.id);
        if (await saveWithChoice(d)) closeRoot(root, d.title);
      }
    } catch (e) {
      setError(isStorageError(e) ? 'Не сохранено: места на устройстве всё ещё недостаточно. Черновик оставлен.' : errorText(e));
    } finally { setBusy(false); }
  };

  const patientId = current && current.dayId === currentDayId ? current.patientId : null;
  const other = (d: FailedWrite) => !!currentDayId && !d.targets?.some(t => t.dayId === currentDayId || (!!patientId && t.patientId === patientId));
  const groups = new Map<string, { name: string; other: boolean; items: FailedWrite[] }>();
  for (const d of [...list].sort((a, b) => Number(other(a)) - Number(other(b)))) {
    const t = d.targets?.[0];
    const key = t?.patientId || t?.dayId || 'unknown';
    const g = groups.get(key) ?? { name: t?.patient || (t ? 'Пациент не указан' : d.ops.every(o => o.table === 'normSets' || o.table === 'refSets') ? 'Общие справочники' : 'Пациент не указан'), other: other(d), items: [] };
    g.items.push(d); groups.set(key, g);
  }
  const grouped = [...groups.entries()];
  const firstOther = grouped.find(([, g]) => g.other)?.[0];

  const lostNotice = lost ? <div className="failed-write-list failed-write-lost no-print" role="alert" data-failed-writes>
    <div>После перезагрузки пропали значения, которые не удалось сохранить ни в карту, ни в черновик. Проверьте карту и введите эти значения заново.</div>
    <button type="button" className="link" onClick={() => { dismissLostNotice(); setLost(false); }}>Понятно</button>
  </div> : null;
  const conflicts = !inline && typeof document !== 'undefined' ? <><ConflictDialog /><HiddenDialog /></> : null;
  if (!list.length) return <>{lostNotice}{conflicts}</>;

  return <>{lostNotice}{conflicts}<div className={inline ? 'failed-write-list' : 'failed-write-list failed-write-floating no-print'} role="alert" data-failed-writes>
    <div className="failed-write-head">
      <b>Не сохранено: {list.length}</b>
      {!inline && <button type="button" className="link" onClick={() => setCollapsed(v => !v)}>{collapsed ? 'Показать' : 'Свернуть'}</button>}
    </div>
    {!collapsed && <>
      {grouped.map(([key, g]) => <section key={key} data-other-patient={g.other ? 'true' : undefined}>
        {key === firstOther && <div className="muted failed-write-other">Другие пациенты — сохранятся в свои карты</div>}
        <h3>{g.name}</h3>
        <ul>
          {g.items.map(d => <li key={d.id}>
            <div>{d.targets?.filter(t => t.date).length
              ? d.targets.map((t, i) => <span key={i}>{i ? '; ' : ''}{t.patientId !== d.targets?.[0]?.patientId ? t.patient + ' · ' : ''}Сутки {t.date ? draftDate(t.date) : 'не указаны'}{draftDayState(dayStates?.[t.dayId], currentDayId)}</span>)
              : 'Без привязки к суткам'}</div>
            <div><b>{d.title}</b>{failedWriteSummary(d) ? ' — ' + failedWriteSummary(d) : ''}</div>
            {d.persisted === 'memory' && <MemoryWarning />}
            {d.persisted === 'session' && <div>Черновик хранится только в этой вкладке — не закрывайте её.</div>}
            <button type="button" className="link" disabled={busy} onClick={() => {
              if (window.confirm('Удалить несохранённое значение?\n' + failedTargetLabel(d) + '\n' + d.title + '\nВосстановить его будет невозможно.')) discardFailedWrite(d.id);
            }}>Удалить черновик</button>
          </li>)}
        </ul>
      </section>)}
      {error && <div>{error}</div>}
      <button type="button" className="btn pri" disabled={busy} onClick={() => void save(list)}>Сохранить снова</button>
    </>}
  </div></>;
}

const enrichAttempted = new Set<string>();

export function SheetDraftNotify() {
  useEffect(() => () => { queueMicrotask(refreshFailedWrites); }, []);
  return null;
}
