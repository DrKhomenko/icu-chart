/** Масштаб сетки суток. Хранится только на этом устройстве. */
export type GridZoom = 'compact' | 'normal' | 'large';
export const GRID_ZOOM_KEY = 'icu.gridZoom';
export const GRID_ZOOMS: [GridZoom, string][] = [['compact', 'Компакт'], ['normal', 'Обычный'], ['large', 'Крупный']];
export function readGridZoom(store: Pick<Storage, 'getItem'> | null | undefined = typeof localStorage !== 'undefined' ? localStorage : null): GridZoom {
  try { const v = store?.getItem(GRID_ZOOM_KEY); return v === 'compact' || v === 'large' ? v : 'normal'; } catch { return 'normal'; }
}
export function saveGridZoom(v: GridZoom, store: Pick<Storage, 'setItem'> | null | undefined = typeof localStorage !== 'undefined' ? localStorage : null): void {
  try { store?.setItem(GRID_ZOOM_KEY, v); } catch { /* приватный режим */ }
}

/** Окно сетки: 6 часов или все сутки (клетки 0..23, с 12:00). */
export type GridWindow = 6 | 24;
export const GRID_WINDOW_KEY = 'icu.gridWindow';
export const PHONE_QUERY = '(max-width: 768px)';

export function readGridWindow(phone: boolean, store: Pick<Storage, 'getItem'> | null | undefined = typeof localStorage !== 'undefined' ? localStorage : null): GridWindow {
  try {
    const v = store?.getItem(GRID_WINDOW_KEY);
    if (v === '6') return 6;
    if (v === '24') return 24;
  } catch { /* приватный режим */ }
  return phone ? 6 : 24;
}
export function saveGridWindow(v: GridWindow, store: Pick<Storage, 'setItem'> | null | undefined = typeof localStorage !== 'undefined' ? localStorage : null): void {
  try { store?.setItem(GRID_WINDOW_KEY, String(v)); } catch { /* приватный режим */ }
}

const clampStart = (start: number): number => Math.max(0, Math.min(24 - 6, Math.trunc(Number.isFinite(start) ? start : 0)));

/** Начало окна из 6 часов: два часа до текущего и три после. */
export function windowStart(slot: number): number {
  const s = Math.max(0, Math.min(23, Math.trunc(Number.isFinite(slot) ? slot : 0)));
  return clampStart(s - 2);
}
export function shiftWindow(start: number, dir: -1 | 1): number {
  return clampStart(clampStart(start) + dir * 6);
}
export function windowSlots(start: number): number[] {
  const s = clampStart(start);
  return Array.from({ length: 6 }, (_, i) => s + i);
}
