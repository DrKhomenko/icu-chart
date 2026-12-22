// Поправка на серверное время: позволяет работать с ПК, у которого системная дата/время сдвинуты.
const STORAGE_KEY = 'icu.clockOffsetMs';
/** Расхождение меньше 30 с игнорируем, чтобы не было джиттера на устройствах с нормальными часами. */
export const CLOCK_SKEW_THRESHOLD_MS = 30_000;

function readStored(): number {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return 0;
    const n = Number(raw);
    return Number.isFinite(n) ? n : 0;
  } catch {
    return 0;
  }
}

let offsetMs = readStored();
const listeners = new Set<() => void>();

export const onClockChange = (f: () => void): (() => void) => {
  listeners.add(f);
  return () => { listeners.delete(f); };
};

export const clockOffsetMs = (): number => offsetMs;
export const clockNowMs = (): number => Date.now() + offsetMs;
export const clockNow = (): Date => new Date(clockNowMs());
export const clockIso = (): string => clockNow().toISOString();

function applyOffset(next: number): boolean {
  const prev = offsetMs;
  if ((next === 0 && prev === 0) || (next !== 0 && prev !== 0 && Math.abs(next - prev) < 5_000)) return false;
  offsetMs = next;
  try {
    if (next === 0) localStorage.removeItem(STORAGE_KEY);
    else localStorage.setItem(STORAGE_KEY, String(Math.round(next)));
  } catch { /* ignore */ }
  listeners.forEach(f => f());
  return true;
}

/** Откалибровать поправку по HTTP-заголовку Date с сервера. */
export function syncClockFromHeader(dateHeader: string | null | undefined, localNowMs = Date.now()): boolean {
  if (!dateHeader) return false;
  const serverMs = Date.parse(dateHeader);
  if (!Number.isFinite(serverMs)) return false;
  const raw = serverMs - localNowMs;
  return applyOffset(Math.abs(raw) < CLOCK_SKEW_THRESHOLD_MS ? 0 : raw);
}

export function resetClockOffsetForTest(ms = 0): void {
  offsetMs = ms;
  try {
    if (ms === 0) localStorage.removeItem(STORAGE_KEY);
    else localStorage.setItem(STORAGE_KEY, String(ms));
  } catch { /* ignore */ }
}
