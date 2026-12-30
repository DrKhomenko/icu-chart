import { clinicClock } from './day';
/** Три палаты доски ОРИТ. У старых пациентов поля нет: кошка и собака попадают в свою палату по виду, инфекция — только если её назначили. */
export const WARDS = [
  { id: 'cats', label: 'Кошачий' },
  { id: 'dogs', label: 'Собачий' },
  { id: 'infectious', label: 'Инфекция' },
] as const;
export type WardId = (typeof WARDS)[number]['id'];

export function isWard(s: string | undefined | null): s is WardId {
  return s === 'cats' || s === 'dogs' || s === 'infectious';
}
export function wardLabel(id: string | undefined | null): string {
  return WARDS.find(w => w.id === id)?.label ?? '';
}
export function wardOf(p: { ward?: string | null; species?: string | null }): WardId | '' {
  if (isWard(p.ward)) return p.ward;
  const s = (p.species ?? '').trim().toLowerCase();
  if (s.startsWith('кош') || s === 'cat' || s === 'feline') return 'cats';
  if (s.startsWith('соб') || s === 'dog' || s === 'canine') return 'dogs';
  return '';
}

/** Фильтр доски: «Все» или палата. Хранится только на этом устройстве. */
export type BoardWardFilter = 'all' | WardId;
export const BOARD_WARD_KEY = 'icu.boardWard';
export function readBoardWard(store: Pick<Storage, 'getItem'> | null | undefined = typeof localStorage !== 'undefined' ? localStorage : null): BoardWardFilter {
  try { const v = store?.getItem(BOARD_WARD_KEY); return v === 'all' || isWard(v) ? v : 'all'; } catch { return 'all'; }
}
export function saveBoardWard(v: BoardWardFilter, store: Pick<Storage, 'setItem'> | null | undefined = typeof localStorage !== 'undefined' ? localStorage : null): void {
  try { store?.setItem(BOARD_WARD_KEY, v); } catch { /* приватный режим */ }
}
export const NO_WARD_TEXT = 'стационар не указан';
/** Число пациентов: всего и по палатам. */
export function wardCounts(rows: { ward: WardId | '' }[]): Record<BoardWardFilter, number> {
  const c: Record<BoardWardFilter, number> = { all: rows.length, cats: 0, dogs: 0, infectious: 0 };
  for (const r of rows) if (r.ward) c[r.ward] += 1;
  return c;
}
/** Группы доски: палаты в порядке WARDS (пустые пропускаются), без палаты — последней группой. Порядок внутри группы сохраняется. */
export function wardGroups<T extends { ward: WardId | '' }>(rows: T[], filter: BoardWardFilter): { ward: WardId | ''; title: string; rows: T[] }[] {
  const ids: (WardId | '')[] = filter === 'all' ? [...WARDS.map(w => w.id), ''] : [filter, ''];
  return ids.map(id => ({ ward: id, title: id ? wardLabel(id) : 'Стационар не указан', rows: rows.filter(r => r.ward === id) })).filter(g => g.rows.length > 0);
}
/** Подпись палаты на карточке. */
export function wardTag(id: WardId | ''): { text: string; strong: boolean; icon: string; muted: boolean } {
  if (!id) return { text: NO_WARD_TEXT, strong: false, icon: '', muted: true };
  return { text: wardLabel(id), strong: id === 'infectious', icon: id === 'infectious' ? '☣' : '', muted: false };
}
const wl = (v: string) => wardLabel(v) || 'не указан';
const p2 = (n: number) => String(n).padStart(2, '0');
/** Перевод между стационарами из журнала правок (поле ward). Старое значение не затирается — оно в строке журнала. */
export function wardMoves<E extends { field: string; oldValue: string; newValue: string; at: string; authorInitials: string }>(edits: E[]): E[] {
  return edits.filter(e => e.field === 'ward' && e.oldValue !== e.newValue).sort((a, b) => a.at.localeCompare(b.at));
}
export function wardMoveText(e: { oldValue: string; newValue: string; at: string; authorInitials: string }): string {
  const d = new Date(e.at);
  const t = isNaN(+d) ? '' : p2(clinicClock(d).getDate()) + '.' + p2(clinicClock(d).getMonth() + 1) + ' ' + p2(clinicClock(d).getHours()) + ':' + p2(clinicClock(d).getMinutes());
  return ['стационар: ' + wl(e.oldValue) + ' → ' + wl(e.newValue), t, e.authorInitials].filter(Boolean).join(' · ');
}
