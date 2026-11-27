/** Сигнал «в базе появилась локальная правка»: по нему синхронизация запускается с задержкой. Без зависимостей, чтобы не было циклов импорта. */
const listeners = new Set<() => void>();
export const onLocalChange = (f: () => void) => { listeners.add(f); return () => { listeners.delete(f); }; };
export const notifyLocalChange = () => listeners.forEach(f => { try { f(); } catch { /* слушатель не должен ломать запись в базу */ } });
