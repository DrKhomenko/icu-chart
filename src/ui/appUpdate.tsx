import { useSyncExternalStore } from 'react';
import { getFailedWrites } from '../db/failedWrites';

let available = false;
const listeners = new Set<() => void>();
const show = () => {
  if (available) return;
  available = true;
  listeners.forEach(l => l());
};
const subscribe = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; };
const get = () => available;

export const FLUSH_DRAFTS = 'icu:flush-drafts';

interface UpdateOptions {
  immediate: boolean;
  onNeedReload: () => void;
  onRegisteredSW: (url: string, registration?: ServiceWorkerRegistration) => void;
}

export function startAppUpdates(register: (o: UpdateOptions) => unknown): () => void {
  const cleanups: (() => void)[] = [];
  // Задаём onNeedReload: иначе autoUpdate сам перезагрузит страницу и закроет открытую форму.
  register({
    immediate: true,
    onNeedReload: show,
    onRegisteredSW: (_url, reg) => {
      if (!reg) return;
      const check = () => { void reg.update().catch(() => { /* нет сети — проверим в следующий раз */ }); };
      const timer = setInterval(check, 10 * 60 * 1000);
      const visible = () => { if (document.visibilityState === 'visible') check(); };
      const found = () => {
        const worker = reg.installing;
        if (!worker) return;
        const hadPrevious = !!(reg.active || reg.waiting);
        const changed = () => {
          if (worker.state === 'installed' && hadPrevious) show();
          if (worker.state === 'installed' || worker.state === 'redundant') worker.removeEventListener('statechange', changed);
        };
        worker.addEventListener('statechange', changed);
      };
      document.addEventListener('visibilitychange', visible);
      reg.addEventListener('updatefound', found);
      if (reg.waiting && reg.active) show();
      cleanups.push(() => {
        clearInterval(timer);
        document.removeEventListener('visibilitychange', visible);
        reg.removeEventListener('updatefound', found);
      });
    },
  });
  if (typeof navigator !== 'undefined' && navigator.serviceWorker) {
    const sw = navigator.serviceWorker;
    let controlled = !!sw.controller;
    const change = () => {
      if (controlled) show();
      controlled = !!sw.controller;
    };
    sw.addEventListener('controllerchange', change);
    cleanups.push(() => sw.removeEventListener('controllerchange', change));
  }
  return () => { cleanups.forEach(c => c()); available = false; };
}

export function reloadForUpdate(): void {
  window.dispatchEvent(new Event(FLUSH_DRAFTS));
  if (getFailedWrites().some(d => d.persisted === 'memory')) {
    window.alert('Есть несохранённые записи. Сохраните их, прежде чем обновлять страницу.');
    return;
  }
  if (document.querySelectorAll('[role="dialog"]').length > 0) {
    if (!window.confirm('Открыто окно ввода. Сначала сохраните или закройте его, чтобы данные не потерялись. Обновить страницу сейчас?')) return;
  }
  window.location.reload();
}

export function AppUpdateBanner() {
  const visible = useSyncExternalStore(subscribe, get, get);
  if (!visible) return null;
  return <div className="app-update no-print" role="status">
    <span>Доступна новая версия — обновите страницу</span>
    <button type="button" className="btn sec" onClick={reloadForUpdate}>Обновить</button>
  </div>;
}
