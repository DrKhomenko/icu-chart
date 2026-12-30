import { fromLocalInput } from './timeinput';
import { labKindShort, type LabKind } from './labCatalog';
// Анализы по фото/тексту: разбор строк бланка анализатора. Своих норм, пересчётов единиц и порогов здесь нет:
// всё, что показываем, напечатано на бланке (референс и метка H/L берутся оттуда же).

export type LabAnalyzer = 'easyra' | 'hema' | 'drichem' | 'other';
export const ANALYZERS: readonly { id: LabAnalyzer; label: string }[] = [
  { id: 'easyra', label: 'easy RA (биохимия)' },
  { id: 'hema', label: 'Гематология' },
  { id: 'drichem', label: 'Dri-Chem' },
  { id: 'other', label: 'Другой' },
];
export const analyzerLabel = (a: LabAnalyzer | string): string => ANALYZERS.find(x => x.id === a)?.label ?? String(a);
const SHORT: Record<string, string> = { easyra: 'easy RA', hema: 'Гематолог', drichem: 'Dri-Chem', other: 'Анализы' };

export interface LabItem {
  /** Код показателя как напечатан (регистр приведён к известному, если код знаком). */
  code: string;
  /** Значение как напечатано, строкой. Пусто, если анализатор вернул ошибку. */
  value: string;
  unit: string;
  /** Референс с бланка, как напечатан («6-17»). Пусто, если на бланке нет. */
  ref: string;
  /** Метка с бланка: H, L, HH, LL, SE... Пусто, если нет. */
  flag: string;
  /** «-E-», «---»: анализатор не выдал число. */
  error: boolean;
  /** Код есть в списке известных (только для подсказки «проверьте код»). */
  known: boolean;
}
export interface LabPanel {
  analyzer: LabAnalyzer;
  /** Время забора с бланка (локальное, «ГГГГ-ММ-ДДTЧЧ:ММ») или '' — тогда подставляется текущее при подтверждении. */
  takenAt: string;
  items: LabItem[];
  /** Кто и когда подтвердил запись (для журнала); фото не хранится. */
  confirmedBy?: string;
  /** Попытка распознавания по фото, из которой сохранена панель. */
  attemptId?: string;
  attemptIds?: string[];
  /** Вид исследования по справочнику E-note (ОАК, БХ, ОАМ, ПЦР, Флуоро, Сторонняя). */
  kind?: LabKind;
  /** Название панели ПЦР или исследования сторонней лаборатории. */
  title?: string;
  /** Свободный текст/заключение (сторонняя лаборатория, примечание). */
  note?: string;
  /** Сторонняя лаборатория: результат ещё ожидается. */
  pending?: boolean;
}

// Только для подсказки «код незнаком» и для приведения регистра. Не нормы.
const KNOWN = [
  'WBC', 'LYM#', 'MID#', 'GRA#', 'LYM%', 'MID%', 'GRA%', 'RBC', 'HGB', 'MCHC', 'MCH', 'MCV', 'RDW-CV', 'RDW-SD', 'HCT',
  'PLT', 'MPV', 'PDW', 'PCT', 'P-LCR', 'P-LCC', 'NEU#', 'NEU%', 'EOS#', 'EOS%', 'BAS#', 'BAS%', 'MON#', 'MON%',
  'ALT', 'AST', 'ALB', 'TBIL', 'DBIL', 'IBIL', 'BUN', 'CREA', 'GLU', 'TP', 'GLOB', 'A/G', 'ALP', 'GGT', 'CHOL', 'TG',
  'AMY', 'AMYL', 'ALKP', 'LIPA', 'iCa', 'RDW', 'CK', 'CK-MB', 'LDH', 'UA', 'UREA', 'CA', 'PHOS', 'MG', 'FE', 'NA', 'K', 'CL', 'TCHO', 'CRE', 'LAC',
  'TCHO-PS', 'ALP-PS', 'ALT-PS', 'AST-PS', 'ALB-PS', 'TBIL-PS', 'BUN-PS', 'CREA-PS', 'GLU-PS', 'TP-PS', 'GGT-PS', 'AMY-PS',
  'CA-PS', 'PHOS-PS', 'UA-PS', 'TG-PS', 'LDH-PS', 'CK-PS', 'NH3-PS', 'CRP', 'NH3', 'BA', 'FRU', 'T-BIL',
];
const KNOWN_MAP = new Map(KNOWN.map(c => [c.toUpperCase(), c]));

const FLAGS = /^(HH|LL|H|L|SE|HI|LO|HIGH|LOW|[↑↓])$/i;
const NUM = String.raw`[<>]?\d+(?:[.,]\d+)?`;
const ERR_RE = /^(?:-E-|-{2,}|\*{2,}|\.{3,}|—+)$/;
const REF_RE = new RegExp(String.raw`\(?\s*(${NUM.replace('[<>]?', '')})\s*(?:-|~|–|—|\.\.)\s*(${NUM.replace('[<>]?', '')})\s*\)?`);
const TIME_RE = /(\d{1,2}):(\d{2})(?::\d{2})?(?:\s*[-–]\s*\d{1,2}:\d{2}(?::\d{2})?)?/;
const DATE_RES: { re: RegExp; ymd: (m: RegExpMatchArray) => [number, number, number] }[] = [
  { re: /(\d{1,2})[./](\d{1,2})[./](\d{4})/, ymd: m => [+m[3], +m[2], +m[1]] },
  { re: /(\d{4})[-./](\d{1,2})[-./](\d{1,2})/, ymd: m => [+m[1], +m[2], +m[3]] },
];

const p2 = (n: number) => String(n).padStart(2, '0');
function validDate(y: number, mo: number, d: number): boolean {
  return y >= 2000 && y <= 2100 && mo >= 1 && mo <= 12 && d >= 1 && d <= 31;
}

/** Первая дата+время в строке → «ГГГГ-ММ-ДДTЧЧ:ММ»; только время — null. Возвращает и строку без даты/времени. */
export function extractStamp(line: string): { iso: string | null; rest: string } {
  let rest = line, y = 0, mo = 0, d = 0, hasDate = false;
  for (const { re, ymd } of DATE_RES) {
    const m = rest.match(re);
    if (m) {
      const [yy, mm, dd] = ymd(m);
      if (validDate(yy, mm, dd)) { y = yy; mo = mm; d = dd; hasDate = true; rest = rest.replace(m[0], ' '); break; }
    }
  }
  if (!hasDate) return { iso: null, rest: line };
  let hh = 0, mi = 0, hasTime = false;
  const tm = rest.match(TIME_RE);
  if (tm && +tm[1] < 24 && +tm[2] < 60) { hh = +tm[1]; mi = +tm[2]; hasTime = true; rest = rest.replace(tm[0], ' '); }
  return { iso: `${y}-${p2(mo)}-${p2(d)}T${hasTime ? `${p2(hh)}:${p2(mi)}` : '00:00'}`, rest: rest.replace(/\s+/g, ' ').trim() };
}

function cleanLine(raw: string): string {
  return raw
    .replace(/[\u00a0\u2009\u202f]/g, ' ')
    .replace(/[—–‒−]/g, '-')
    .replace(/[＝]/g, '=')
    .replace(/\s*=\s*/g, ' = ')
    .replace(/\s+/g, ' ')
    .trim();
}

const CODE = String.raw`[A-Za-z][A-Za-z0-9]*(?:[-/][A-Za-z0-9]+)*[#%]?`;
// Единица, слипшаяся с числом («7fL», «32%»): только известные единицы, чтобы не принять мусор за единицу.
const FUSED_UNIT = String.raw`(?:%|[fF][lL]|[pP][gG]|[gG]/[lL]|[gG]/[dD][lL]|[mM][gG]/[dD][lL]|[mM][mM][oO][lL]/[lL]|[uU]/[lL])`;
const LINE_RE = new RegExp(String.raw`^(?:\d{1,2}[.)]?\s+)?(${CODE})(?:\s+(HH|LL|H|L|↑|↓))?(?:\s*=\s*|\s+)(${NUM}|-E-|-{2,}|\*{2,})(${FUSED_UNIT})?(?=\s|$)\s*(.*)$`);

// Опечатки OCR, которые labCatalog потом сопоставляет с полем (здесь — только чтобы узнать код за шумом слева).
const OCR_TYPO_CODES = new Set(['MPU', 'HCI', 'LM%', 'LM#', 'HCB', 'PL1', 'MCU', 'PLI', 'RDW-CU']);
/**
 * Шум OCR слева от кода («P LYM# …», «, T MID% …», «0bl PCT …»): отбросить короткий префикс (≤ 3 токена по ≤ 4 знака,
 * без известных кодов) до известного кода или опечатки OCR. Иначе null — строка остаётся неразобранной и видимой.
 */
function stripNoisePrefix(line: string): string | null {
  const toks = line.split(' ');
  for (let i = 1; i < toks.length && i <= 3; i++) {
    const t = toks[i].toUpperCase();
    if (!KNOWN_MAP.has(t) && !OCR_TYPO_CODES.has(t)) continue;
    const pre = toks.slice(0, i);
    if (pre.some(p => p.length > 4 || KNOWN_MAP.has(p.toUpperCase()) || OCR_TYPO_CODES.has(p.toUpperCase()))) return null;
    return toks.slice(i).join(' ');
  }
  return null;
}

export interface ParsedLine { item: LabItem; stamp: string | null }

/** Одна строка → показатель или null. */
export function parseLabLine(raw: string): ParsedLine | null {
  const line0 = cleanLine(raw);
  if (!line0) return null;
  const { iso, rest: line } = extractStamp(line0);
  let m = line.match(LINE_RE);
  if (!m) { const s = stripNoisePrefix(line); if (s) m = s.match(LINE_RE); }
  if (!m) return null;
  const [, codeRaw, flag1, valRaw, fusedUnit, tail0] = m;
  let tail = tail0.trim();
  const error = ERR_RE.test(valRaw);
  const value = error ? '' : valRaw;
  let ref = '';
  const rm = tail.match(REF_RE);
  if (rm) { ref = `${rm[1]}-${rm[2]}`; tail = tail.replace(rm[0], ' ').replace(/\s+/g, ' ').trim(); }
  // Время «5:01–5:03» без даты в строке (колонка «Время завершения») убираем: оно не часть единицы или метки.
  tail = tail.replace(new RegExp(TIME_RE.source, 'g'), ' ').replace(/\s+/g, ' ').trim();
  const toks = tail ? tail.split(' ') : [];
  let unit = fusedUnit ?? '';
  let flag = flag1 ? normFlag(flag1) : '';
  const restToks: string[] = [];
  for (const t of toks) {
    if (!unit && !FLAGS.test(t) && !/^[()]+$/.test(t) && looksLikeUnit(t)) unit = t;
    else restToks.push(t);
  }
  for (const t of restToks) if (!flag && FLAGS.test(t)) flag = normFlag(t);
  const canon = KNOWN_MAP.get(codeRaw.toUpperCase());
  return { item: { code: canon ?? codeRaw, value, unit, ref, flag, error, known: !!canon }, stamp: iso };
}

function normFlag(f: string): string {
  const u = f.toUpperCase();
  if (u === '↑' || u === 'HI' || u === 'HIGH') return 'H';
  if (u === '↓' || u === 'LO' || u === 'LOW') return 'L';
  return u;
}
function looksLikeUnit(t: string): boolean {
  if (t.length > 14) return false;
  if (/^10[\^*]?\d+\/?[A-Za-zµμ]*$/.test(t)) return true; // 10^9/L, 10*12/L, 10^9/
  if (/^(%|[a-zµμ]{1,3}\/[a-zµμ]{1,3}|[a-zµμ]+\/[A-Za-zµμ]+|fL|pg|g|mg|mmol|U)$/i.test(t)) return true;
  return /^[A-Za-zµμ%]+\/[A-Za-zµμ]+$/.test(t);
}

export type LabParse = {
  analyzer: LabAnalyzer;
  takenAt: string;
  items: LabItem[];
  /** Строки с цифрами, из которых показатель не получился (показываем врачу, ничего не выбрасываем молча). */
  unparsed: string[];
};

/** Определение анализатора по тексту всего бланка. */
export function detectAnalyzer(text: string, items: LabItem[]): LabAnalyzer {
  const t = text.toLowerCase();
  if (/dri-?chem|fdc\s?4000|fuji/.test(t) || items.some(i => /-ps$/i.test(i.code))) return 'drichem';
  if (/easy\s?ra|рез-?тат|pe3-?tat|метки|время завершения/.test(t)) return 'easyra';
  const hemaCodes = items.filter(i => /^(WBC|RBC|HGB|HCT|PLT|MCV|MCH|MCHC|LYM[#%]|GRA[#%]|MID[#%])$/i.test(i.code)).length;
  if (hemaCodes >= 3 || /цельная кровь|whole blood/.test(t)) return 'hema';
  if (/(^|\s)(mg\/dl|u\/l|g\/dl)(\s|$)/i.test(text)) return 'easyra';
  return 'other';
}

export function parseLabText(text: string): LabParse {
  const items: LabItem[] = [];
  const stamps: string[] = [];
  const unparsed: string[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = cleanLine(raw);
    if (!line) continue;
    const p = parseLabLine(line);
    if (p) { items.push(p.item); if (p.stamp) stamps.push(p.stamp); continue; }
    const { iso, rest } = extractStamp(line);
    if (iso) { stamps.push(iso); if (!/\d/.test(rest)) continue; }
    if (/\d/.test(iso ? rest : line)) unparsed.push(line);
  }
  const analyzer = detectAnalyzer(text, items);
  return { analyzer, takenAt: stamps[0] ?? '', items, unparsed };
}

/** Короткая строка для клетки «Анализы» в листе и печати: как на бланке, без пересчётов. */
export function labSummary(p: LabPanel): string {
  const head = p.kind ? (p.title ? `${labKindShort(p.kind)} (${p.title})` : labKindShort(p.kind)) : (SHORT[p.analyzer] ?? 'Анализы');
  const parts = p.items.map(i => i.error ? `${i.code} ошибка` : `${i.code} ${i.value}${i.unit ? ` ${i.unit}` : ''}${i.flag ? ` ${i.flag}` : ''}`);
  if (p.pending) parts.unshift('ожидается');
  if (p.note?.trim()) parts.push(p.note.trim());
  return `${head}: ${parts.join('; ')}`;
}
export function labsSummary(panels: LabPanel[]): string { return panels.map(labSummary).join(' | '); }

export function blankItem(): LabItem { return { code: '', value: '', unit: '', ref: '', flag: '', error: false, known: false }; }

/** Новая запись клетки «Анализы» после подтверждения панели: прежний текст и панели остаются, сводка новой панели дописывается. */
export function mergeLabCell(cur: { value?: unknown; labs?: LabPanel[] } | undefined, panel: LabPanel): { value: string; labs: LabPanel[] } {
  const text = typeof cur?.value === 'string' ? cur.value.trim() : '';
  const add = labSummary(panel);
  return { value: text ? `${text} | ${add}` : add, labs: [...(cur?.labs ?? []), panel] };
}
/** Значение показателя — число как напечатано (допускаются «<» и «>»). */
export const LAB_NUM_RE = /^[<>]?\d+(?:[.,]\d+)?$/;
export function labItemProblem(i: LabItem): string {
  if (!i.code.trim()) return 'нет кода';
  if (i.error) return '';
  if (!i.value.trim()) return 'нет значения';
  if (!LAB_NUM_RE.test(i.value.trim())) return 'значение должно быть числом';
  return '';
}
/** Локальное «ГГГГ-ММ-ДДTЧЧ:ММ» → ISO; пусто или мусор → null. */
export function stampToIso(local: string): string | null {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(local)) return null;
  const d = fromLocalInput(local) ?? new Date(NaN);
  return isNaN(d.getTime()) ? null : d.toISOString();
}
