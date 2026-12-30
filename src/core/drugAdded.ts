import { clinicClock } from './day';
// Препарат, добавленный в справочник вручную: обязательные инициалы того, кто добавил, и подпись «добавил АБ · 10.12.2026».
// Старым и утверждённым записям ничего не дописывается: без addedBy подписи нет.
import type { Drug } from './reference';

export const INITIALS_REQUIRED = 'Укажите инициалы — кто добавляет препарат';

/** Инициалы для записи: без крайних пробелов. Пустая строка (в т.ч. одни пробелы) — нельзя сохранять. */
export function cleanInitials(s: string | null | undefined): string {
  return (s ?? '').trim();
}

export function initialsOk(s: string | null | undefined): boolean {
  return cleanInitials(s) !== '';
}

function fmtDate(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const p = (n: number) => String(n).padStart(2, '0');
  return `${p(clinicClock(d).getDate())}.${p(clinicClock(d).getMonth() + 1)}.${clinicClock(d).getFullYear()}`;
}

/** «добавил АБ · 10.12.2026»; пусто, если запись не помечена (старая или утверждённая). */
export function addedByCaption(d: { addedBy?: string | null; addedAt?: string | null }): string {
  const by = cleanInitials(d.addedBy);
  if (!by) return '';
  const date = d.addedAt ? fmtDate(d.addedAt) : '';
  return date ? `добавил ${by} · ${date}` : `добавил ${by}`;
}

export const drugKey = (name: string) => name.trim().toLowerCase();

/**
 * Новые препараты из редактора справочника: помечает их инициалами и временем.
 * newBy: название препарата (в нижнем регистре) → инициалы, введённые в его новой строке.
 * Препараты, которые уже были в справочнике, и препараты из файла импорта не трогаются.
 */
export function stampNewDrugs(next: Drug[], previous: readonly { name: string }[], newBy: ReadonlyMap<string, string>, at: string): { drugs: Drug[]; missing: string[] } {
  const prev = new Set(previous.map(d => drugKey(d.name)));
  const missing: string[] = [];
  const drugs = next.map(d => {
    const k = drugKey(d.name);
    if (prev.has(k) || !newBy.has(k)) return d;
    const by = cleanInitials(newBy.get(k));
    if (!by) { missing.push(d.name); return d; }
    return { ...d, addedBy: by, addedAt: at };
  });
  return { drugs, missing };
}

/** «правил АБ · 10.12.2026»; пусто, если правок не было. */
export function editedByCaption(d: { editedBy?: string | null; editedAt?: string | null }): string {
  const by = cleanInitials(d.editedBy);
  if (!by) return '';
  const date = d.editedAt ? fmtDate(d.editedAt) : '';
  return date ? `правил ${by} · ${date}` : `правил ${by}`;
}

/** Помечает исправленные вручную препараты (по названию) инициалами и временем; без инициалов — все в missing, ничего не помечается. */
export function stampEditedDrugs(next: Drug[], edited: ReadonlySet<string>, by: string, at: string): { drugs: Drug[]; missing: string[] } {
  const who = cleanInitials(by);
  const hit = next.filter(d => edited.has(drugKey(d.name)));
  if (!who) return { drugs: next, missing: hit.map(d => d.name) };
  return { drugs: next.map(d => edited.has(drugKey(d.name)) ? { ...d, editedBy: who, editedAt: at } : d), missing: [] };
}

/** Поиск в справочнике по названию и торговым синонимам (без учёта регистра и ё/е). */
export function drugMatches(d: { name: string; synonyms?: readonly string[] }, q: string): boolean {
  const n = (s: string) => s.trim().toLowerCase().replace(/ё/g, 'е');
  const needle = n(q);
  if (!needle) return true;
  if (n(d.name).includes(needle)) return true;
  return !!d.synonyms?.some(s => n(s).includes(needle));
}
/** Если совпадение нашлось по торговому синониму (а не по основному названию) — вернуть этот синоним. */
export function matchedSynonym(d: { name: string; synonyms?: readonly string[] }, q: string): string | null {
  const n = (s: string) => s.trim().toLowerCase().replace(/ё/g, 'е');
  const needle = n(q);
  if (!needle || n(d.name).includes(needle)) return null;
  return d.synonyms?.find(s => n(s).includes(needle)) ?? null;
}
