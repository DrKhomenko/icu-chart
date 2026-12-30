import { useEffect, useRef, useState, type RefObject } from 'react';
import { applyDom, markRestoredDom, clearDraftMarks, draftScope, hhmm, isSaveButton, readDraft, removeDraft, sameDom, snapshotDom, writeDraft, type DomDraft } from './domDraft';
import { pushBackGuard } from './backGuard';

export function DraftBar({ t, onContinue, onDelete }: { t: number; onContinue: () => void; onDelete: () => void; pending?: boolean }) {
  return <div className="draftbar" role="status">
    <button type="button" className="draftbar-open" onClick={onContinue}>Восстановлен черновик · {hhmm(t)}</button>
    <button type="button" className="draftbar-x" aria-label="Сбросить черновик" onClick={onDelete}>×</button>
  </div>;
}

/** Черновик листа: пишет снимок формы на каждое изменение, при открытии предлагает восстановить. */
export function useSheetDraft(ref: RefObject<HTMLElement | null>, title: string, enabled: boolean) {
  const keyRef = useRef<string>('');
  const [offer, setOffer] = useState<{ t: number; d: DomDraft } | null>(null);
  const offerRef = useRef(offer); offerRef.current = offer;
  const [restoredNote, setRestoredNote] = useState<number | null>(null);
  const restoreRef = useRef<((d: DomDraft) => Promise<boolean>) | null>(null);
  const discardRef = useRef<(() => void) | null>(null);
  const restoring = useRef(false);

  useEffect(() => {
    const root = ref.current;
    if (!root || !enabled) return;
    const key = `${draftScope()}|${title}`;
    keyRef.current = key;
    let base: DomDraft | null = null;
    let applying = false;
    let saved = false;
    let alive = true;
    const stored = readDraft(key);
    // Пока сохранённый черновик не восстановлен или не сброшен, пустая форма его не перезаписывает.
    let pending = !!stored;
    const baseTimer = window.setTimeout(() => {
      if (!alive) return;
      base = snapshotDom(root);
      if (stored && !sameDom(stored, base)) setOffer({ t: stored.t, d: stored });
      else pending = false;
    }, 60);

    const capture = () => {
      if (!alive || applying || saved || pending || !base || offerRef.current) return;
      const s = snapshotDom(root);
      if (sameDom(s, base)) removeDraft(key);
      else writeDraft(key, s);
    };
    let deb = 0;
    const later = () => { window.clearTimeout(deb); deb = window.setTimeout(capture, 0); };
    const onClick = (e: Event) => {
      const b = (e.target as HTMLElement | null)?.closest('button');
      if (!pending && b && root.contains(b) && !b.closest('.draftbar') && isSaveButton(b) && !b.disabled) {
        saved = true;
        // если лист не закрылся (проверка не прошла, переход к следующему часу) — продолжаем вести черновик
        window.setTimeout(() => { if (alive) { saved = false; capture(); } }, 1200);
      }
      later();
    };
    restoreRef.current = async d => {
      if (applying) return false;
      applying = true;
      window.clearTimeout(deb);
      try {
        await applyDom(root, d);
        await new Promise(r => window.setTimeout(r, 0));
        if (!alive) return false;
        markRestoredDom(root, base, d);
        // Исходный черновик оставляем, если восстановить все значения не удалось.
        const ok = sameDom(snapshotDom(root), d);
        if (ok) pending = false;
        return ok;
      } catch {
        return false;
      } finally {
        applying = false;
      }
    };
    discardRef.current = () => { pending = false; removeDraft(key); };

    root.addEventListener('input', later, true);
    root.addEventListener('change', later, true);
    root.addEventListener('click', onClick, true);
    const onHide = () => capture();
    window.addEventListener('pagehide', onHide);
    window.addEventListener('icu:flush-drafts', onHide);
    return () => {
      alive = false;
      restoreRef.current = null;
      discardRef.current = null;
      window.clearTimeout(baseTimer); window.clearTimeout(deb);
      root.removeEventListener('input', later, true);
      root.removeEventListener('change', later, true);
      root.removeEventListener('click', onClick, true);
      window.removeEventListener('pagehide', onHide);
      window.removeEventListener('icu:flush-drafts', onHide);
      if (saved) removeDraft(key);
    };
  }, [ref, title, enabled]);

  const cont = async () => {
    const root = ref.current;
    if (!offer || !root || !restoreRef.current || restoring.current) return;
    restoring.current = true;
    try {
      if (await restoreRef.current(offer.d)) {
        setOffer(null);
        setRestoredNote(offer.t);
      } else {
        window.alert('Черновик восстановлен не полностью. Сохранённый черновик остался без изменений.');
      }
    } finally { restoring.current = false; }
  };
  const del = () => { discardRef.current?.(); setOffer(null); setRestoredNote(null); if (ref.current) clearDraftMarks(ref.current); };
  return { offer, restoredNote, cont, del, dismissNote: () => setRestoredNote(null) };
}

export function useBackGuard(onClose: () => void, enabled = true) {
  const ref = useRef(onClose); ref.current = onClose;
  useEffect(() => {
    if (!enabled) return;
    return pushBackGuard(() => ref.current());
  }, [enabled]);
}
