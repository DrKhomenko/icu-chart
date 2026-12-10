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
  return `${p(d.getDate())}.${p(d.getMonth() + 1)}.${d.getFullYear()}`;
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
