// Журнал распознавания анализов по фото: чистая логика, без персональных данных.
import { BIOCHEM_FIELDS, OAK_FIELDS, OCR_TYPO_MAP, URINE_FIELDS, FLUORO_FIELDS, mapOcrToFields, type LabFieldDef, type LabKind } from './labCatalog';
import { extractStamp, parseLabLine, parseLabText, type LabAnalyzer, type LabItem } from './lab';

export interface OcrValue { code: string; value: string; unit: string; ref?: string; flag?: string; confidence?: number }
export interface OcrChange { type: 'changed' | 'removed' | 'added'; code: string; before: string; after: string }
export interface LabOcrLog {
  attemptId: string; at: string; initials: string; patientDayId: string; code: string;
  kind: LabKind; analyzer: LabAnalyzer | '';
  recognized: OcrValue[]; recognizedCount: number;
  unparsed: string[]; discarded: string[];
  changes: OcrChange[]; accepted?: number;
  status: 'recognizing' | 'review' | 'saved' | 'cancelled';
  error?: string;
}

const TOKEN = /\d+(?:[.,]\d+)?|\p{L}[\p{L}\p{N}]*/gu;
const norm = (s: string) => s.toLowerCase().replace(/ё/g, 'е');

const KNOWN_WORDS = new Set<string>();
{
  const vocab: string[] = [];
  for (const f of [...OAK_FIELDS, ...BIOCHEM_FIELDS, ...URINE_FIELDS, ...FLUORO_FIELDS]) vocab.push(f.code, f.label, f.unit, ...(f.aliases ?? []));
  vocab.push(...Object.keys(OCR_TYPO_MAP), ...Object.values(OCR_TYPO_MAP));
  vocab.push(
    'fL pg g mg mcg ug ng mmol mol umol µmol μmol nmol U IU mU l dl mL L mEq µ',
    'фл пг г мг мкг ммоль моль мкмоль нмоль л дл мл МЕ мЕ Ед ед тыс мкл мэкв',
    'H L HH LL HI LO HIGH LOW SE N норма ошибка анализатора связи пров проверьте кабель повтор отброшено',
    'тест рез-тат результат единицы метки время завершения дата цельная кровь whole blood',
    'FDC4000V easy RA dri chem FDC Fuji DRI-CHEM RDW SD CV PDW NEU LYM MON EOS BAS GRA MID BUN AMY',
    'собака кошка canine feline dog cat',
  );
  for (const v of vocab) for (const t of v.match(TOKEN) ?? []) KNOWN_WORDS.add(norm(t));
}

export interface OcrPerson { code?: string; name?: string; ownerName?: string; ownerPhone?: string }

const PERSONAL_LINE = /(владел|кличк|пациент|фио|телефон|фамил|отчеств|адрес|врач|доктор|микрочип|owner|patient|phone|telephone|name|doctor|address|e-?mail|chip)|(?:^|[^\p{L}\p{N}])(?:тел|id|ид|питомец|животное)(?:$|[^\p{L}\p{N}])/iu;

function personalWords(p?: OcrPerson): string[] {
  if (!p) return [];
  return [p.name ?? '', p.ownerName ?? ''].flatMap(v => norm(v).match(/\p{L}[\p{L}\p{N}]*/gu) ?? []).filter(w => w.length >= 2);
}

/** Белый список лабораторных слов: неизвестные слова (имена, клички) и длинные номера не записываются. */
export function cleanOcrText(text: string, p?: OcrPerson, technical = false): string {
  const personal = personalWords(p);
  if (!technical && PERSONAL_LINE.test(text)) return '[данные пациента или владельца скрыты]';
  let s = text.replace(/\S+@\S+/g, '[скрыто]');
  s = s.replace(/\+?\d[\d\s().-]{5,}\d/g, m => (m.replace(/\D/g, '').length >= 7 ? '[скрыто]' : m));
  s = s.replace(TOKEN, t => {
    if (/^\d/.test(t)) return t;
    const n = norm(t);
    if (personal.includes(n)) return '[скрыто]';
    if (technical || KNOWN_WORDS.has(n)) return t;
    return '[скрыто]';
  });
  s = s.split('[[скрыто]]').join('[скрыто]');
  return s.replace(/(?:\[скрыто\][\s,.;:]*){2,}/g, '[скрыто] ').trim().slice(0, 300);
}

export function ocrCleanValue(v: OcrValue, p?: OcrPerson): OcrValue {
  const out: OcrValue = { code: v.code, value: cleanOcrText(v.value, p), unit: cleanOcrText(v.unit, p) };
  if (v.ref) out.ref = cleanOcrText(v.ref, p);
  if (v.flag) out.flag = cleanOcrText(v.flag, p);
  if (v.confidence !== undefined) out.confidence = v.confidence;
  return out;
}

export const valueText = (v: Pick<OcrValue, 'value' | 'unit'>): string => [v.value, v.unit].filter(Boolean).join(' ');

export function savedOcrValues(items: readonly LabItem[]): OcrValue[] {
  return items.map(i => ({
    code: i.code.trim(), value: i.error ? 'ошибка анализатора' : i.value.trim(), unit: i.unit.trim(),
    ref: i.ref.trim(), flag: i.flag.trim().toUpperCase(),
  }));
}

/** Сопоставление по коду показателя; дубли сопоставляются по порядку. */
export function diffOcr(before: readonly OcrValue[], after: readonly OcrValue[]): OcrChange[] {
  const rest = [...after];
  const changes: OcrChange[] = [];
  const full = (v: OcrValue) => [valueText(v), v.ref ? '(' + v.ref + ')' : '', v.flag ? '[' + v.flag.toUpperCase() + ']' : ''].filter(Boolean).join(' ');
  for (const b of before) {
    const code = norm(b.code.trim());
    let idx = rest.findIndex(a => norm(a.code.trim()) === code && full(a) === full(b));
    if (idx < 0) idx = rest.findIndex(a => norm(a.code.trim()) === code);
    if (idx < 0) { changes.push({ type: 'removed', code: b.code, before: valueText(b), after: '' }); continue; }
    const [a] = rest.splice(idx, 1);
    if (full(a) !== full(b)) changes.push({ type: 'changed', code: b.code, before: full(b), after: full(a) });
  }
  for (const a of rest) changes.push({ type: 'added', code: a.code, before: '', after: valueText(a) });
  return changes;
}

/** Что именно распознал один снимок и какие строки не попали в бланк. */
export function describeOcr(text: string, fields: readonly LabFieldDef[]): Pick<LabOcrLog, 'analyzer' | 'recognized' | 'recognizedCount' | 'unparsed' | 'discarded'> {
  const parsed = parseLabText(text);
  const mapped = mapOcrToFields(fields, parsed);
  const recognized: OcrValue[] = Object.entries(mapped.values).map(([code, v]) => ({
    code, value: v.error ? 'ошибка анализатора' : v.value.trim(), unit: v.unit.trim(), ref: v.ref.trim(), flag: v.flag.trim().toUpperCase(),
  }));
  const unparsed = [...mapped.unparsed];
  // Повторный показатель перезаписывает предыдущий в форме — сохраняем отброшенный в журнале.
  const seen = new Map<string, string>();
  for (const it of parsed.items) {
    const code = Object.keys(mapOcrToFields(fields, { ...parsed, items: [it], unparsed: [] }).values)[0];
    if (!code) continue;
    const prev = seen.get(code);
    if (prev) unparsed.push('повтор, отброшено: ' + prev);
    seen.set(code, [it.code, it.error ? 'ошибка анализатора' : it.value, it.unit].filter(Boolean).join(' '));
  }
  const discarded: string[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || parseLabLine(line)) continue;
    const { iso, rest } = extractStamp(line);
    if (iso && !/\d/.test(rest)) continue;
    if (/\d/.test(iso ? rest : line)) continue; // уже в parsed.unparsed
    if (/[\p{L}\p{N}]/u.test(line)) discarded.push(line);
  }
  return { analyzer: parsed.analyzer, recognized, recognizedCount: recognized.length, unparsed, discarded };
}

const HIDDEN = '[данные пациента или владельца скрыты]';
export const ocrHasProblem = (l: LabOcrLog): boolean =>
  !!l.error || l.changes.length > 0 || l.unparsed.some(x => x !== HIDDEN);
export const statusText = (s: LabOcrLog['status']): string =>
  ({ recognizing: 'не завершено', review: 'не завершено', saved: 'сохранено', cancelled: 'отменено' })[s];
export const changeText = (c: OcrChange): string =>
  c.type === 'removed' ? 'удалено: ' + c.code + ' ' + c.before
  : c.type === 'added' ? 'добавлено: ' + c.code + ' ' + c.after
  : 'исправлено: ' + c.code + ' ' + c.before + ' → ' + c.after;

export function ocrCsv(logs: readonly LabOcrLog[], analyzer: (a: string) => string): string {
  const cell = (v: unknown) => {
    let s = String(v ?? '');
    if (/^[=+@\-\t\r]/.test(s)) s = "'" + s;
    return '"' + s.replace(/"/g, '""') + '"';
  };
  const rows: unknown[][] = [[
    'Время (МСК)', 'attemptId', 'Код карты', 'Сутки', 'Инициалы', 'Вид анализа', 'Анализатор', 'Распознано',
    'Распознанные значения', 'Не распознано', 'Отброшено', 'Исправления врача', 'Итог', 'Ошибка',
  ]];
  for (const l of logs) rows.push([
    new Date(l.at).toLocaleString('ru-RU', { timeZone: 'Europe/Moscow' }), l.attemptId, l.code, l.patientDayId, l.initials,
    l.kind === 'oak' ? 'ОАК' : l.kind === 'biochem' ? 'БХ' : l.kind, l.analyzer ? analyzer(l.analyzer) : '', l.recognizedCount,
    l.recognized.map(v => v.code + ': ' + valueText(v) + (v.confidence !== undefined ? ' (уверенность ' + v.confidence + ')' : '')).join('; '),
    l.unparsed.join('; '), l.discarded.join('; '), l.changes.map(changeText).join('; '), statusText(l.status), l.error ?? '',
  ]);
  return String.fromCharCode(0xFEFF) + rows.map(r => r.map(cell).join(';')).join(String.fromCharCode(13, 10));
}
