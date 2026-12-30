/** Сигнал «в базе появилась локальная правка»: по нему синхронизация запускается с задержкой. Без зависимостей, чтобы не было циклов импорта. */
const listeners = new Set<() => void>();
export const onLocalChange = (f: () => void) => { listeners.add(f); return () => { listeners.delete(f); }; };
export const notifyLocalChange = () => listeners.forEach(f => { try { f(); } catch { /* слушатель не должен ломать запись в базу */ } });

// Ошибки диска хранятся в памяти: на переполненный диск статус не записать.
export interface RuntimeSyncError { message: string; tech: string }
let storageDetail: string | null = null;
let unsavedError: RuntimeSyncError | null = null;
const faultListeners = new Set<() => void>();
const faultEmit = () => faultListeners.forEach(f => f());
export const subscribeFaults = (f: () => void) => { faultListeners.add(f); return () => { faultListeners.delete(f); }; };
export const getStorageDetail = () => storageDetail;
export const getUnsavedSyncError = () => unsavedError;
const DISK_KEY = 'icu.diskFull';
export function setStorageDetail(v: string | null) {
  let saved = false;
  if (v == null) {
    for (const get of [() => localStorage, () => sessionStorage]) { try { get().removeItem(DISK_KEY); } catch { /* ignore */ } }
  } else {
    try { localStorage.setItem(DISK_KEY, v); saved = true; } catch { /* следующее хранилище */ }
    if (!saved) { try { sessionStorage.setItem(DISK_KEY, v); } catch { /* признак остаётся в памяти */ } }
  }
  if (storageDetail !== v) {
    storageDetail = v;
    faultEmit();
  }
}
export function restoreStorageDetail() {
  if (storageDetail != null) return;
  for (const get of [() => localStorage, () => sessionStorage]) {
    try {
      const v = get().getItem(DISK_KEY);
      if (v) { storageDetail = v; faultEmit(); return; }
    } catch { /* ignore */ }
  }
}
export function setUnsavedSyncError(v: RuntimeSyncError | null) { if (unsavedError !== v) { unsavedError = v; faultEmit(); } }
