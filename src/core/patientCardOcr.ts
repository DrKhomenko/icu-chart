// Разбор текста карточки пациента/владельца (E-note, распечатка или Live Text с фото).
// Ничего не сохраняет автоматически: возвращает черновик с уверенностью по каждому полю и нераспознанные строки.
import { normalizePhoneHref } from './patientMeta';

export type FieldConfidence = 'high' | 'low';

export interface ParsedField<T = string> {
  value: T;
  confidence: FieldConfidence;
}

export interface ParsedAge {
  birthDate?: string;
  ageYears?: string;
  ageMonths?: string;
  raw: string;
}

export interface PatientCardDraft {
  name?: ParsedField<string>;
  species?: ParsedField<'собака' | 'кошка' | 'другое'>;
  breed?: ParsedField<string>;
  age?: ParsedField<ParsedAge>;
  ownerName?: ParsedField<string>;
  ownerPhone?: ParsedField<string>;
  code?: ParsedField<string>;
  unrecognizedLines: string[];
}

const PHONE_RE = /(?:\+7|8|7)[\s().-]*\d{3}[\s().-]*\d{3}[\s().-]*\d{2}[\s().-]*\d{2}|\+\d[\d\s().-]{6,16}\d/;

function parseSpeciesValue(raw: string): { value: 'собака' | 'кошка' | 'другое'; confidence: FieldConfidence } | null {
  const s = raw.trim().toLowerCase();
  if (!s) return null;
  if (/^(?:собака|пёс|пес|кобель|сука|щенок|dog|canine)(?![а-яёa-z])/.test(s)) return { value: 'собака', confidence: 'high' };
  if (/^(?:кошка|кот|котёнок|котенок|cat|feline)(?![а-яёa-z])/.test(s)) return { value: 'кошка', confidence: 'high' };
  if (/(?:^|[^а-яёa-z])(?:собак|кобел|сук|щен|dog|canine)/.test(s)) return { value: 'собака', confidence: 'low' };
  if (/(?:^|[^а-яёa-z])(?:кошк|кот(?![а-яёa-z])|котят|котён|котен|cat|feline)/.test(s)) return { value: 'кошка', confidence: 'low' };
  if (/^(?:грызун|кролик|птица|хорёк|хорек|экзот|другое|rabbit|bird|ferret)(?![а-яёa-z])/.test(s)) return { value: 'другое', confidence: 'high' };
  return null;
}

function validIsoDate(y: number, m: number, d: number): string | null {
  if (y < 1990 || y > 2100 || m < 1 || m > 12 || d < 1 || d > 31) return null;
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return null;
  return String(y).padStart(4, '0') + '-' + String(m).padStart(2, '0') + '-' + String(d).padStart(2, '0');
}

function parseAgeValue(raw: string): { value: ParsedAge; confidence: FieldConfidence } | null {
  const s = raw.trim();
  if (!s) return null;
  // ДД.ММ.ГГГГ или ДД/ММ/ГГГГ
  const dmy = s.match(/\b(\d{1,2})[./-](\d{1,2})[./-](\d{4})\b/);
  if (dmy) {
    const iso = validIsoDate(Number(dmy[3]), Number(dmy[2]), Number(dmy[1]));
    if (iso) return { value: { birthDate: iso, raw: s }, confidence: 'high' };
  }
  // ГГГГ-ММ-ДД
  const ymd = s.match(/\b(\d{4})-(\d{2})-(\d{2})\b/);
  if (ymd) {
    const iso = validIsoDate(Number(ymd[1]), Number(ymd[2]), Number(ymd[3]));
    if (iso) return { value: { birthDate: iso, raw: s }, confidence: 'high' };
  }
  // Дробные годы: 1,5 года / 1.5 г
  const decY = s.match(/(\d+)[.,](\d+)\s*(?:г\.?|год|года|лет|y|yr)(?![а-яёa-z])/i);
  if (decY) {
    const yrs = Number(decY[1]);
    const frac = Number('0.' + decY[2]);
    const mos = Math.round(frac * 12);
    return {
      value: { ageYears: String(yrs), ...(mos > 0 ? { ageMonths: String(mos) } : {}), raw: s },
      confidence: 'low',
    };
  }
  const ym = s.match(/(\d{1,2})\s*(?:г\.?|год(?:а|ов)?|лет|y|yr)(?![а-яёa-z])/i);
  const mm = s.match(/(\d{1,2})\s*(?:м\.?|мес(?:\.|яц(?:а|ев)?)?|mo|mon)(?![а-яёa-z])/i);
  if (ym || mm) {
    const ageYears = ym ? ym[1] : undefined;
    const ageMonths = mm ? mm[1] : undefined;
    return { value: { ...(ageYears ? { ageYears } : {}), ...(ageMonths ? { ageMonths } : {}), raw: s }, confidence: 'high' };
  }
  return null;
}

type LabelKey = 'name' | 'species' | 'breed' | 'age' | 'ownerName' | 'ownerPhone' | 'code';

const LABEL_PATTERNS: readonly { key: LabelKey; re: RegExp }[] = [
  { key: 'ownerPhone', re: /^(?:телефон(?:\s+владельца)?|тел\.?|моб\.?|контакт(?:ный\s+тел\.?)?|phone|tel\.?)\s*[:\-–—]?\s*(.+)$/i },
  { key: 'ownerName', re: /^(?:владелец|хозяин|клиент|фио(?:\s+владельца)?|owner)\s*[:\-–—]\s*(.+)$/i },
  { key: 'code', re: /^(?:номер\s+карты|карта(?:\s*№)?|код(?:\s+пациента)?|мед\.?\s*карта|id(?:\s+пациента)?|№\s*карты|№)\s*[:\-–—]?\s*(.+)$/i },
  { key: 'name', re: /^(?:кличка|пациент|животное|имя\s+животного|name|patient)\s*[:\-–—]\s*(.+)$/i },
  { key: 'species', re: /^(?:вид(?:\s+животного)?|species)\s*[:\-–—]\s*(.+)$/i },
  { key: 'breed', re: /^(?:порода|breed)\s*[:\-–—]\s*(.+)$/i },
  { key: 'age', re: /^(?:возраст|дата\s+рождения|д\.?\s*р\.?|рожд\.?|age|dob)\s*[:\-–—]?\s*(.+)$/i },
];

function cleanVal(v: string): string {
  return v.replace(/^[\s:«"']+|["'»\s,;]+$/g, '').replace(/\s+/g, ' ').trim();
}

/** Разбивает строку с несколькими явными метками (например, «Кличка: Барсик, вид: кот; порода: метис»). */
function splitSegments(line: string): string[] {
  // Режем по «, » или «; » только перед известным ключом с двоеточием/точкой.
  return line
    .split(/(?:;|,(?=\s*(?:кличка|пациент|вид|порода|возраст|д\.?\s*р\.?|дата\s+рождения|владелец|хозяин|клиент|фио|тел(?:ефон)?|моб|код|карта|номер\s+карты|id)(?![а-яёa-z])))/i)
    .map(s => s.trim())
    .filter(Boolean);
}

export function parsePatientCard(text: string): PatientCardDraft {
  const draft: PatientCardDraft = { unrecognizedLines: [] };
  const rawLines = text.replace(/\r\n?/g, '\n').split('\n').map(l => l.trim()).filter(Boolean);

  for (const rawLine of rawLines) {
    const segments = splitSegments(rawLine);
    let lineMatched = false;

    for (const seg of segments) {
      let matched = false;
      for (const { key, re } of LABEL_PATTERNS) {
        const m = seg.match(re);
        if (!m) continue;
        let val = cleanVal(m[1]);
        if (!val) continue;

        // Если в строке владельца приписан телефон («Владелец: Петрова А.В. тел. +7978...») — разделим.
        if (key === 'ownerName') {
          const inlinePhone = val.match(/(?:,?\s*(?:тел\.?|телефон|моб\.?)\s*[:\-–—]?\s*)?((?:\+7|8|7)[\s().-]*\d{3}[\s().-]*\d{3}[\s().-]*\d{2}[\s().-]*\d{2})/);
          if (inlinePhone) {
            if (!draft.ownerPhone && normalizePhoneHref(inlinePhone[1])) {
              draft.ownerPhone = { value: inlinePhone[1].trim(), confidence: 'high' };
            }
            val = cleanVal(val.slice(0, inlinePhone.index));
          }
        }

        if (key === 'ownerPhone') {
          const pm = val.match(PHONE_RE);
          const candidate = pm ? pm[0].trim() : val;
          if (normalizePhoneHref(candidate)) {
            if (!draft.ownerPhone) draft.ownerPhone = { value: candidate, confidence: pm ? 'high' : 'low' };
            matched = true;
          }
        } else if (key === 'species') {
          const sp = parseSpeciesValue(val);
          if (sp) {
            if (!draft.species) draft.species = sp;
            matched = true;
          }
        } else if (key === 'age') {
          const age = parseAgeValue(val);
          if (age) {
            if (!draft.age) draft.age = age;
            matched = true;
          }
        } else if (key === 'code') {
          const code = val.replace(/^№\s*/, '').trim();
          if (code && !draft.code) {
            draft.code = { value: code, confidence: code.length >= 2 ? 'high' : 'low' };
            matched = true;
          }
        } else if (key === 'name') {
          if (!draft.name) {
            draft.name = { value: val, confidence: val.length >= 2 ? 'high' : 'low' };
            matched = true;
          }
        } else if (key === 'breed') {
          if (!draft.breed) {
            draft.breed = { value: val, confidence: val.length >= 2 ? 'high' : 'low' };
            matched = true;
          }
        } else if (key === 'ownerName') {
          if (val && !draft.ownerName) {
            draft.ownerName = { value: val, confidence: val.length >= 3 ? 'high' : 'low' };
            matched = true;
          }
        }
        if (matched) break;
      }

      if (matched) {
        lineMatched = true;
        continue;
      }

      // Эвристика без явной метки: телефон, дата рождения или вид животного.
      const pm = seg.match(PHONE_RE);
      if (pm && !draft.ownerPhone && normalizePhoneHref(pm[0])) {
        draft.ownerPhone = { value: pm[0].trim(), confidence: 'low' };
        lineMatched = true;
        continue;
      }
      if (!draft.age) {
        const dmy = seg.match(/^\d{1,2}[./-]\d{1,2}[./-]\d{4}$/);
        if (dmy) {
          const age = parseAgeValue(seg);
          if (age) {
            draft.age = { value: age.value, confidence: 'low' };
            lineMatched = true;
            continue;
          }
        }
      }
      if (!draft.species && seg.length <= 24) {
        const sp = parseSpeciesValue(seg);
        if (sp) {
          draft.species = { value: sp.value, confidence: 'low' };
          lineMatched = true;
          continue;
        }
      }
    }

    if (!lineMatched) draft.unrecognizedLines.push(rawLine);
  }

  return draft;
}

export function hasParsedFields(d: PatientCardDraft): boolean {
  return !!(d.name || d.species || d.breed || d.age || d.ownerName || d.ownerPhone || d.code);
}
