import { clinicClock } from './day';
// Бланк анализов в стиле IDEXX In-House Laboratory: одна модель для экрана и PDF.
// Нормы берутся только из двух источников: референс, распознанный с бланка прибора и подтверждённый врачом
// (LabItem.ref), или утверждённая клиникой таблица (reference/lab-norms.json). Своих норм здесь нет.
import type { LabAnalyzer, LabItem, LabPanel } from './lab';
import { labKindLabel } from './labCatalog';
import labNormsJson from '../reference/lab-norms.json';

export type LabSpecies = 'dog' | 'cat';
export interface LabNormLimit { min: string; max: string; unit?: string }
export interface LabNormsTable {
  version: number; source: string; approvedOn: string; approvedBy: string;
  analyzers: Partial<Record<LabAnalyzer, Partial<Record<LabSpecies, Record<string, LabNormLimit>>>>>;
}
export const CLINIC_LAB_NORMS: LabNormsTable = labNormsJson as unknown as LabNormsTable;

export type LabStatus = 'normal' | 'high' | 'low' | 'noref' | 'error' | 'text';
export interface LabBlankRow {
  code: string;
  /** Значение как напечатано, десятичная запятая. */
  value: string;
  unit: string;
  /** «6–17», «< 10» или '' (нет нормы). */
  refText: string;
  refSource: 'blank' | 'clinic' | '';
  status: LabStatus;
  word: '' | 'ВЫШЕ' | 'НИЖЕ';
  arrow: '' | '↑' | '↓';
  /** Позиция метки 0…1 по ширине трёх отрезков; null — шкалу не рисуем. */
  pos: number | null;
}
export interface LabBlankSection { title: string; device: string; rows: LabBlankRow[] }
export interface LabBlankModel { patientName: string; species: string; age: string; takenAt: string; sections: LabBlankSection[]; clinicNorms: boolean }

export const NO_REF_TEXT = 'нет нормы';
export const ERROR_TEXT = 'нет результата · ошибка прибора';

const num = (s: string | undefined | null): number | null => {
  const t = String(s ?? '').trim().replace(/^[<>≤≥]\s*/, '').replace(',', '.');
  if (!/^-?\d+(?:\.\d+)?$/.test(t)) return null;
  return Number(t);
};
const comma = (s: string) => s.replace(/(\d)\.(\d)/g, '$1,$2');

export interface ParsedRef { lo: number | null; hi: number | null; text: string }
/** «6-17», «(6.0~17.0)», «< 10», «>5». Иначе null. */
export function parseRef(raw: string | undefined | null): ParsedRef | null {
  const s = String(raw ?? '').trim();
  if (!s) return null;
  const m = s.match(/^\(?\s*(\d+(?:[.,]\d+)?)\s*(?:-|~|–|—|\.\.)\s*(\d+(?:[.,]\d+)?)\s*\)?$/);
  if (m) {
    const lo = num(m[1])!, hi = num(m[2])!;
    if (lo > hi) return null;
    return { lo, hi, text: comma(m[1]) + '–' + comma(m[2]) };
  }
  const o = s.match(/^\(?\s*([<>≤≥])\s*(\d+(?:[.,]\d+)?)\s*\)?$/);
  if (o) {
    const v = num(o[2])!;
    const upper = o[1] === '<' || o[1] === '≤';
    return { lo: upper ? null : v, hi: upper ? v : null, text: (upper ? '< ' : '> ') + comma(o[2]) };
  }
  return null;
}

/** Позиция метки: средний отрезок [1/3; 2/3] = референс, крайние — ещё по ширине референса; за шкалой — прижимается к краю. */
export function markerPos(v: number, lo: number, hi: number): number | null {
  if (!(hi > lo)) return null;
  const span = hi - lo;
  const t = 1 / 3 + ((v - lo) / span) / 3;
  return Math.min(1, Math.max(0, t));
}

function clinicLimit(table: LabNormsTable | undefined, analyzer: LabAnalyzer, species: LabSpecies | '', code: string): LabNormLimit | null {
  if (!table || !species) return null;
  const byCode = table.analyzers?.[analyzer]?.[species];
  if (!byCode) return null;
  const key = Object.keys(byCode).find(k => k.toUpperCase() === code.toUpperCase());
  const l = key ? byCode[key] : undefined;
  if (!l || num(l.min) == null || num(l.max) == null) return null;
  return l;
}

const SUP: Record<string, string> = { '0': '⁰', '1': '¹', '2': '²', '3': '³', '4': '⁴', '5': '⁵', '6': '⁶', '7': '⁷', '8': '⁸', '9': '⁹', '-': '⁻' };
/** Только для показа: «10^9/L» → «10⁹/L», «10^12/L» → «10¹²/L». Хранимое значение не меняется. */
export function formatLabUnit(u: string): string {
  return String(u ?? '').replace(/\^\s*(-?\d+)/g, (_, d: string) => [...d].map(c => SUP[c] ?? c).join(''));
}

const FLAG_HIGH = /^(H|HH|HI|HIGH|↑)$/i, FLAG_LOW = /^(L|LL|LO|LOW|↓)$/i;

export function labRow(item: Partial<LabItem>, analyzer: LabAnalyzer, species: LabSpecies | '', table: LabNormsTable | undefined = CLINIC_LAB_NORMS): LabBlankRow {
  const code = String(item.code ?? '').trim() || '—';
  const unit0 = formatLabUnit(String(item.unit ?? '').trim());
  const valueRaw = String(item.value ?? '').trim();
  const base = { code, unit: unit0, value: comma(valueRaw), refText: '', refSource: '' as const, word: '' as const, arrow: '' as const, pos: null };
  if (item.error) return { ...base, value: "", status: "error" };
  if (!valueRaw) return { ...base, status: 'error' };
  let ref = parseRef(item.ref);
  let refSource: LabBlankRow['refSource'] = ref ? 'blank' : '';
  let unit = unit0;
  if (!ref) {
    const l = clinicLimit(table, analyzer, species, code);
    if (l) { ref = parseRef(l.min.trim() + '-' + l.max.trim()); refSource = ref ? 'clinic' : ''; if (!unit && l.unit) unit = formatLabUnit(l.unit); }
  }
  const v = num(valueRaw);
  if (v == null) return { ...base, unit, refText: ref?.text ?? '', refSource, status: 'text' };
  const flag = String(item.flag ?? '').trim();
  if (!ref) {
    // Нормы нет: шкалу не рисуем. Метку H/L, напечатанную самим прибором, показываем.
    if (FLAG_HIGH.test(flag)) return { ...base, unit, status: 'high', word: 'ВЫШЕ', arrow: '↑' };
    if (FLAG_LOW.test(flag)) return { ...base, unit, status: 'low', word: 'НИЖЕ', arrow: '↓' };
    return { ...base, unit, status: 'noref' };
  }
  const high = ref.hi != null && v > ref.hi, low = ref.lo != null && v < ref.lo;
  const pos = ref.lo != null && ref.hi != null ? markerPos(v, ref.lo, ref.hi) : null;
  return { ...base, unit, refText: ref.text, refSource, pos, status: high ? 'high' : low ? 'low' : 'normal', word: high ? 'ВЫШЕ' : low ? 'НИЖЕ' : '', arrow: high ? '↑' : low ? '↓' : '' };
}

const ELECTRO = new Set(['NA', 'K', 'CL', 'ICA']);
const HEMA = new Set(['WBC', 'LYM#', 'MID#', 'GRA#', 'LYM%', 'MID%', 'GRA%', 'RBC', 'HGB', 'MCHC', 'MCH', 'MCV', 'RDW-CV', 'RDW-SD', 'HCT',
  'PLT', 'MPV', 'PDW', 'PCT', 'P-LCR', 'P-LCC', 'NEU#', 'NEU%', 'EOS#', 'EOS%', 'BAS#', 'BAS%', 'MON#', 'MON%']);
const DEVICE: Record<string, string> = { easyra: 'easy RA', drichem: 'Dri-Chem', hema: 'HemaScreen' };
export function sectionOf(code: string, analyzer: LabAnalyzer): 'Биохимия' | 'Электролиты' | 'ОАК' {
  const c = code.toUpperCase().replace(/-PS$/, '');
  if (analyzer === 'hema' || HEMA.has(c)) return 'ОАК';
  if (ELECTRO.has(c)) return 'Электролиты';
  return 'Биохимия';
}
const ORDER = ['Биохимия', 'Электролиты', 'ОАК'];

export function speciesKey(species: string | undefined): LabSpecies | '' {
  return species === 'собака' ? 'dog' : species === 'кошка' ? 'cat' : '';
}
const p2 = (n: number) => String(n).padStart(2, '0');
/** «ГГГГ-ММ-ДДTЧЧ:ММ» или ISO → «15.12.2026 09:40». */
export function labTimeText(s: string | undefined): string {
  const m = String(s ?? '').match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/);
  if (!m) return '';
  if (/Z$|[+-]\d{2}:?\d{2}$/.test(String(s))) { const d = new Date(String(s)); if (!isNaN(+d)) return p2(clinicClock(d).getDate()) + '.' + p2(clinicClock(d).getMonth() + 1) + '.' + clinicClock(d).getFullYear() + ' ' + p2(clinicClock(d).getHours()) + ':' + p2(clinicClock(d).getMinutes()); }
  return m[3] + '.' + m[2] + '.' + m[1] + ' ' + m[4] + ':' + m[5];
}

export function buildLabBlank(panel: Partial<LabPanel>, ctx: { patientName?: string; species?: string; age?: string; fallbackTime?: string }, table: LabNormsTable | undefined = CLINIC_LAB_NORMS): LabBlankModel {
  const analyzer = (panel.analyzer ?? 'other') as LabAnalyzer;
  const sp = speciesKey(ctx.species);
  const map = new Map<string, LabBlankRow[]>();
  const customKind = panel.kind && panel.kind !== 'oak' && panel.kind !== 'biochem' ? labKindLabel(panel.kind) : '';
  for (const it of Array.isArray(panel.items) ? panel.items : []) {
    if (!it) continue;
    const row = labRow(it, analyzer, sp, table);
    const sec = customKind || sectionOf(row.code, analyzer);
    map.set(sec, [...(map.get(sec) ?? []), row]);
  }
  if (customKind && (panel.pending || panel.note?.trim())) {
    const extra: LabBlankRow[] = [];
    if (panel.pending) extra.push(labRow({ code: 'Статус', value: 'ожидается результат' }, analyzer, sp, table));
    if (panel.note?.trim()) extra.push(labRow({ code: 'Результат', value: panel.note.trim() }, analyzer, sp, table));
    map.set(customKind, [...(map.get(customKind) ?? []), ...extra]);
  }
  const order = customKind ? [customKind] : ORDER;
  const sections = order.filter(t => map.has(t)).map(t => ({
    title: t,
    device: customKind ? (panel.title ?? '') : (DEVICE[analyzer] ?? ''),
    rows: map.get(t)!,
  }));
  return {
    patientName: ctx.patientName?.trim() || 'Без клички', species: ctx.species ?? '', age: ctx.age ?? '',
    takenAt: labTimeText(panel.takenAt) || labTimeText(ctx.fallbackTime), sections,
    clinicNorms: sections.some(s => s.rows.some(r => r.refSource === 'clinic')),
  };
}
/** Высота блока в мм для разбивки PDF. */
export function labBlankHeightMm(m: LabBlankModel): number {
  return 17 + m.sections.length * 7.5 + m.sections.reduce((a, s) => a + s.rows.length, 0) * 6.6 + (m.clinicNorms ? 4 : 0);
}
