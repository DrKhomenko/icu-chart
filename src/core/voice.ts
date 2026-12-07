// Голосовой ввод осмотра: русская речь (или цифры) → поля строки мониторинга.
// Только строки, которые уже есть в листе. Нормы, пороги и категории здесь не задаются:
// проверки — только формат записи (целое/десятичное, число цифр). Что не прозвучало — остаётся пустым.
import { CRT_OPTIONS, formatMucosa, PM_NO, PM_YES } from './lists';
import { makeBp, type BpValue } from './vitals';
import { patientSpecies, scaleById, type ScaleAnswer, type ScaleDef } from './scales';

export interface VoiceLists { mucosa: readonly string[]; stool: readonly string[]; vomit: readonly string[]; mental: readonly string[] }
export type VoiceValue = string | BpValue;
export interface VoiceField {
  id: string; value: VoiceValue;
  /** Кусок фразы, из которого взято значение. */
  source: string; spans: Array<[number, number]>;
  /** Причина сомнения: поле нельзя записать, пока врач его не проверил. Пусто — разобрано однозначно. */
  uncertain?: string;
}
export interface VoiceScale {
  scaleId: string;
  /** Итог, названный голосом. Пункты суммы (FGS, mGCS) не выдумываем. */
  total: number | null;
  totalMax: number | null;
  answers: Record<string, ScaleAnswer>;
  source: string; spans: Array<[number, number]>;
  uncertain?: string;
  label: string;
  /** Особое состояние CSU из справочника: sleeping | unrousable. */
  specialState?: string;
  /** FGS: назван неполный знаменатель или неоценённые единицы — в лист не пишем. */
  incomplete?: boolean;
}
export interface VoiceResult { phrase: string; fields: VoiceField[]; scales: VoiceScale[]; unparsed: Array<{ text: string; span: [number, number] }>; note: string }

/** Склонение «поле / поля / полей». */
export function fieldsWord(n: number): string {
  const n10 = n % 10, n100 = n % 100;
  return n10 === 1 && n100 !== 11 ? 'поле' : (n10 >= 2 && n10 <= 4 && (n100 < 12 || n100 > 14) ? 'поля' : 'полей');
}
/** «Проверьте N поля/полей» — под неактивной «Подтвердить». */
export function checkFieldsLabel(n: number): string {
  return `Проверьте ${n} ${fieldsWord(n)}`;
}
/** «Подтвердить 5 полей», без скобок-счётчика. */
export function confirmFieldsLabel(n: number): string {
  return n > 0 ? `Подтвердить ${n} ${fieldsWord(n)}` : 'Подтвердить';
}

const VOICE_SCALE_IDS = ['csu_canine_acute_pain', 'csu_feline_acute_pain', 'feline_grimace_scale', 'modified_glasgow_coma_scale'] as const;
export function voiceScaleDef(id: string): ScaleDef | undefined { return scaleById(id); }
export function voiceScalesForSpecies(species?: string): ScaleDef[] {
  const sp = patientSpecies(species);
  return VOICE_SCALE_IDS.map(id => scaleById(id)!).filter(sc => {
    if (!sc) return false;
    if (sp == null) return true;
    if (sc.id === 'modified_glasgow_coma_scale') return true;
    return sc.species.includes(sp);
  });
}
/** Ответы для single_row_select (CSU): все колонки — названный балл, как в окне шкалы. Для суммы пунктов — пусто. */
export function answersForVoiceTotal(scale: ScaleDef, total: number): Record<string, ScaleAnswer> {
  if (total < scale.totalMin || total > scale.totalMax || !Number.isInteger(total)) return {};
  if (scale.scoring_mode !== 'single_row_select' && scale.scoring_mode !== 'single_select') return {};
  const answers: Record<string, ScaleAnswer> = {};
  for (const it of scale.items) answers[it.id] = total;
  return answers;
}

/** Порядок и подписи полей на экране сверки — как строки листа. */
export const VOICE_ROWS = ['temp', 'pulse', 'bp', 'rr', 'mucosa', 'stool', 'urine', 'vomit', 'mental', 'appetite', 'weight'] as const;

interface Tok { raw: string; w: string; start: number; end: number; punct: boolean; dig: boolean }

const norm = (s: string) => s.toLowerCase().replace(/ё/g, 'е');
export function tokenize(text: string): Tok[] {
  const re = /\d+(?:[.,]\d+)?|[a-zа-яё]+|[<>]/gi;
  const out: Tok[] = []; let prevEnd = 0, m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    const between = text.slice(prevEnd, m.index);
    out.push({ raw: m[0], w: norm(m[0]), start: m.index, end: m.index + m[0].length, punct: out.length > 0 && /[,.;!?\n]/.test(between), dig: /^\d/.test(m[0]) });
    prevEnd = m.index + m[0].length;
  }
  // «ч с с», «с н к», «а д» → одно слово
  const joined: Tok[] = [];
  for (let i = 0; i < out.length; i++) {
    let done = false;
    for (const n of [3, 2]) {
      const seg = out.slice(i, i + n);
      if (seg.length < n || !seg.every(t => /^[а-я]$/.test(t.w)) || seg.slice(1).some(t => t.punct)) continue;
      const j = seg.map(t => t.w).join('');
      if (['чсс', 'чдд', 'снк', 'мад', 'чд', 'ад'].includes(j)) { joined.push({ raw: seg.map(t => t.raw).join(' '), w: j, start: seg[0].start, end: seg[n - 1].end, punct: seg[0].punct, dig: false }); i += n - 1; done = true; break; }
    }
    if (!done) joined.push(out[i]);
  }
  return joined;
}

const UNITS: Record<string, number> = { ноль: 0, нуль: 0, один: 1, одна: 1, одно: 1, одну: 1, одной: 1, одни: 1, два: 2, две: 2, двух: 2, двое: 2, три: 3, трех: 3, трое: 3, четыре: 4, четырех: 4, пять: 5, шесть: 6, семь: 7, восемь: 8, девять: 9 };
const TEENS: Record<string, number> = { десять: 10, одиннадцать: 11, двенадцать: 12, тринадцать: 13, четырнадцать: 14, пятнадцать: 15, шестнадцать: 16, семнадцать: 17, восемнадцать: 18, девятнадцать: 19 };
const TENS: Record<string, number> = { двадцать: 20, тридцать: 30, сорок: 40, пятьдесят: 50, шестьдесят: 60, семьдесят: 70, восемьдесят: 80, девяносто: 90 };
const HUNDREDS: Record<string, number> = { сто: 100, двести: 200, триста: 300, четыреста: 400, пятьсот: 500, шестьсот: 600, семьсот: 700, восемьсот: 800, девятьсот: 900 };

interface Num { str: string; val: number; next: number; uncertain?: string; digits: boolean }

/** Целое число словами с позиции j: «сто сорок восемь» → 148. */
function wordsInt(t: Tok[], j: number): { v: number; next: number } | null {
  let v = 0, k = j, stage = 0;
  while (k < t.length && !(k > j && t[k].punct)) {
    const w = t[k].w;
    if (w in HUNDREDS && stage < 1) { v += HUNDREDS[w]; stage = 1; }
    else if (w in TENS && stage < 2) { v += TENS[w]; stage = 2; }
    else if (w in TEENS && stage < 2) { v += TEENS[w]; stage = 3; }
    else if (w in UNITS && stage < 3 && !(UNITS[w] === 0 && stage > 0)) { v += UNITS[w]; stage = 3; }
    else break;
    k++;
  }
  return k > j ? { v, next: k } : null;
}
const single = (t: Tok): number | null => t.dig ? (/^\d$/.test(t.w) ? Number(t.w) : null) : (t.w in UNITS ? UNITS[t.w] : null);

/** Число с позиции j. decimal — разрешить дробь («и восемь», «запятая пять», «двенадцать четыре»). */
function readNum(t: Tok[], j: number, decimal: boolean, bare = decimal): Num | null {
  if (j >= t.length) return null;
  let intStr: string, val: number, next: number, digits = t[j].dig, hasFrac = false, uncertain: string | undefined;
  if (t[j].dig) { intStr = t[j].w.replace(',', '.'); val = Number(intStr); next = j + 1; hasFrac = intStr.includes('.'); }
  else { const r = wordsInt(t, j); if (!r) return null; val = r.v; intStr = String(r.v); next = r.next; }
  if (decimal && !hasFrac && next < t.length && !t[next].punct) {
    const w = t[next].w;
    if (w.startsWith('цел')) {
      let k = next + 1;
      if (t[k] && !t[k].punct && t[k].w === 'и') k++;
      const f = readNum(t, k, false);
      const u = f ? t[f.next]?.w ?? '' : '';
      if (f && u.startsWith('десят')) { val = val + f.val / 10; intStr = String(val); next = f.next + 1; hasFrac = true; }
      else if (f && u.startsWith('сот')) { val = val + f.val / 100; intStr = String(val); next = f.next + 1; hasFrac = true; }
    } else if (w === 'с' && t[next + 1] && !t[next + 1].punct && t[next + 1].w.startsWith('половин')) {
      val = val + 0.5; intStr = String(val); next = next + 2; hasFrac = true;
    } else if (w === 'и' && next + 1 < t.length && !t[next + 1].punct) {
      const f = readNum(t, next + 1, false);
      if (f && /^\d$/.test(f.str)) { intStr = `${intStr}.${f.str}`; next = f.next; if (t[next]?.w.startsWith('десят')) next++; }
    } else if (w === 'запятая' || w === 'точка') {
      let k = next + 1, fs = '';
      while (k < t.length && !t[k].punct) { if (t[k].dig && /^\d+$/.test(t[k].w)) fs += t[k].w; else if (!t[k].dig && t[k].w in UNITS) fs += String(UNITS[t[k].w]); else break; k++; }
      if (fs) { intStr = `${intStr}.${fs}`; next = k; }
    } else if (bare) {
      const d = single(t[next]);
      if (d != null && !(t[next].w === 'ноль')) {
        intStr = `${intStr}.${d}`; next++;
        if (digits) uncertain = `«${t[j].raw} ${t[next - 1].raw}» прочитано как ${intStr.replace('.', ',')}`;
      }
    }
  }
  return { str: intStr, val: Number(intStr), next, uncertain, digits };
}

const INT_OK = /^\d{1,3}$/;
const check = {
  int: (n: Num) => !INT_OK.test(n.str) || Number(n.str) <= 0 ? 'ожидается целое число из 1–3 цифр' : undefined,
  temp: (n: Num) => !/^\d{2}(\.\d)?$/.test(n.str) ? 'ожидается формат 38 или 38,5' : undefined,
  weight: (n: Num) => !/^\d{1,3}(\.\d{1,2})?$/.test(n.str) || n.val <= 0 ? 'вес — число больше 0, до двух знаков после запятой' : undefined,
};
const disp = (s: string) => s.replace('.', ',');

const FILL = new Set(['равно', 'равна', 'равен', 'составляет', 'около', 'примерно', 'порядка', 'такой', 'такая', 'такое', 'артериальное', 'артериального', 'капиллярное', 'капиллярный', 'наполнение', 'наполнения']);
const UNIT_W = new Set(['градус', 'градуса', 'градусов', 'цельсия', 'ударов', 'удара', 'удар', 'уд', 'в', 'минуту', 'минуте', 'мин', 'вдохов', 'вдоха', 'вдох', 'дыханий', 'дыхания', 'раз', 'килограмм', 'килограмма', 'килограммов', 'кг', 'кило', 'мм', 'рт', 'ст', 'миллиметров', 'ртутного', 'столба', 'секунд', 'секунды', 'секунда', 'секунду', 'сек', 'с']);
const STOP = new Set(['и', 'а', 'у', 'он', 'она', 'на', 'с', 'по', 'же', 'вот', 'ну', 'так', 'также', 'еще', 'пациент', 'пациента', 'собака', 'кошка', 'осмотр', 'переоценка', 'переоценки', 'значит', 'итак', 'сейчас', 'него', 'нее', 'его', 'равно', 'около', 'примерно', 'составляет', 'был', 'была', 'было', 'есть', 'ничего', 'то', 'в', 'не', 'но', 'мм', 'рт', 'ст']);
const NEG = new Set(['нет', 'нету', 'не', 'без', 'отсутствует', 'отсутствуют', 'отсутствовал', 'отсутствовала', 'отсутствовало']);
const POS = new Set(['был', 'была', 'было', 'были', 'есть', 'присутствует', 'имеется', 'да']);

type KwId = 'temp' | 'pulse' | 'bp' | 'rr' | 'mucosa' | 'crt' | 'weight' | 'stool' | 'urine' | 'vomit' | 'appetite' | 'mental' | 'note';
function kwAt(t: Tok[], i: number): { id: KwId; len: number } | null {
  const w = t[i].w, w1 = t[i + 1]?.w ?? '', w2 = t[i + 2]?.w ?? '';
  if (w === 'частота') {
    if (w1.startsWith('сердечн')) return { id: 'pulse', len: w2.startsWith('сокращен') ? 3 : 2 };
    if (w1.startsWith('дыхан')) return { id: 'rr', len: w2.startsWith('движен') ? 3 : 2 };
    return null;
  }
  if (w.startsWith('артериальн') && w1.startsWith('давлен')) return { id: 'bp', len: 2 };
  if (w.startsWith('капиллярн')) return { id: 'crt', len: w1.startsWith('наполнен') ? 2 : 1 };
  if (w.startsWith('наполнен')) return { id: 'crt', len: 1 };
  if (w.startsWith('слизист') || w.startsWith('мукоз')) return { id: 'mucosa', len: 1 };
  if (w.startsWith('температур') || w === 'темп' || w === 't') return { id: 'temp', len: 1 };
  if (['пульс', 'пульса', 'пульсом', 'чсс'].includes(w)) return { id: 'pulse', len: 1 };
  if (w.startsWith('давлен') || w === 'ад') return { id: 'bp', len: 1 };
  if (['дыхание', 'дыхания', 'дыханием', 'чдд', 'чд'].includes(w)) return { id: 'rr', len: 1 };
  if (w === 'снк') return { id: 'crt', len: 1 };
  if (['вес', 'веса', 'весе', 'весит', 'масса', 'массы'].includes(w)) return { id: 'weight', len: 1 };
  if (['стул', 'стула', 'стулу', 'дефекация'].includes(w)) return { id: 'stool', len: 1 };
  if (['моча', 'мочи', 'мочу', 'мочеиспускание', 'мочеиспускания'].includes(w)) return { id: 'urine', len: 1 };
  if (['рвота', 'рвоты', 'рвоту', 'рвотой'].includes(w)) return { id: 'vomit', len: 1 };
  if (['аппетит', 'аппетита'].includes(w)) return { id: 'appetite', len: 1 };
  if (['заметка', 'заметку', 'заметки'].includes(w)) return { id: 'note', len: 1 };
  return null;
}

const stemOf = (w: string) => w.length >= 6 ? w.slice(0, -2) : w.length >= 4 ? w.slice(0, -1) : w;
/** Какие из вариантов списка названы в токенах idx: все слова варианта должны найтись. */
function matchOptions(options: readonly string[], t: Tok[], idx: number[]): string[] {
  const hits: string[] = [];
  for (const o of options) {
    const ws = norm(o).split(/[^a-zа-я0-9]+/).filter(Boolean); if (!ws.length) continue;
    if (ws.every(s => { const st = stemOf(s); return idx.some(i => t[i].w.startsWith(st)); })) hits.push(o);
  }
  // «Бледные» и «Бледно-розовые»: если один вариант — часть другого, берём более полный
  return hits.filter(a => !hits.some(b => b !== a && norm(b).includes(norm(a))));
}

export function parseVoice(text: string, lists: VoiceLists, species?: string): VoiceResult {
  const t = tokenize(text);
  const used = t.map(() => false);
  const fields: VoiceField[] = [];
  const scales: VoiceScale[] = [];
  let note = '';
  const isKw = (i: number) => !!kwAt(t, i) || !!scaleKindAt(t, i);
  const mark = (a: number, b: number) => { for (let i = a; i < b; i++) used[i] = true; };
  const span = (a: number, b: number): [number, number] => [t[a].start, t[b - 1].end];
  const put = (id: string, value: VoiceValue, a: number, b: number, uncertain?: string) => {
    const f = fields.find(x => x.id === id);
    const sp = span(a, b), src = text.slice(sp[0], sp[1]);
    if (f) {
      // названо дважды: берём последнее, но просим проверить, если значения разные
      const same = JSON.stringify(f.value) === JSON.stringify(value);
      f.value = value; f.spans.push(sp); f.source += ` · ${src}`; f.uncertain = uncertain ?? (same ? f.uncertain : 'названо дважды с разными значениями');
      return;
    }
    fields.push({ id, value, source: src, spans: [sp], uncertain });
  };
  /** Пропустить слова-заполнители и вернуть позицию значения. */
  const skipFill = (j: number) => { while (j < t.length && !t[j].punct && FILL.has(t[j].w)) j++; return j; };
  const skipUnits = (j: number) => { let k = 0; while (j < t.length && !t[j].punct && UNIT_W.has(t[j].w) && k < 3) { j++; k++; } return j; };

  // Окно «в той же фразе» после ключевого слова: до знака препинания и следующего ключевого слова.
  const windowAfter = (from: number, max = 5): number[] => {
    const idx: number[] = [];
    for (let j = from; j < t.length && idx.length < max; j++) { if (used[j] || (j > from && t[j].punct) || (j === from && t[j].punct) || isKw(j)) break; idx.push(j); }
    return idx;
  };


  type ScaleKind = 'csu' | 'fgs' | 'mgcs';
  function hintOf(w: string): 'dog' | 'cat' | undefined {
    if (/^(собак|canine)/.test(w)) return 'dog';
    if (/^(кошек|кошки|кошка|кошк|feline)/.test(w)) return 'cat';
    return undefined;
  }
  function scaleKindAt(tt: Tok[], j: number): { kind: ScaleKind; len: number; hint?: 'dog' | 'cat' } | null {
    if (j >= tt.length) return null;
    const w = tt[j].w, w1 = tt[j + 1]?.w ?? '', p1 = !!tt[j + 1]?.punct;
    let kind: ScaleKind | null = null, len = 0;
    if (w === 'csu' || w === 'цсу' || w.startsWith('колорад')) { kind = 'csu'; len = 1; }
    else if (w === 'fgs' || w === 'фгс' || w.startsWith('гримас') || w === 'grimace') { kind = 'fgs'; len = 1; }
    else if (w === 'mgcs' || w === 'мгкс' || w === 'глазго' || w === 'glasgow') { kind = 'mgcs'; len = 1; }
    else if ((w === 'шкала' || w === 'шкале' || w === 'шкалы') && !p1) {
      if (w1 === 'глазго' || w1 === 'glasgow' || w1 === 'mgcs' || w1 === 'мгкс') { kind = 'mgcs'; len = 2; }
      else if (w1.startsWith('гримас') || w1 === 'fgs' || w1 === 'фгс' || w1 === 'grimace') { kind = 'fgs'; len = 2; }
      else if (w1 === 'csu' || w1 === 'цсу') { kind = 'csu'; len = 2; }
    } else if (w.startsWith('модифицирован') && !p1) {
      if (w1 === 'глазго' || w1 === 'glasgow') { kind = 'mgcs'; len = 2; }
      else if ((w1 === 'шкала' || w1 === 'шкале') && tt[j + 2] && !tt[j + 1].punct && (tt[j + 2].w === 'глазго' || tt[j + 2].w === 'glasgow')) { kind = 'mgcs'; len = 3; }
    }
    if (!kind) return null;
    let hint: 'dog' | 'cat' | undefined;
    for (const k of [j - 2, j - 1]) if (k >= 0 && !tt[j].punct) { const h = hintOf(tt[k].w); if (h) hint = h; }
    let extra = 0;
    const a = tt[j + len], b = tt[j + len + 1];
    if (a && !a.punct) {
      const h = hintOf(a.w);
      if (h) { hint = h; extra = 1; }
      else if (['для', 'у'].includes(a.w) && b && !b.punct) { const h2 = hintOf(b.w); if (h2) { hint = h2; extra = 2; } }
    }
    return { kind, len: len + extra, hint };
  }
  const PREFIX = (w: string) => w === 'боль' || w === 'боли' || w === 'болью' || w.startsWith('сознани');
  const PRE_FILL = new Set(['по', 'балл', 'балла', 'баллов', 'оценка', 'оценке']);
  const POST_U = new Set(['балл', 'балла', 'баллов', 'из']);
  const FGS_INCOMPLETE = 'FGS: не все единицы оценены — уточните в окне шкалы';
  const CSU_BOTH = 'названы и балл, и особое состояние';
  function resolveKind(kind: ScaleKind, hint?: 'dog' | 'cat'): { scale: ScaleDef | undefined; uncertain?: string; label: string } {
    const sp = hint ?? patientSpecies(species);
    if (kind === 'csu') {
      if (sp === 'dog') return { scale: scaleById('csu_canine_acute_pain'), label: scaleById('csu_canine_acute_pain')?.name_ru ?? 'CSU' };
      if (sp === 'cat') return { scale: scaleById('csu_feline_acute_pain'), label: scaleById('csu_feline_acute_pain')?.name_ru ?? 'CSU' };
      return { scale: undefined, uncertain: 'уточните шкалу: CSU собаки или кошки', label: 'CSU' };
    }
    if (kind === 'fgs') {
      const sc = scaleById('feline_grimace_scale');
      const bad = sp === 'dog' && !!sc && !sc.species.includes('dog');
      return { scale: sc, uncertain: bad ? 'шкала FGS только для кошек' : undefined, label: sc?.name_ru ?? 'FGS' };
    }
    const sc = scaleById('modified_glasgow_coma_scale');
    return { scale: sc, label: sc?.name_ru ?? 'mGCS' };
  }
  function rangeMsg(scale: ScaleDef, total: number): string | undefined {
    if (!Number.isInteger(total)) return 'ожидается целый балл';
    if (total < scale.totalMin || total > scale.totalMax) return `балл ${total} вне диапазона шкалы (${scale.totalMin}–${scale.totalMax})`;
    return undefined;
  }
  /** Конец фразы после позиции: до следующего ключевого слова, точки или точки с запятой. Запятая не рвёт фразу. */
  function phraseEnd(from: number): number {
    let k = from;
    for (; k < t.length; k++) {
      if (k > from && isKw(k)) break;
      if (k > from && t[k].punct && /[.!;]/.test(t[k].raw)) break;
    }
    return k;
  }
  function mentionsIncomplete(from: number, to: number): boolean {
    if (to <= from) return false;
    const s = norm(text.slice(t[from].start, t[to - 1].end));
    return /не\s+(все(\s+единиц\w*)?\s+)?оцени/.test(s)
      || /не\s+(все(\s+единиц\w*)?\s+)?оцене?н/.test(s)
      || /(невозможно|нельзя|не\s+удалось|не\s+удаётся|не\s+удается)\s+оценить/.test(s)
      || /единиц\w*\s+не\s+оцен/.test(s)
      || /не\s+оцен(ил|ила|или|ён|ен|ены|ена|ено)/.test(s);
  }
  /** Особые состояния CSU, если шаблон начинается в j (запятые внутри допускаются). */
  function csuStateAt(tt: Tok[], j: number): { state: 'sleeping' | 'unrousable'; end: number } | null {
    if (j >= tt.length || tt[j].punct) return null;
    let from = j;
    if (['животное', 'пациент', 'пациента'].includes(tt[j].w)) {
      let k = j + 1; while (k < tt.length && tt[k].punct) k++;
      if (k >= tt.length) return null;
      from = k;
    }
    const idx: number[] = [];
    for (let k = from; k < tt.length && idx.length < 8; k++) {
      if (k > from && isKw(k)) break;
      // punct = «перед словом был знак»; само слово всё равно входит («спит, будится»).
      idx.push(k);
    }
    if (!idx.length) return null;
    const join = idx.map(i => tt[i].w).join(' ');
    const endAfter = (word: string, fromI = 0) => {
      const at = idx.findIndex((i, n) => n >= fromI && tt[i].w === word);
      return at >= 0 ? idx[at] + 1 : idx[idx.length - 1] + 1;
    };
    // \b в JS не работает с кириллицей — якорим пробелами.
    if (/не (удаётся|удается|удалось)( [а-я]+ ){0,3} *разбудить/.test(join) || /нельзя( [а-я]+ ){0,2} *разбудить/.test(join)) {
      return { state: 'unrousable', end: Math.max(endAfter('разбудить'), j + 1) };
    }
    if (/(^| )не будится($| )/.test(' ' + join + ' ') || /(^| )не просыпается($| )/.test(' ' + join + ' ')) {
      const w = join.includes('просыпается') ? 'просыпается' : 'будится';
      return { state: 'unrousable', end: Math.max(endAfter(w), j + 1) };
    }
    if (join.split(' ').includes('спит') && (join.split(' ').includes('будится') || /можно( [а-я]+)? разбудить/.test(join) || /разбудить можно/.test(join))) {
      const last = join.includes('разбудить') ? 'разбудить' : 'будится';
      let end = endAfter(last);
      if (join.includes('разбудить можно')) end = Math.max(end, endAfter('можно', 1));
      return { state: 'sleeping', end: Math.max(end, j + 1) };
    }
    return null;
  }
  function csuStateIn(from: number, to: number): { state: 'sleeping' | 'unrousable'; end: number; at: number } | null {
    for (let j = from; j < to; j++) {
      const st = csuStateAt(t, j);
      if (st && st.end <= to + 1) return { ...st, at: j };
    }
    return null;
  }
  function nearbyHint(from: number, to: number): 'dog' | 'cat' | undefined {
    for (let k = Math.max(0, from - 2); k < to; k++) { const h = hintOf(t[k].w); if (h) return h; }
    return undefined;
  }
  /** Разбор шкалы с позиции i. Возвращает конец (не включая), либо -1. */
  function takeScale(i: number): number {
    const prefix = PREFIX(t[i].w);
    let j = i;
    if (prefix) {
      j = i + 1;
      while (j < t.length && !t[j].punct && PRE_FILL.has(t[j].w)) j++;
    }
    let found = prefix ? scaleKindAt(t, j) : scaleKindAt(t, i);
    let start = i;
    if (!prefix && found) {
      let b = i - 1;
      while (b >= 0 && !used[b] && !t[b + 1].punct && PRE_FILL.has(t[b].w)) b--;
      if (b >= 0 && !used[b] && !t[i].punct && PREFIX(t[b].w)) start = b;
      j = i;
    }
    const stHere = !found ? csuStateAt(t, i) : null;
    if (!found && stHere) {
      let b = i - 1;
      while (b >= 0 && !used[b] && (t[b].punct || PRE_FILL.has(t[b].w) || PREFIX(t[b].w) || ['животное', 'пациент', 'пациента'].includes(t[b].w))) {
        if (!t[b].punct) start = b;
        const maybe = scaleKindAt(t, b);
        if (maybe?.kind === 'csu') { found = maybe; start = b; break; }
        b--;
      }
      if (prefix) start = i;
      const lookTo = Math.max(stHere.end, phraseEnd(stHere.end));
      // балл в той же фразе?
      let n: Num | null = null;
      for (let k = start; k < lookTo; k++) {
        if (used[k] || t[k].punct) continue;
        if (scaleKindAt(t, k) || PREFIX(t[k].w) || PRE_FILL.has(t[k].w)) continue;
        const cand = readNum(t, k, false);
        if (cand) { n = cand; break; }
      }
      const r = resolveKind('csu', (found && found.kind === 'csu' ? found.hint : undefined) ?? nearbyHint(start, lookTo));
      let end = Math.max(stHere.end, n ? n.next : start + 1);
      let msg = r.uncertain ?? (n ? CSU_BOTH : undefined);
      mark(start, end);
      scales.push({
        scaleId: r.scale?.id ?? '', total: n ? n.val : null, totalMax: r.scale?.totalMax ?? null,
        answers: {}, source: text.slice(t[start].start, t[end - 1].end), spans: [span(start, end)],
        uncertain: msg, label: r.label, specialState: stHere.state,
      });
      return end;
    }
    if (found) {
      const vs = skipFill(j + found.len);
      const n = readNum(t, vs, false);
      let end = n ? n.next : vs;
      let denom: number | undefined;
      if (n && t[end] && !t[end].punct && POST_U.has(t[end].w)) {
        if (t[end].w === 'из') {
          const n2 = readNum(t, end + 1, false);
          if (n2) { denom = n2.val; end = n2.next; } else end++;
        } else end++;
      }
      const lookTo = phraseEnd(end);
      const st = found.kind === 'csu' ? csuStateIn(start, lookTo) : null;
      if (st) end = Math.max(end, st.end);
      if (!n && !st) return -1;
      const r = resolveKind(found.kind, found.hint);
      let msg = (n?.uncertain) ?? r.uncertain;
      let answers: Record<string, ScaleAnswer> = {};
      let incomplete = false;
      let totalMax = r.scale?.totalMax ?? null;
      if (found.kind === 'fgs' && r.scale) {
        const full = r.scale.totalMax;
        const incWords = mentionsIncomplete(start, lookTo);
        if (incWords || (denom != null && denom !== full)) {
          incomplete = true;
          totalMax = denom ?? null;
          msg = msg ?? FGS_INCOMPLETE;
          end = Math.max(end, lookTo);
        } else {
          totalMax = full;
        }
      }
      if (st && n) msg = msg ?? CSU_BOTH;
      if (r.scale && n && !incomplete && !st) {
        msg = msg ?? rangeMsg(r.scale, n.val);
        answers = answersForVoiceTotal(r.scale, n.val);
      } else if (n && !st && !incomplete && !r.scale) {
        if (!Number.isInteger(n.val)) msg = msg ?? 'ожидается целый балл';
        else if (found.kind === 'csu') {
          const any = scaleById('csu_canine_acute_pain');
          if (any) msg = msg ?? rangeMsg(any, n.val);
        }
      } else if (r.scale && n && !incomplete && st) {
        const rg = rangeMsg(r.scale, n.val);
        if (rg) msg = msg ?? rg;
      }
      // добрать неоценённые единицы в источник
      if (incomplete) {
        const pe = phraseEnd(end);
        if (pe > end) end = pe;
      }
      mark(start, end);
      scales.push({
        scaleId: r.scale?.id ?? '', total: n ? n.val : null, totalMax,
        answers, source: text.slice(t[start].start, t[end - 1].end), spans: [span(start, end)],
        uncertain: msg, label: r.label, specialState: st?.state, incomplete: incomplete || undefined,
      });
      return end;
    }
    if (prefix) {
      const vs = skipFill(j);
      const n = readNum(t, vs, false);
      if (!n) return -1;
      const end = n.next;
      mark(i, end);
      scales.push({ scaleId: '', total: n.val, totalMax: null, answers: {}, source: text.slice(t[i].start, t[end - 1].end), spans: [span(i, end)], uncertain: 'шкала не названа', label: t[i].w.startsWith('сознани') ? 'сознание' : 'боль' });
      return end;
    }
    return -1;
  }

  for (let i = 0; i < t.length; i++) {
    if (used[i]) continue;
    const se = takeScale(i); if (se >= 0) { i = se - 1; continue; }
    const kw = kwAt(t, i); if (!kw) continue;
    const a = i, vs = skipFill(i + kw.len);
    switch (kw.id) {
      case 'note': { const rest = text.slice(t[i + 1]?.start ?? text.length).trim(); if (rest) { note = rest; mark(i, t.length); } i = t.length; break; }
      case 'temp': case 'weight': case 'pulse': case 'rr': {
        const n = readNum(t, vs, kw.id === 'temp' || kw.id === 'weight');
        if (!n) break;
        const msg = n.uncertain ?? (n.str.includes('.') && kw.id !== 'temp' && kw.id !== 'weight' ? 'ожидается целое число' : (kw.id === 'temp' ? check.temp(n) : kw.id === 'weight' ? check.weight(n) : check.int(n)));
        const end = skipUnits(n.next);
        mark(a, end); i = end - 1;
        put(kw.id, disp(n.str), a, end, msg);
        break;
      }
      case 'bp': {
        const s = readNum(t, vs, false); if (!s) break;
        let k = s.next, d: Num | null = null;
        if (t[k] && !t[k].punct && ['на', 'через', 'к', 'до'].includes(t[k].w)) k++;
        if (t[k] && !t[k].punct) d = readNum(t, k, false);
        let end = d ? d.next : s.next;
        end = skipUnits(end);
        let mapIn = '', msg: string | undefined = s.uncertain ?? check.int(s) ?? (d ? d.uncertain ?? check.int(d) : 'не названо нижнее давление');
        const m = t[end] && !t[end].punct && ['мад', 'мап'].includes(t[end].w) ? readNum(t, skipFill(end + 1), false) : null;
        if (m) { mapIn = m.str; end = skipUnits(m.next); msg = msg ?? check.int(m); }
        if (!msg && d && s.val < d.val) msg = 'верхнее меньше нижнего — проверьте';
        mark(a, end); i = end - 1;
        put('bp', makeBp(s.str, d?.str ?? '', mapIn), a, end, msg);
        break;
      }
      case 'crt': {
        let j = vs, rel: '<' | '>' | '' = '';
        if (t[j] && !t[j].punct && ['меньше', 'менее', 'быстрее', 'до', '<'].includes(t[j].w)) { rel = '<'; j++; }
        else if (t[j] && !t[j].punct && ['больше', 'более', 'свыше', 'дольше', '>'].includes(t[j].w)) { rel = '>'; j++; }
        else if (t[j]?.w === 'от') j++;
        const n1 = readNum(t, j, true, false) ?? (rel && t[j] && ['секунды', 'секунду'].includes(t[j].w) ? { str: '1', val: 1, next: j + 1, digits: false } : null); if (!n1) break;
        let n2: Num | null = null, k = n1.next;
        if (!rel) { if (t[k] && !t[k].punct && t[k].w === 'до') k++; if (t[k] && !t[k].punct) n2 = readNum(t, k, true, false); }
        let crt = '', msg: string | undefined = n1.uncertain, end = n1.next;
        if (rel === '<') { if (n1.val === 1) crt = CRT_OPTIONS[0]; else msg = 'нет такого варианта СНК'; }
        else if (rel === '>') { if (n1.val >= 2) crt = CRT_OPTIONS[2]; else msg = 'нет такого варианта СНК'; }
        else if (n2 && n1.val === 1 && n2.val === 2) { crt = CRT_OPTIONS[1]; end = n2.next; }
        else if (n1.val < 1) crt = CRT_OPTIONS[0];
        else if (n1.val === 2) { crt = ''; msg = msg ?? 'на границе: 2 с'; }
        else if (n1.val < 2) crt = CRT_OPTIONS[1];
        else crt = CRT_OPTIONS[2];
        end = skipUnits(end);
        mark(a, end); i = end - 1;
        const prev = fields.find(x => x.id === 'mucosa');
        const mu = prev && typeof prev.value === 'string' ? prev.value : '';
        const cur = mu.includes(' / ') ? mu.slice(0, mu.lastIndexOf(' / ')) : mu;
        if (prev) { prev.value = formatMucosa(cur, crt); prev.spans.push(span(a, end)); prev.source += ` · ${text.slice(t[a].start, t[end - 1].end)}`; if (msg && !prev.uncertain) prev.uncertain = msg; }
        else put('mucosa', crt, a, end, msg ?? (crt ? undefined : 'не удалось разобрать СНК'));
        break;
      }
      case 'mucosa': {
        const back = [i - 1, i - 2].filter(j => j >= 0 && !used[j] && !t[j + 1].punct && !isKw(j));
        const fw = windowAfter(i + 1, 4);
        const hits = matchOptions(lists.mucosa, t, [...back, ...fw]);
        const idx = [...back, ...fw].filter(j => hits.some(h => norm(h).split(/[^a-zа-я0-9]+/).some(s => s && t[j].w.startsWith(stemOf(s)))));
        const lo = Math.min(a, ...idx), hi = Math.max(i + kw.len, ...idx.map(j => j + 1));
        if (hits.length === 1) {
          const prev = fields.find(x => x.id === 'mucosa');
          const crt = prev && typeof prev.value === 'string' ? parseMucosaCrt(prev.value) : '';
          mark(lo, hi);
          if (prev) { prev.value = formatMucosa(hits[0], crt); prev.spans.push(span(lo, hi)); prev.source = `${text.slice(t[lo].start, t[hi - 1].end)} · ${prev.source}`; }
          else put('mucosa', hits[0], lo, hi);
        } else if (hits.length > 1) { mark(lo, hi); put('mucosa', '', lo, hi, `названо несколько: ${hits.join(', ')}`); }
        else if (fw.length) { const e = fw[fw.length - 1] + 1; mark(a, e); put('mucosa', '', a, e, `«${text.slice(t[fw[0]].start, t[e - 1].end)}» нет в списке слизистых`); }
        break;
      }
      case 'stool': case 'urine': case 'vomit': case 'appetite': {
        const opts = kw.id === 'stool' ? lists.stool : kw.id === 'vomit' ? lists.vomit : [];
        const fw = windowAfter(i + kw.len, 5);
        const b1 = i - 1 >= 0 && !used[i - 1] && !t[i].punct ? i - 1 : -1;
        const back = b1 >= 0 && !isKw(b1) ? [b1, ...(b1 - 1 >= 0 && !used[b1 - 1] && !t[b1].punct && !isKw(b1 - 1) ? [b1 - 1] : [])] : [];
        const hits = opts.length ? matchOptions(opts, t, [...back, ...fw]) : [];
        const optIdx = [...back, ...fw].filter(j => hits.some(h => norm(h).split(/[^a-zа-я0-9]+/).some(s => s && t[j].w.startsWith(stemOf(s)))));
        // полярность «был / не было / нет»
        const fwNeg = fw.filter(j => NEG.has(t[j].w)), fwPos = fw.filter(j => POS.has(t[j].w));
        let pol: 'yes' | 'no' | '' = '', pIdx: number[] = [];
        {
          if (fwNeg.length) { pol = 'no'; pIdx = [...fwNeg, ...fw.filter(j => POS.has(t[j].w) && fwNeg.some(n => n < j))]; }
          else if (fwPos.length) { pol = 'yes'; pIdx = fwPos; }
          else if (b1 >= 0) {
            const w = t[b1].w;
            if (w === 'нет' || w === 'без') { pol = 'no'; pIdx = [b1]; }
            else if (POS.has(w)) { if (b1 - 1 >= 0 && !used[b1 - 1] && !t[b1].punct && t[b1 - 1].w === 'не') { pol = 'no'; pIdx = [b1 - 1, b1]; } else { pol = 'yes'; pIdx = [b1]; } }
          }
        }
        const all = [i, ...optIdx, ...pIdx];
        const lo = Math.min(...all), hi2 = Math.max(Math.max(...all) + 1, i + kw.len);
        if (hits.length === 1) { mark(lo, hi2); put(kw.id, hits[0], lo, hi2); }
        else if (hits.length > 1) { mark(lo, hi2); put(kw.id, '', lo, hi2, `названо несколько: ${hits.join(', ')}`); }
        else if (pol) { mark(lo, hi2); put(kw.id, pol === 'yes' ? PM_YES : PM_NO, lo, hi2); }
        break;
      }
    }
  }
  // слизистая без слова «слизистые»: например «бледные» — только с проверкой
  if (!fields.some(f => f.id === 'mucosa' && f.value)) {
    const free = t.map((_, j) => j).filter(j => !used[j] && !isKw(j));
    const hits = matchOptions(lists.mucosa, t, free);
    if (hits.length === 1) {
      const idx = free.filter(j => norm(hits[0]).split(/[^a-zа-я0-9]+/).some(s => s && t[j].w.startsWith(stemOf(s))));
      const lo = Math.min(...idx), hi = Math.max(...idx) + 1;
      const prev = fields.find(x => x.id === 'mucosa');
      mark(lo, hi);
      if (prev) { prev.value = formatMucosa(hits[0], typeof prev.value === 'string' ? parseMucosaCrt(prev.value) : ''); prev.spans.push(span(lo, hi)); prev.source = `${text.slice(t[lo].start, t[hi - 1].end)} · ${prev.source}`; prev.uncertain = prev.uncertain ?? 'нет слова «слизистые» — проверьте'; }
      else put('mucosa', hits[0], lo, hi, 'нет слова «слизистые» — проверьте');
    }
  }
  // что осталось без разбора (кроме служебных слов) — одной строкой на фразу
  const unparsed: VoiceResult['unparsed'] = [];
  let run: number[] = [];
  const flush = () => {
    if (run.length && !run.every(j => STOP.has(t[j].w) || UNIT_W.has(t[j].w))) { const a = run[0], b = run[run.length - 1] + 1; unparsed.push({ text: text.slice(t[a].start, t[b - 1].end), span: span(a, b) }); }
    run = [];
  };
  for (let j = 0; j < t.length; j++) { if (used[j]) { flush(); continue; } if (t[j].punct) flush(); run.push(j); }
  flush();
  fields.sort((x, y) => VOICE_ROWS.indexOf(x.id as never) - VOICE_ROWS.indexOf(y.id as never));
  return { phrase: text, fields, scales, unparsed, note };
}
function parseMucosaCrt(v: string): string { const i = v.lastIndexOf(' / '); const c = i >= 0 ? v.slice(i + 3) : v; return (CRT_OPTIONS as readonly string[]).includes(c) ? c : ''; }
