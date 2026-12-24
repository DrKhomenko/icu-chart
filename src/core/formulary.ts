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

/** Опечатки и варианты написания из назначений → название, которое есть в справочнике. Записи назначений не меняются. */
export const NAME_VARIANTS: Readonly<Record<string, string>> = {
  'преднизалон': 'Преднизолон',
  'гапентин': 'Габапентин',
  'маропитал': 'Маропиталь',
  'маропииталь': 'Маропиталь',
  'метоклопрапид': 'Метоклопрамид',
  'ондасетрон': 'Ондансетрон',
  'цианкобаламин': 'Цианокобаламин',
  'клопридогрель': 'Клопидогрел',
  'клопидогрель': 'Клопидогрел',
  'токоферол': 'Витамин Е',
  'ветмедин 1,25': 'Ветмедин таб. 1,25 мг',
  'витамин е маслянный раствор': 'Витамин Е',
  'l-тироксин-100': 'L-Тироксин таб. 100 мкг',
};

function shortNameOf(candidate: string, officialOrTrade: string): boolean {
  const c = normalizeDrugName(candidate);
  const o = normalizeDrugName(officialOrTrade);
  if (c.length < 4 || !o.startsWith(c)) return false;
  return /^[\s,(\/-]/.test(o.slice(c.length));
}

type CatalogItem = { name: string; synonyms?: readonly string[]; concentration?: string; concUnit?: string };

/** Форма и дозировка из назначения: концентрация и её единица («250», «мг/таб»). */
export type RxStrength = { concentration?: string; concUnit?: string };

function numOf(s: string | undefined): string {
  const m = (s ?? '').replace(',', '.').match(/\d+(?:\.\d+)?/);
  return m ? String(Number(m[0])) : '';
}

/** Совпадает ли дозировка назначения с позицией справочника. Пустая концентрация назначения не противоречит. */
function strengthFits(rx: RxStrength | undefined, d: CatalogItem): boolean {
  const c = numOf(rx?.concentration);
  if (!rx || !c) return true;
  if (d.concentration === undefined) return true;
  if (numOf(d.concentration) !== c) return false;
  const u = normalizeDrugName(rx.concUnit ?? '');
  return !u || !d.concUnit || normalizeDrugName(d.concUnit) === u;
}
function itemsOf(catalog: readonly CatalogItem[]): readonly CatalogItem[] {
  return catalog.length ? catalog : (approved.drugs as readonly CatalogItem[]);
}

/** Есть ли название (или его торговый синоним) в текущем справочнике (или в утверждённом, если список на устройстве пуст). */
export function isOffFormularyName(name: string, catalog: readonly CatalogItem[] = [], strength?: RxStrength): boolean {
  const n = name.trim();
  if (!n) return false;
  const items = itemsOf(catalog);
  if (items.some(d => prefixMatch(n, d.name) || !!d.synonyms?.some(s => prefixMatch(n, s)))) return false;
  // Короткое имя из назначения («Витамин Е») — начало названия справочника («Витамин Е 10% масляный р-р»).
  // Короткое имя совпадает, только если форма и дозировка назначения есть у этой позиции справочника
  // («Урсофальк» 250 мг/таб не совпадает ни с суспензией, ни с капсулами 300 мг).
  if (items.some(d => (shortNameOf(n, d.name) || !!d.synonyms?.some(s => shortNameOf(n, s))) && strengthFits(strength, d))) return false;
  const alias = NAME_VARIANTS[normalizeDrugName(n)];
  if (alias && items.some(d => (prefixMatch(alias, d.name) || shortNameOf(alias, d.name) || !!d.synonyms?.some(s => prefixMatch(alias, s) || shortNameOf(alias, s))) && strengthFits(strength, d))) return false;
  for (const [trade, official] of Object.entries(TRADE_SYNONYMS)) {
    if (!prefixMatch(n, trade)) continue;
    if (items.some(d => normalizeDrugName(d.name) === normalizeDrugName(official))) return false;
  }
  return true;
}

export function labeledDrugName(name: string, catalog: readonly CatalogItem[] = [], strength?: RxStrength): string {
  const n = name.trim() || 'Без названия';
  return isOffFormularyName(name, catalog, strength) ? `${n} (${OFF_FORMULARY_LABEL})` : n;
}
