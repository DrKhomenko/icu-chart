import { isFixedMlUnit, isTabletUnit, tabMg } from './tablets';
// Мелкие справочники листа: слизистые (с цветом), стул, рвота, сознание, сотрудники. Значения вносит клиника.
export interface Staff {
  fullName: string; initials: string; role: string; /** Ушёл/скрыт: не показывается в выборе, старые отметки с его инициалами не меняются. */ archived?: boolean;
  /** Роль в ОРИТ. */ accessRole?: 'doctor' | 'assistant';
  /** Отделение / смена. */ department?: string;
  /** Телефон / контакт. */ phone?: string;
  note?: string;
}
export const ACCESS_ROLE_LABEL: Record<'doctor' | 'assistant', string> = { doctor: 'Врач', assistant: 'Ассистент' };
export const iniKey = (s: string) => s.replace(/[.\s]/g, '').toUpperCase();

/**
 * Свободные инициалы из ФИО, в порядке слов как введено (ФИО «Хоменко Александр» → «ХА»; тесты «Иван Петров» → «ИП»).
 * 2 буквы (первые буквы 1-го и 2-го слова) → 3 буквы с отчеством → 1-я буква + 2-я буква 2-го слова → 2-я буква 1-го слова + 1-я буква 2-го → цифры (ХА2, ХА3…).
 * Одно слово — первые две его буквы, затем цифры. Сравнение с занятыми — без учёта регистра.
 */
export function suggestInitials(fullName: string, takenInitials: Iterable<string>): string {
  const words = fullName.toUpperCase().match(/\p{L}+/gu) ?? [];
  if (!words.length) return '';
  const taken = new Set([...takenInitials].map(iniKey));
  const a = words[0]!, b = words[1], c = words[2];
  const cands = b
    ? [a[0] + b[0], ...(c ? [a[0] + b[0] + c[0]] : []), ...(b[1] ? [a[0] + b[0] + b[1]] : []), ...(a[1] ? [a[0] + a[1] + b[0]] : [])]
    : [a.slice(0, 2)];
  for (const x of cands) if (!taken.has(x)) return x;
  const base = cands[0];
  for (let n = 2; ; n++) if (!taken.has(base + n)) return base + n;
}

/** Сотрудник (активный или в архиве), у которого уже такие инициалы; null — свободно. */
export function initialsOwner(staff: readonly Staff[], initials: string, except = -1): Staff | null {
  const k = iniKey(initials);
  return k ? staff.find((m, i) => i !== except && iniKey(m.initials) === k) ?? null : null;
}
export function initialsTakenText(initials: string, owner: Staff): string {
  return `«${iniKey(initials)}» уже заняты: ${owner.fullName.trim() || owner.initials}${owner.archived ? ' (в архиве)' : ''}`;
}
export const activeStaff = (s: readonly Staff[]) => s.filter(m => !m.archived);
export interface Mucosa { name: string; color: string }
/** Описания слизистых — только названия и цвет плашки, редактируются в справочнике. Цифр и порогов нет. */
export const DEFAULT_MUCOSA: readonly Mucosa[] = [
  { name: 'Розовые', color: '#F4A6B0' },
  { name: 'Бледные', color: '#F1E4E1' },
  { name: 'Цианотичные', color: '#7C8CC4' },
  { name: 'Гиперемированные', color: '#E0525C' },
  { name: 'Желтушные', color: '#E6C84C' },
];
export const CRT_OPTIONS = ['<1 с', '1–2 с', '>2 с'] as const;
export const SIMPLE_LISTS = [
  { key: 'stool', rowId: 'stool', label: 'Стул' },
  { key: 'vomit', rowId: 'vomit', label: 'Рвота' },
  { key: 'mental', rowId: 'mental', label: 'Сознание / боль' },
] as const;
export type SimpleKey = (typeof SIMPLE_LISTS)[number]['key'];

/** «Слизистые / СНК»: значение хранится одной строкой «Розовые / 1–2 с». */
export function formatMucosa(mucosa: string, crt: string): string { return [mucosa, crt].filter(Boolean).join(' / '); }
export function parseMucosa(v: string): { mucosa: string; crt: string } {
  const t = v.trim(); if (!t) return { mucosa: '', crt: '' };
  const i = t.lastIndexOf(' / ');
  const isCrt = (x: string) => (CRT_OPTIONS as readonly string[]).includes(x);
  if (i >= 0) { const a = t.slice(0, i), b = t.slice(i + 3); return isCrt(b) ? { mucosa: a, crt: b } : { mucosa: t, crt: '' }; }
  return isCrt(t) ? { mucosa: '', crt: t } : { mucosa: t, crt: '' };
}
export function mucosaColor(list: readonly Mucosa[], name: string): string | null { return list.find(m => m.name.toLowerCase() === name.toLowerCase())?.color ?? null; }
export const crtShort = (c: string): string => c.replace(' с', '');

export const PM_YES = 'было';
export const PM_NO = 'не было';
export const isPmYes = (v: string) => v === '+' || v === PM_YES;
export const isPmNo = (v: string) => v === '−' || v === '-' || v === PM_NO;
/** Старые отметки «+» / «−» показываются словами. */
export function showPm(v: string): string { return isPmYes(v) ? PM_YES : isPmNo(v) ? PM_NO : v; }

export type RxPart = { kind: 'text' | 'nodose'; text: string };
export type RxLike = { doseMgKg: string; concentration: string; concUnit: string; route: string; frequency: string; doseMg?: string; tabQty?: string };
/** Части строки назначения: нет дозы — отдельный признак (в сетке янтарная плашка), остальное без значения — «—». */
export function rxParts(rx: RxLike): RxPart[] {
  let dose: RxPart;
  if (isTabletUnit(rx.concUnit)) {
    // Таблетки: «½ таб · 25 мг» (убираем повторные «мг»/«таб», если их ввели в поле).
    const q = (rx.tabQty ?? '').trim().replace(/\s*таб\.?$/i, '').trim();
    const mg = tabMg(rx).replace(/\s*мг\.?$/i, '').trim();
    dose = q || mg ? { kind: 'text', text: [q ? `${q} таб` : '', mg ? `${mg} мг` : ''].filter(Boolean).join(' · ') } : { kind: 'nodose', text: 'нет дозы' };
  } else if (isFixedMlUnit(rx.concUnit)) {
    const ml = rx.doseMgKg.trim().replace(/\s*мл\.?$/i, '').trim();
    dose = ml ? { kind: 'text', text: `${ml} мл` } : { kind: 'nodose', text: 'нет дозы' };
  } else dose = rx.doseMgKg.trim() ? { kind: 'text', text: `${rx.doseMgKg} мг/кг` } : { kind: 'nodose', text: 'нет дозы' };
  return [
    dose,
    { kind: 'text', text: rx.concentration.trim() ? `${rx.concentration} ${rx.concUnit}`.trim() : '—' },
    { kind: 'text', text: rx.route.trim() || '—' },
    { kind: 'text', text: rx.frequency.trim() || '—' },
  ];
}
export function rxLine(rx: RxLike): string { return rxParts(rx).map(p => p.text).join(' · '); }

/** Первые 4 пути кнопками; выбранный, если он не в четвёрке, тоже виден; остальные — за «ещё…». */
export function visibleRoutes(routes: readonly string[], selected: string, expanded: boolean, top = 4): { shown: string[]; hasMore: boolean } {
  if (expanded || routes.length <= top) return { shown: [...routes], hasMore: routes.length > top };
  const shown = routes.slice(0, top);
  if (selected && !shown.some(r => r.toLowerCase() === selected.toLowerCase())) {
    const extra = routes.find(r => r.toLowerCase() === selected.toLowerCase());
    if (extra) shown.push(extra);
  }
  return { shown, hasMore: routes.length > shown.length };
}
/** Путь введения для нового назначения: из справочника препарата, иначе последний использованный; только если он есть в справочнике путей. */
export function initialRoute(routes: readonly string[], last: string, drugDefault = ''): string {
  const has = (r: string) => !!r && routes.some(x => x.toLowerCase() === r.toLowerCase());
  return has(drugDefault) ? routes.find(x => x.toLowerCase() === drugDefault.toLowerCase())! : has(last) ? routes.find(x => x.toLowerCase() === last.toLowerCase())! : '';
}
/** Фактическая доза: число + выбранная единица; если уже есть буквы — как есть. */
export function doseWithUnit(text: string, unit: string): string { const t = text.trim(); if (!t) return ''; return /[A-Za-zА-Яа-я]/.test(t) ? t : `${t} ${unit}`.trim(); }

export const INFUSION_UNITS = ['мл/ч', 'мл/кг/ч', 'мкг/кг/мин'] as const;
/** Для мл/кг/ч — пересчёт в мл/ч по весу дня (простое умножение, без допущений). */
export function infusionMlPerHour(rate: string, unit: string, weightKg: number | null): number | null {
  if (unit !== 'мл/кг/ч' || !weightKg) return null;
  const n = Number(rate.replace(',', '.')); if (!isFinite(n) || n <= 0) return null;
  return Math.round(n * weightKg * 10) / 10;
}

/** Размер сжатого снимка: длинная сторона не больше max, без увеличения. */
export function fitSize(w: number, h: number, max: number): { w: number; h: number } {
  const k = Math.min(1, max / Math.max(w, h)); return { w: Math.max(1, Math.round(w * k)), h: Math.max(1, Math.round(h * k)) };
}
