// Справочник норм: границы «от» и «до» по группам. Поставляется пустым — цифры вносит клиника.
// Выход за границу только подсвечивается; на тяжесть пациента это не влияет.
export type NormGroup = 'dog' | 'cat' | 'puppy' | 'kitten';
export const NORM_GROUPS: readonly { id: NormGroup; label: string }[] = [
  { id: 'dog', label: 'Собака' }, { id: 'cat', label: 'Кошка' }, { id: 'puppy', label: 'Щенок' }, { id: 'kitten', label: 'Котёнок' },
];
export const NORM_PARAMS: readonly { key: string; label: string; unit: string }[] = [
  { key: 'temp', label: 'Температура', unit: '°C' },
  { key: 'pulse', label: 'Пульс', unit: 'уд/мин' },
  { key: 'rr', label: 'ЧДД', unit: 'в мин' },
  { key: 'sys', label: 'САД', unit: 'мм рт. ст.' },
  { key: 'dia', label: 'ДАД', unit: 'мм рт. ст.' },
  { key: 'map', label: 'МАД', unit: 'мм рт. ст.' },
];
export interface Limit { min: string; max: string }
export interface GroupNorms { source: string; approvedOn: string; limits: Record<string, Limit> }
export type NormsData = Record<NormGroup, GroupNorms>
export interface NormSet { id: string; version: number; createdAt: string; authorInitials: string; deviceId: string; data: NormsData }
export type Flag = 'up' | 'down';

export function emptyNorms(): NormsData {
  const out = {} as NormsData;
  for (const g of NORM_GROUPS) {
    const limits: Record<string, Limit> = {};
    for (const p of NORM_PARAMS) limits[p.key] = { min: '', max: '' };
    out[g.id] = { source: '', approvedOn: '', limits };
  }
  return out;
}
/** Группа по умолчанию — по виду; врач может выбрать щенка/котёнка в шапке. «Другое» — без группы. */
export function defaultGroup(species: string | undefined): NormGroup | '' {
  return species === 'собака' ? 'dog' : species === 'кошка' ? 'cat' : '';
}
export function groupOf(day: { normGroup?: string } | null | undefined, species: string | undefined): NormGroup | '' {
  const g = day?.normGroup;
  return g === 'dog' || g === 'cat' || g === 'puppy' || g === 'kitten' ? g : defaultGroup(species);
}
export function groupLabel(g: NormGroup | ''): string { return NORM_GROUPS.find(x => x.id === g)?.label ?? 'не задана'; }
export function numOf(s: string | null | undefined): number | null {
  const t = String(s ?? '').trim().replace(',', '.');
  if (!t) return null;
  const n = Number(t);
  return isFinite(n) ? n : null;
}
/** Пустая граница не проверяется. Само значение на границе — в норме. */
export function checkLimit(value: number | null, limit?: Limit): Flag | null {
  if (value == null || !limit) return null;
  const lo = numOf(limit.min), hi = numOf(limit.max);
  if (lo != null && value < lo) return 'down';
  if (hi != null && value > hi) return 'up';
  return null;
}
type Val = string | { sys: string; dia: string; map: string; mapManual: boolean } | null;
/** Флаги значения строки мониторинга; ключи — как в NORM_PARAMS. */
export function flagsFor(rowId: string, value: Val, data: NormsData | undefined, group: NormGroup | ''): Record<string, Flag> {
  const out: Record<string, Flag> = {};
  if (!data || !group || value == null) return out;
  const limits = data[group]?.limits ?? {};
  const put = (k: string, v: string) => { const f = checkLimit(numOf(v), limits[k]); if (f) out[k] = f; };
  if (typeof value === 'object') { put('sys', value.sys); put('dia', value.dia); put('map', value.map); }
  else if (rowId in limits && ['temp', 'pulse', 'rr'].includes(rowId)) put(rowId, value);
  return out;
}
export interface NormChange { field: string; oldValue: string; newValue: string }
/** Что изменилось между версиями — для журнала правок. */
export function diffNorms(a: NormsData, b: NormsData): NormChange[] {
  const out: NormChange[] = [];
  const add = (field: string, o: string, n: string) => { if (o !== n) out.push({ field, oldValue: o, newValue: n }); };
  for (const g of NORM_GROUPS) {
    add(`${g.id}.источник`, a[g.id].source, b[g.id].source);
    add(`${g.id}.дата утверждения`, a[g.id].approvedOn, b[g.id].approvedOn);
    for (const p of NORM_PARAMS) {
      add(`${g.id}.${p.key}.от`, a[g.id].limits[p.key]?.min ?? '', b[g.id].limits[p.key]?.min ?? '');
      add(`${g.id}.${p.key}.до`, a[g.id].limits[p.key]?.max ?? '', b[g.id].limits[p.key]?.max ?? '');
    }
  }
  return out;
}
/** Ошибка границ: не число или «от» больше «до». */
export function validateNorms(d: NormsData): string | null {
  for (const g of NORM_GROUPS) for (const p of NORM_PARAMS) {
    const l = d[g.id].limits[p.key]; if (!l) continue;
    for (const s of [l.min, l.max]) if (s.trim() && numOf(s) == null) return `${g.label}, ${p.label}: нужно число`;
    const lo = numOf(l.min), hi = numOf(l.max);
    if (lo != null && hi != null && lo > hi) return `${g.label}, ${p.label}: «от» больше «до»`;
  }
  return null;
}
