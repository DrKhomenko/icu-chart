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
