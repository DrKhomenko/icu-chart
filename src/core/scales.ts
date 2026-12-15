// Содержимое шкал — строго из reference/scales.json (icu-scales v1). Ничего не додумываем.
import data from '../reference/scales.json';

export type ScaleSpecies = 'dog' | 'cat';
export type ScoringMode = 'single_row_select' | 'single_select' | 'sum_of_items';

export interface ScaleOption { score: number | null; text_en: string; text_ru: string }
export interface ScaleItem { id: string; label_en: string; label_ru: string; options: ScaleOption[] }
export interface ScaleThreshold { min: number; max: number; meaning_en: string; meaning_ru: string }
export interface ScaleSpecial { id: string; text_en: string; text_ru: string }
export interface ScaleSource { citation: string; doi: string | null; pmid: number | string | null; urls: string[] }
export interface ScaleDef {
  id: string;
  name: string;
  name_ru: string;
  species: ScaleSpecies[];
  kind: string;
  scoring_mode: ScoringMode;
  selection_rule_ru?: string;
  scoring_rule_ru?: string;
  species_note_ru?: string;
  items: ScaleItem[];
  special_states?: ScaleSpecial[];
  totalMin: number;
  totalMax: number;
  normalized_cutoff?: number;
  thresholds: ScaleThreshold[];
  threshold_note_ru?: string;
  footnotes?: { mark: string; text_en: string; text_ru: string }[];
  caveats_ru?: string[];
  source: ScaleSource;
  license_note?: string;
}

if ((data as { format?: string }).format !== 'icu-scales') throw new Error('справочник шкал: неожиданный формат');

export const SCALES: readonly ScaleDef[] = (data as { scales: ScaleDef[] }).scales;

export const DOCTOR_DECIDES = 'Шкала помогает в оценке. Решение принимает врач.';
/** Требуемая Клиникой отдельная строка источника FGS. */
export const FGS_ATTRIBUTION = 'Evangelista et al. 2019, CC BY 4.0';
/** Требуемая сноска у порога mGCS. */
export const MGCS_CAT_FOOTNOTE = 'для кошек не валидирована';
/** Требуемая сноска у порога CSU при балле ≥ 2. */
export const CSU_REASSESS_FOOTNOTE = 'пересмотреть анальгезию';

export function isCsuScale(id: string): boolean {
  return id === 'csu_canine_acute_pain' || id === 'csu_feline_acute_pain';
}

export function patientSpecies(species?: string): ScaleSpecies | null {
  const s = (species ?? '').trim().toLowerCase();
  if (!s) return null;
  if (s.startsWith('соб') || s === 'dog' || s === 'canine') return 'dog';
  if (s.startsWith('кош') || s === 'cat' || s === 'feline') return 'cat';
  return null;
}

/** Шкалы, которые показываем этому виду. mGCS — и кошкам, со сноской «для кошек не валидирована». */
export function scalesForSpecies(species?: string): ScaleDef[] {
  const sp = patientSpecies(species);
  return SCALES.filter(sc => {
    if (sc.id === 'modified_glasgow_coma_scale') return true;
    if (sp == null) return true;
    return sc.species.includes(sp);
  });
}

export function scaleById(id: string): ScaleDef | undefined {
  return SCALES.find(s => s.id === id);
}

export type ScaleAnswer = number | null; // null = «оценить невозможно» (FGS)

export interface ScaleAssessment {
  scaleId: string;
  /** Итог в сырых баллах; null — особая ситуация (сон / не разбудить) или нечего считать. */
  total: number | null;
  totalMax: number;
  normalized?: number | null;
  aboveCutoff?: boolean | null;
  specialState?: string;
  answers: Record<string, ScaleAnswer>;
  /** Быстрая запись: врач ввёл итоговый балл без пунктов. */
  quick?: boolean;
}

export type SeverityTone = 'bad' | 'mid' | 'good' | '';
/** Цвет полосы итога по тексту порога из справочника. Пусто — итога ещё нет. */
export function severityTone(scale: ScaleDef, total: number | null): SeverityTone {
  if (total == null) return '';
  const th = thresholdFor(scale, total);
  if (!th) return '';
  const text = `${th.meaning_ru} ${th.meaning_en}`.toLowerCase();
  if (/не выше порога|благоприят|normal, no action|норма,|идеал/.test(text)) return 'good';
  if (/grave|тяжёл|выше порога|rescue|дополнительн/.test(text)) return 'bad';
  if (/guarded|осторож|poor/.test(text)) return 'mid';
  const i = scale.thresholds.indexOf(th);
  const n = scale.thresholds.length;
  if (n <= 1) return '';
  const lowIsBad = scale.id === 'modified_glasgow_coma_scale';
  const idx = lowIsBad ? i : n - 1 - i;
  if (idx === 0) return 'bad';
  if (idx === n - 1) return 'good';
  return 'mid';
}

/** Шкалы боли, которые можно открыть из меню листа. */
export const PAIN_SCALE_IDS = ['csu_canine_acute_pain', 'csu_feline_acute_pain', 'feline_grimace_scale'] as const;
export const CONSCIOUSNESS_SCALE_ID = 'modified_glasgow_coma_scale';
export function painScalesFor(species?: string): ScaleDef[] {
  const ids = PAIN_SCALE_IDS as readonly string[];
  return scalesForSpecies(species).filter(s => ids.includes(s.id));
}

export function thresholdFor(scale: ScaleDef, total: number | null): ScaleThreshold | undefined {
  if (total == null || !Number.isFinite(total)) return undefined;
  return scale.thresholds.find(t => total >= t.min && total <= t.max);
}

/** Сноски к порогу, которые Клиника просила показать дословно, плюс сноски из JSON. */
export function thresholdFootnotes(scale: ScaleDef, total: number | null, species?: string): string[] {
  const out: string[] = [];
  if (isCsuScale(scale.id) && total != null && total >= 2) out.push(CSU_REASSESS_FOOTNOTE);
  // Сноска mGCS — только у кошки, как просила Клиника.
  if (scale.id === 'modified_glasgow_coma_scale' && patientSpecies(species) === 'cat') out.push(MGCS_CAT_FOOTNOTE);
  // сноски чарта, относящиеся к выбранному баллу (например BCS кошки 6/9)
  if (scale.footnotes) {
    for (const f of scale.footnotes) {
      if (scale.id === 'wsava_bcs_cat_9' && f.mark === '*' && total === 6) out.push(f.text_ru);
      else if (scale.id !== 'wsava_bcs_cat_9') out.push(f.text_ru);
    }
  }
  return out;
}

function optionScores(item: ScaleItem, answer: ScaleAnswer): number | null | undefined {
  if (answer === undefined) return undefined;
  const hit = item.options.find(o => o.score === answer);
  return hit ? hit.score : undefined;
}

/** Считает итог строго по правилам scoring_mode из JSON. Неполный ввод — null. */
export function scoreAssessment(scale: ScaleDef, answers: Record<string, ScaleAnswer>, specialState?: string): ScaleAssessment {
  const base = { scaleId: scale.id, totalMax: scale.totalMax, answers: { ...answers }, specialState };
  if (specialState) return { ...base, total: null, normalized: null, aboveCutoff: null };

  if (scale.scoring_mode === 'single_row_select' || scale.scoring_mode === 'single_select') {
    const raw = scale.items.map(i => answers[i.id]).find(v => v !== undefined);
    if (raw === undefined) return { ...base, total: null };
    const item = scale.items.find(i => answers[i.id] === raw) ?? scale.items[0];
    const hit = item.options.find(o => o.score === raw);
    if (!hit || hit.score == null) return { ...base, total: null };
    return { ...base, total: hit.score };
  }

  // sum_of_items
  const scored: number[] = [];
  const counted: number[] = [];
  for (const item of scale.items) {
    if (!(item.id in answers)) return { ...base, total: null, normalized: null, aboveCutoff: null };
    const a = answers[item.id];
    const opt = item.options.find(o => o.score === a);
    if (!opt) return { ...base, total: null, normalized: null, aboveCutoff: null };
    if (opt.score == null) continue; // FGS «оценить невозможно»
    scored.push(opt.score);
    counted.push(opt.score);
  }
  if (scale.id === 'feline_grimace_scale') {
    if (counted.length === 0) return { ...base, total: null, normalized: null, aboveCutoff: null };
    const sum = counted.reduce((a, b) => a + b, 0);
    const denom = 2 * counted.length;
    const normalized = sum / denom;
    const cutoff = scale.normalized_cutoff;
    const above = cutoff == null ? null : normalized > cutoff;
    return { ...base, total: sum, totalMax: denom, normalized, aboveCutoff: above };
  }
  if (scored.length !== scale.items.length) return { ...base, total: null };
  const total = scored.reduce((a, b) => a + b, 0);
  return { ...base, total };
}

export function formatTotal(scale: ScaleDef, a: ScaleAssessment): string {
  if (a.specialState) {
    const st = scale.special_states?.find(s => s.id === a.specialState);
    return st?.text_ru ?? a.specialState;
  }
  if (a.total == null) return 'не завершена';
  if (scale.id === 'feline_grimace_scale' && a.normalized != null) {
    const n = String(a.normalized).replace('.', ',');
    return `${a.total}/${a.totalMax} (норм. ${n})`;
  }
  return `${a.total}/${a.totalMax}`;
}

/** Текст под итогом в окне и в истории: только meaning_ru и короткие сноски, без рабочих заметок сверки. */
export function resultDetails(scale: ScaleDef, a: ScaleAssessment, species?: string): { meaning: string; footnotes: string[] } {
  if (a.specialState || a.total == null) return { meaning: '', footnotes: [] };
  return {
    meaning: thresholdFor(scale, a.total)?.meaning_ru ?? '',
    footnotes: thresholdFootnotes(scale, a.total, species),
  };
}

export function eventSummary(scale: ScaleDef, a: ScaleAssessment, species?: string): string {
  const head = `${scale.name_ru}: ${formatTotal(scale, a)}`;
  const { meaning, footnotes } = resultDetails(scale, a, species);
  return [head, meaning, ...footnotes].filter(Boolean).join(' · ');
}

export const sourceLine = (scale: ScaleDef): string => scale.source.citation;

export function sourceUrl(scale: ScaleDef): string | undefined {
  return scale.source.urls?.[0];
}
