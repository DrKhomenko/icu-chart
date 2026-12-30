import { useEffect, useState, useSyncExternalStore, type RefObject } from 'react';
import { retryFailedWrite } from '../db/db';
import { discardFailedWrite, failedWriteButton, failedWriteRoot, failedWriteSummary, getFailedWrites, refreshFailedWrites, subscribeFailedWrites, type FailedWrite } from '../db/failedWrites';
import { isStorageError } from '../sync/core';
import { errorText } from './errorText';
import { draftScope, removeDraft } from './domDraft';

export function useFailedWrites() {
  return useSyncExternalStore(subscribeFailedWrites, getFailedWrites, getFailedWrites);
}

const MemoryWarning = () => <div><b>значение не сохранено — не закрывайте и не перезагружайте</b></div>;

function closeRoot(root: HTMLElement | null, title: string) {
  if (!root?.isConnected) return;
  removeDraft(draftScope() + '|' + title);
  const close = [...root.querySelectorAll<HTMLButtonElement>(':scope > .sh button')].find(b => b.textContent?.trim() === 'Закрыть');
  close?.click();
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
        for (const d of list) await retryFailedWrite(d.id);
        closeRoot(rootRef.current, title);
      }
    } catch (e) {
      setError(isStorageError(e) ? 'Места на устройстве всё ещё недостаточно.' : errorText(e));
    } finally {
      window.setTimeout(() => setBusy(false), 300);
    }
  };

  return <div className="failed-write-inline no-print" role="alert" data-failed-writes>
    <b>Не сохранено: на устройстве нет места.</b>
    {list.every(d => d.persisted !== 'memory')
      ? <div>Значение осталось в этом окне и в черновике. Освободите место и повторите сохранение.</div>
      : <MemoryWarning />}
    {error && <div>{error}</div>}
    <button type="button" className="btn pri" disabled={busy} onClick={() => void retry()}>Повторить сохранение</button>
  </div>;
}

export function FailedWritesPanel({ inline = false }: { inline?: boolean }) {
  const all = useFailedWrites();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [collapsed, setCollapsed] = useState(false);

  const list = inline ? all : all.filter(d => !failedWriteRoot(d.id)?.isConnected);
  useEffect(() => { if (list.length === 0) { setCollapsed(false); setError(null); } }, [list.length]);
  if (!list.length) return null;

  const save = async (items: FailedWrite[]) => {
    if (busy) return;
    setBusy(true); setError(null);
    try {
      for (const d of items) {
        const root = failedWriteRoot(d.id);
        await retryFailedWrite(d.id);
        closeRoot(root, d.title);
      }
    } catch (e) {
      setError(isStorageError(e) ? 'Не сохранено: места на устройстве всё ещё недостаточно. Черновик оставлен.' : errorText(e));
    } finally { setBusy(false); }
  };

  return <div className={inline ? 'failed-write-list' : 'failed-write-list failed-write-floating no-print'} role="alert" data-failed-writes>
    <div className="failed-write-head">
      <b>Не сохранено: {list.length}</b>
      {!inline && <button type="button" className="link" onClick={() => setCollapsed(v => !v)}>{collapsed ? 'Показать' : 'Свернуть'}</button>}
    </div>
    {!collapsed && <>
      <ul>
        {list.map(d => <li key={d.id}>
          <div><b>{d.title}</b>{failedWriteSummary(d) ? ' — ' + failedWriteSummary(d) : ''}</div>
          {d.persisted === 'memory' && <MemoryWarning />}
          <button type="button" className="link" disabled={busy} onClick={() => {
            if (window.confirm('Удалить несохранённое значение? Восстановить его будет невозможно.')) discardFailedWrite(d.id);
          }}>Удалить черновик</button>
        </li>)}
      </ul>
      {error && <div>{error}</div>}
      <button type="button" className="btn pri" disabled={busy} onClick={() => void save(list)}>Сохранить снова</button>
    </>}
  </div>;
}

export function SheetDraftNotify() {
  useEffect(() => () => { queueMicrotask(refreshFailedWrites); }, []);
  return null;
}
