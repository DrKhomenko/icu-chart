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
export function setStorageDetail(v: string | null) { if (storageDetail !== v) { storageDetail = v; faultEmit(); } }
export function setUnsavedSyncError(v: RuntimeSyncError | null) { if (unsavedError !== v) { unsavedError = v; faultEmit(); } }
