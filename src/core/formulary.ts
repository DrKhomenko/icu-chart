/**
 * Проверка «препарат в справочнике / вне справочника».
 * Справочник не пополняется из назначения. Дозы не подставляются.
 */
import { approved } from './approved';

export const OFF_FORMULARY_LABEL = 'вне справочника';

/** Те же торговые синонимы, что в наркозной карте: ведут к позициям формата «б». Цефтриаксон не входит. */
export const TRADE_SYNONYMS: Readonly<Record<string, string>> = {
  'Золетил': 'Тилетамин + золазепам (Золетил)',
  'Дексдомитор': 'Дексмедетомидин',
  'Антиседан': 'Атипамезол',
  'Церения': 'Маропитант',
};

export function normalizeDrugName(s: string): string {
  return s.trim().toLowerCase().replace(/ё/g, 'е').replace(/\s+/g, ' ');
}

function prefixMatch(candidate: string, officialOrTrade: string): boolean {
  const c = normalizeDrugName(candidate);
  const o = normalizeDrugName(officialOrTrade);
  if (!c || !o) return false;
  if (c === o) return true;
  return c.startsWith(`${o} `) || c.startsWith(`${o}-`) || c.startsWith(`${o}(`);
}

type CatalogItem = { name: string; synonyms?: readonly string[] };
function itemsOf(catalog: readonly CatalogItem[]): readonly CatalogItem[] {
  return catalog.length ? catalog : (approved.drugs as readonly CatalogItem[]);
}

/** Есть ли название (или его торговый синоним) в текущем справочнике (или в утверждённом, если список на устройстве пуст). */
export function isOffFormularyName(name: string, catalog: readonly CatalogItem[] = []): boolean {
  const n = name.trim();
  if (!n) return false;
  const items = itemsOf(catalog);
  if (items.some(d => prefixMatch(n, d.name) || !!d.synonyms?.some(s => prefixMatch(n, s)))) return false;
  for (const [trade, official] of Object.entries(TRADE_SYNONYMS)) {
    if (!prefixMatch(n, trade)) continue;
    if (items.some(d => normalizeDrugName(d.name) === normalizeDrugName(official))) return false;
  }
  return true;
}

export function labeledDrugName(name: string, catalog: readonly CatalogItem[] = []): string {
  const n = name.trim() || 'Без названия';
  return isOffFormularyName(name, catalog) ? `${n} (${OFF_FORMULARY_LABEL})` : n;
}
