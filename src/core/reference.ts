// Импорт/экспорт справочников (нормы, препараты, пути введения) одним JSON-файлом. Формат — REFERENCE-FORMAT.md.
import { isTabletUnit, TABLET_UNIT } from './tablets';
import { DEFAULT_FREQS, type Freq, type FreqKind } from './freq';
import { DEFAULT_MUCOSA, iniKey, type Mucosa, type Staff } from './lists';
import { diffNorms, emptyNorms, groupOf, NORM_GROUPS, NORM_PARAMS, validateNorms, type NormGroup, type NormsData } from './norms';

export const REF_FORMAT = 'icu-reference';
/** Единицы болюса / прерывистого введения. Если поле не задано, считается «мг/кг». */
export const BOLUS_UNITS = ['мг/кг', 'мкг/кг', 'мл/кг', 'Ед/кг', 'мэкв/кг'] as const;
export type BolusUnit = typeof BOLUS_UNITS[number];
export function isBolusUnit(s: string): s is BolusUnit { return (BOLUS_UNITS as readonly string[]).includes(s); }
/** Единицы диапазона CRI. */
export const CRI_UNITS = ['мкг/кг/мин', 'мг/кг/ч', 'мл/кг/ч', 'мл/кг/сут', 'мэкв/кг/ч', 'Ед/кг/ч'] as const;
export type CriUnit = typeof CRI_UNITS[number];
export function isCriUnit(s: string): s is CriUnit { return (CRI_UNITS as readonly string[]).includes(s); }
/** Диапазоны доз поставляет клиника. Новые поля — отдельно для собаки и кошки. Старые doseMin/doseMax и criMin/criMax читаются как общий диапазон для обоих видов. Щенку и котёнку взрослые диапазоны не переносятся. */
export interface Drug {
  name: string; concentration: string; concUnit: string; defaultRoute: string;
  doseMin?: string; doseMax?: string;
  bolusUnit?: string; bolusDogMin?: string; bolusDogMax?: string; bolusCatMin?: string; bolusCatMax?: string; bolusSource?: string;
  criMin?: string; criMax?: string; criUnit?: string; criDogMin?: string; criDogMax?: string; criCatMin?: string; criCatMax?: string; criSource?: string;
  note: string;
  /** Кто и когда добавил препарат в справочник вручную (инициалы и ISO-время). Нет у старых и утверждённых записей. Хранится внутри версии списка, поэтому синхронизируется вместе с ней. */
  addedBy?: string;
  addedAt?: string;
  /** Торговые синонимы для поиска (например, «Серения» → «Маропитант»). */
  synonyms?: string[];
  /** Разрешённые пути введения из справочника. */
  allowedRoutes?: string[];
  /** Режим дозирования: по весу (мг/мл), фиксированный объём (мл) или таблетки (мг/таб). */
  dosingMode?: 'weight' | 'fixed_ml' | 'tab';
  /** Кто и когда последним правил карточку препарата в справочнике. */
  editedBy?: string;
  editedAt?: string;
}
export type DoseSpecies = 'dog' | 'cat';
/** Вид для подсказки дозы: только собака или кошка. Щенок, котёнок и «другое» — без подсказки, диапазон не выводится и не заимствуется. */
export function doseSpeciesOf(species?: string, normGroup?: string): DoseSpecies | '' {
  const g = groupOf({ normGroup }, species);
  return g === 'dog' || g === 'cat' ? g : '';
}
function rangeOf(min?: string, max?: string): { min: string; max: string } | null {
  const a = (min || '').trim(), b = (max || '').trim();
  return a || b ? { min: a, max: b } : null;
}
/** Диапазон для вида: сначала поля вида, иначе общий legacy-диапазон (оба вида). Для щенка/котёнка — никогда. */
export function doseRangeFor(d: Drug, mode: 'bolus' | 'cri', species?: string, normGroup?: string): { min: string; max: string; unit: string } | null {
  const sp = doseSpeciesOf(species, normGroup);
  if (!sp) return null;
  if (mode === 'cri') {
    const own = sp === 'dog' ? rangeOf(d.criDogMin, d.criDogMax) : rangeOf(d.criCatMin, d.criCatMax);
    const r = own ?? rangeOf(d.criMin, d.criMax);
    return r ? { ...r, unit: (d.criUnit || '').trim() } : null;
  }
  const own = sp === 'dog' ? rangeOf(d.bolusDogMin, d.bolusDogMax) : rangeOf(d.bolusCatMin, d.bolusCatMax);
  const r = own ?? rangeOf(d.doseMin, d.doseMax);
  return r ? { ...r, unit: (d.bolusUnit || 'мг/кг').trim() || 'мг/кг' } : null;
}
/** Подсказка диапазона по виду и кратности. Только подсказка, ничего не блокирует. */
export function drugDoseHint(d: Drug, mode: 'bolus' | 'cri', species?: string, normGroup?: string): string | null {
  const r = doseRangeFor(d, mode, species, normGroup);
  if (!r) return null;
  const who = doseSpeciesOf(species, normGroup) === 'dog' ? 'собака' : 'кошка';
  const u = r.unit ? ` ${r.unit}` : '';
  const title = mode === 'cri' ? 'Диапазон CRI по справочнику' : 'Диапазон по справочнику';
  return `${title} (${who}): ${r.min || '—'}–${r.max || '—'}${u}`;
}
export interface ParsedRef { norms?: Partial<Record<NormGroup, NormsData[NormGroup]>>; drugs?: Drug[]; routes?: string[]; frequencies?: Freq[]; staff?: Staff[]; mucosa?: Mucosa[]; stool?: string[]; vomit?: string[]; mental?: string[] }
export interface ParseResult { ok: boolean; errors: string[]; warnings: string[]; data?: ParsedRef }

const str = (v: unknown): string => (v == null ? '' : typeof v === 'number' ? String(v) : typeof v === 'string' ? v.trim() : '');
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** editedStaff: индекс сохраняемой карточки; старые дубли между другими сотрудниками не мешают её сохранить. */
export function parseReference(text: string, editedStaff?: number): ParseResult {
  const errors: string[] = [], warnings: string[] = [];
  let raw: unknown;
  try { raw = JSON.parse(text); } catch { return { ok: false, errors: ['Файл не читается как JSON'], warnings }; }
  if (!isObj(raw) || raw.format !== REF_FORMAT) return { ok: false, errors: [`Это не файл справочников (нужно "format": "${REF_FORMAT}")`], warnings };
  if (raw.formatVersion !== 1) return { ok: false, errors: ['Неизвестная версия формата (поддерживается 1)'], warnings };
  const data: ParsedRef = {};
  if (raw.norms !== undefined) {
    if (!isObj(raw.norms)) errors.push('«norms» должен быть объектом');
    else {
      data.norms = {};
      for (const [g, v] of Object.entries(raw.norms)) {
        const grp = NORM_GROUPS.find(x => x.id === g);
        if (!grp) { warnings.push(`Неизвестная группа норм «${g}» пропущена`); continue; }
        if (!isObj(v)) { errors.push(`Нормы «${g}»: нужен объект`); continue; }
        const limits: Record<string, { min: string; max: string }> = {};
        const lim = isObj(v.limits) ? v.limits : {};
        for (const k of Object.keys(lim)) if (!NORM_PARAMS.some(p => p.key === k)) warnings.push(`Показатель «${k}» (${g}) неизвестен и пропущен`);
        for (const p of NORM_PARAMS) { const l = isObj(lim[p.key]) ? (lim[p.key] as Record<string, unknown>) : {}; limits[p.key] = { min: str(l.min).replace(',', '.'), max: str(l.max).replace(',', '.') }; }
        data.norms[grp.id] = { source: str(v.source), approvedOn: str(v.approvedOn), limits };
      }
      const probe = emptyNorms(); for (const g of NORM_GROUPS) if (data.norms[g.id]) probe[g.id] = data.norms[g.id]!;
      const e = validateNorms(probe); if (e) errors.push(e);
      for (const g of NORM_GROUPS) { const a = data.norms[g.id]?.approvedOn; if (a && !/^\d{4}-\d{2}-\d{2}$/.test(a)) errors.push(`${g.label}: дата утверждения в формате ГГГГ-ММ-ДД`); }
    }
  }
  if (raw.drugs !== undefined) {
    if (!Array.isArray(raw.drugs)) errors.push('«drugs» должен быть списком');
    else {
      const seen = new Set<string>(); data.drugs = [];
      raw.drugs.forEach((d, i) => {
        if (!isObj(d) || !str(d.name)) { errors.push(`Препарат №${i + 1}: нет названия`); return; }
        const name = str(d.name), key = name.toLowerCase();
        if (seen.has(key)) { errors.push(`Препарат «${name}» повторяется`); return; }
        seen.add(key);
        const num = (v: unknown) => str(v).replace(',', '.');
        const pair = (label: string, min: string, max: string) => {
          if ((min && !isFinite(Number(min))) || (max && !isFinite(Number(max)))) { errors.push(`Препарат «${name}»: ${label} — числа`); return false; }
          if (min && max && Number(min) > Number(max)) { errors.push(`Препарат «${name}»: нижняя граница ${label} больше верхней`); return false; }
          return true;
        };
        const dmin = num(d.doseMin), dmax = num(d.doseMax);
        const bDogMin = num(d.bolusDogMin), bDogMax = num(d.bolusDogMax), bCatMin = num(d.bolusCatMin), bCatMax = num(d.bolusCatMax);
        const cmin = num(d.criMin), cmax = num(d.criMax);
        const cDogMin = num(d.criDogMin), cDogMax = num(d.criDogMax), cCatMin = num(d.criCatMin), cCatMax = num(d.criCatMax);
        const bolusUnit = str(d.bolusUnit), bolusSource = str(d.bolusSource);
        const criUnit = str(d.criUnit), criSource = str(d.criSource);
        if (!pair('болюс', dmin, dmax) || !pair('болюс (собака)', bDogMin, bDogMax) || !pair('болюс (кошка)', bCatMin, bCatMax)) return;
        if (!pair('CRI', cmin, cmax) || !pair('CRI (собака)', cDogMin, cDogMax) || !pair('CRI (кошка)', cCatMin, cCatMax)) return;
        if (bolusUnit && !isBolusUnit(bolusUnit)) { errors.push(`Препарат «${name}»: единица болюса — мг/кг, мкг/кг, мл/кг, Ед/кг или мэкв/кг`); return; }
        if (criUnit && !isCriUnit(criUnit)) { errors.push(`Препарат «${name}»: единица CRI — мкг/кг/мин, мг/кг/ч, мл/кг/ч, мл/кг/сут, мэкв/кг/ч или Ед/кг/ч`); return; }
        const rec: Drug = { name, concentration: str(d.concentration), concUnit: isTabletUnit(str(d.concUnit)) ? TABLET_UNIT : str(d.concUnit), defaultRoute: str(d.defaultRoute), doseMin: dmin, doseMax: dmax, note: str(d.note) };
        const put = (k: keyof Drug, v: string) => { if (v) (rec as unknown as Record<string, string>)[k] = v; };
        put('bolusUnit', bolusUnit); put('bolusDogMin', bDogMin); put('bolusDogMax', bDogMax); put('bolusCatMin', bCatMin); put('bolusCatMax', bCatMax); put('bolusSource', bolusSource);
        put('addedBy', str(d.addedBy)); put('addedAt', str(d.addedAt)); put('editedBy', str(d.editedBy)); put('editedAt', str(d.editedAt));
        put('criMin', cmin); put('criMax', cmax); put('criUnit', criUnit); put('criDogMin', cDogMin); put('criDogMax', cDogMax); put('criCatMin', cCatMin); put('criCatMax', cCatMax); put('criSource', criSource);
        if (Array.isArray(d.synonyms)) { const syn = d.synonyms.map(str).filter(Boolean); if (syn.length) rec.synonyms = syn; }
        if (Array.isArray(d.allowedRoutes)) { const ar = d.allowedRoutes.map(str).filter(Boolean); if (ar.length) rec.allowedRoutes = ar; }
        const dm = str(d.dosingMode);
        if (dm === 'weight' || dm === 'fixed_ml' || dm === 'tab') rec.dosingMode = dm;
        data.drugs!.push(rec);
      });
    }
  }
  if (raw.routes !== undefined) {
    if (!Array.isArray(raw.routes)) errors.push('«routes» должен быть списком');
    else {
      const seen = new Set<string>(); data.routes = [];
      for (const r of raw.routes) { const t = str(r); if (!t) { errors.push('Путь введения не может быть пустым'); continue; } if (seen.has(t.toLowerCase())) { errors.push(`Путь «${t}» повторяется`); continue; } seen.add(t.toLowerCase()); data.routes.push(t); }
    }
  }
  if (raw.frequencies !== undefined) {
    if (!Array.isArray(raw.frequencies)) errors.push('«frequencies» должен быть списком');
    else {
      const seen = new Set<string>(); data.frequencies = [];
      raw.frequencies.forEach((x, i) => {
        if (!isObj(x) || !str(x.label)) { errors.push(`Кратность №${i + 1}: нет названия`); return; }
        const label = str(x.label);
        if (seen.has(label.toLowerCase())) { errors.push(`Кратность «${label}» повторяется`); return; }
        seen.add(label.toLowerCase());
        const kind = (str(x.kind) || 'timed') as FreqKind;
        if (!['timed', 'once', 'prn', 'cri'].includes(kind)) { errors.push(`Кратность «${label}»: kind должен быть timed, once, prn или cri`); return; }
        const num = (v: unknown) => { const t = str(v).replace(',', '.'); if (!t) return null; const n = Number(t); return isFinite(n) && n > 0 ? n : NaN; };
        const perDay = num(x.perDay), intervalH = num(x.intervalH);
        if (Number.isNaN(perDay) || Number.isNaN(intervalH)) { errors.push(`Кратность «${label}»: perDay и intervalH — положительные числа`); return; }
        const fh = Array.isArray(x.fixedHours) ? x.fixedHours.map(h => Number(h)) : [];
        if (fh.some(h => !Number.isInteger(h) || h < 0 || h > 23)) { errors.push(`Кратность «${label}»: fixedHours — целые часы 0–23`); return; }
        if (kind === 'timed' && perDay == null && intervalH == null && !fh.length) { errors.push(`Кратность «${label}»: нужен perDay, intervalH или fixedHours`); return; }
        data.frequencies!.push({ label, kind, perDay, intervalH, fixedHours: fh });
      });
    }
  }
  for (const key of ['stool', 'vomit', 'mental'] as const) {
    if (raw[key] === undefined) continue;
    if (!Array.isArray(raw[key])) { errors.push(`«${key}» должен быть списком`); continue; }
    const seen = new Set<string>(); data[key] = [];
    for (const r of raw[key] as unknown[]) { const t = str(r); if (!t) { errors.push(`«${key}»: пустое значение`); continue; } if (seen.has(t.toLowerCase())) { errors.push(`«${key}»: «${t}» повторяется`); continue; } seen.add(t.toLowerCase()); data[key]!.push(t); }
  }
  if (raw.mucosa !== undefined) {
    if (!Array.isArray(raw.mucosa)) errors.push('«mucosa» должен быть списком');
    else {
      const seen = new Set<string>(); data.mucosa = [];
      raw.mucosa.forEach((m, i) => {
        if (!isObj(m) || !str(m.name)) { errors.push(`Слизистые №${i + 1}: нет названия`); return; }
        const name = str(m.name), color = str(m.color) || '#CCCCCC';
        if (!/^#[0-9a-fA-F]{6}$/.test(color)) { errors.push(`Слизистые «${name}»: цвет в формате #RRGGBB`); return; }
        if (seen.has(name.toLowerCase())) { errors.push(`Слизистые «${name}» повторяются`); return; }
        seen.add(name.toLowerCase()); data.mucosa!.push({ name, color: color.toUpperCase() });
      });
    }
  }
  if (raw.staff !== undefined) {
    if (!Array.isArray(raw.staff)) errors.push('«staff» должен быть списком');
    else {
      const seen = new Map<string, Staff>(); data.staff = [];
      const target: unknown = editedStaff === undefined ? undefined : raw.staff[editedStaff];
      const targetKey = isObj(target) ? iniKey(str(target.initials)) : null;
      raw.staff.forEach((m, i) => {
        if (!isObj(m)) { errors.push(`Сотрудник №${i + 1}: нужен объект`); return; }
        const initials = str(m.initials).toUpperCase(), fullName = str(m.fullName);
        if (!initials) { errors.push(`Сотрудник №${i + 1}: нет инициалов`); return; }
        const prev = seen.get(iniKey(initials));
        if (prev && !(targetKey !== null && i !== editedStaff && targetKey !== iniKey(initials))) { errors.push(`Инициалы «${initials}» повторяются: ${prev.fullName || prev.initials}${prev.archived ? ' (в архиве)' : ''} и ${fullName || initials}${m.archived === true ? ' (в архиве)' : ''}`); return; }
        const rec: Staff = { fullName, initials, role: str(m.role), ...(m.archived === true ? { archived: true } : {}) };
        if (m.accessRole === 'doctor' || m.accessRole === 'assistant') rec.accessRole = m.accessRole;
        for (const f of ['department', 'phone', 'note'] as const) { const v = str(m[f]); if (v) rec[f] = v; }
        if (!prev) seen.set(iniKey(initials), rec); data.staff!.push(rec);
      });
    }
  }
  if (!Object.keys(data).length) warnings.push('В файле нет известных разделов (norms, drugs, routes, frequencies, staff, mucosa, stool, vomit, mental)');
  return { ok: errors.length === 0, errors, warnings, data };
}

export interface Current { norms: NormsData; drugs: Drug[]; routes: string[]; frequencies: Freq[]; staff: Staff[]; mucosa: Mucosa[]; stool: string[]; vomit: string[]; mental: string[] }
/** Нормы после импорта: группа из файла заменяет группу целиком, отсутствующие группы не трогаются. */
export function mergeNorms(cur: NormsData, imp: ParsedRef['norms']): NormsData {
  const out: NormsData = JSON.parse(JSON.stringify(cur));
  if (imp) for (const g of NORM_GROUPS) if (imp[g.id]) out[g.id] = JSON.parse(JSON.stringify(imp[g.id]));
  return out;
}
export interface ListDiff { added: string[]; removed: string[]; changed: string[] }
/** Пустые и отсутствующие поля доз считаем одинаковыми, чтобы старые файлы без cri* не считались изменёнными. */
export function sameDrug(a: Drug, b: Drug): boolean {
  const v = (d: Drug) => [d.concentration, d.concUnit, d.defaultRoute, d.doseMin || '', d.doseMax || '', d.bolusUnit && d.bolusUnit !== 'мг/кг' ? d.bolusUnit : '', d.bolusDogMin || '', d.bolusDogMax || '', d.bolusCatMin || '', d.bolusCatMax || '', d.bolusSource || '', d.criMin || '', d.criMax || '', d.criUnit || '', d.criDogMin || '', d.criDogMax || '', d.criCatMin || '', d.criCatMax || '', d.criSource || '', d.note || '', (d.synonyms || []).join('|'), (d.allowedRoutes || []).join('|'), d.dosingMode || ''].join('\0');
  return a.name.toLowerCase() === b.name.toLowerCase() && v(a) === v(b);
}
export function diffDrugs(a: Drug[], b: Drug[]): ListDiff {
  const ka = new Map(a.map(d => [d.name.toLowerCase(), d])), kb = new Map(b.map(d => [d.name.toLowerCase(), d]));
  return {
    added: b.filter(d => !ka.has(d.name.toLowerCase())).map(d => d.name),
    removed: a.filter(d => !kb.has(d.name.toLowerCase())).map(d => d.name),
    changed: b.filter(d => { const o = ka.get(d.name.toLowerCase()); return o && !sameDrug(o, d); }).map(d => d.name),
  };
}
export function diffRoutes(a: string[], b: string[]): ListDiff {
  const la = new Set(a.map(x => x.toLowerCase())), lb = new Set(b.map(x => x.toLowerCase()));
  return { added: b.filter(x => !la.has(x.toLowerCase())), removed: a.filter(x => !lb.has(x.toLowerCase())), changed: [] };
}
export function diffFreqs(a: Freq[], b: Freq[]): ListDiff {
  const ka = new Map(a.map(d => [d.label.toLowerCase(), d])), kb = new Map(b.map(d => [d.label.toLowerCase(), d]));
  return {
    added: b.filter(d => !ka.has(d.label.toLowerCase())).map(d => d.label),
    removed: a.filter(d => !kb.has(d.label.toLowerCase())).map(d => d.label),
    changed: b.filter(d => { const o = ka.get(d.label.toLowerCase()); return o && JSON.stringify(o) !== JSON.stringify(d); }).map(d => d.label),
  };
}
export function diffStaff(a: Staff[], b: Staff[]): ListDiff {
  const ka = new Map(a.map(d => [d.initials, d])), kb = new Map(b.map(d => [d.initials, d]));
  return { added: b.filter(d => !ka.has(d.initials)).map(d => d.initials), removed: a.filter(d => !kb.has(d.initials)).map(d => d.initials), changed: b.filter(d => { const o = ka.get(d.initials); return o && JSON.stringify(o) !== JSON.stringify(d); }).map(d => d.initials) };
}
export function diffMucosa(a: Mucosa[], b: Mucosa[]): ListDiff {
  const ka = new Map(a.map(d => [d.name.toLowerCase(), d])), kb = new Map(b.map(d => [d.name.toLowerCase(), d]));
  return { added: b.filter(d => !ka.has(d.name.toLowerCase())).map(d => d.name), removed: a.filter(d => !kb.has(d.name.toLowerCase())).map(d => d.name), changed: b.filter(d => { const o = ka.get(d.name.toLowerCase()); return o && JSON.stringify(o) !== JSON.stringify(d); }).map(d => d.name) };
}
export interface Preview { normChanges: number; drugs: ListDiff | null; routes: ListDiff | null; freqs: ListDiff | null; staff: ListDiff | null; mucosa: ListDiff | null; stool: ListDiff | null; vomit: ListDiff | null; mental: ListDiff | null; total: number }
export function previewImport(cur: Current, imp: ParsedRef): Preview {
  const normChanges = imp.norms ? diffNorms(cur.norms, mergeNorms(cur.norms, imp.norms)).length : 0;
  const drugs = imp.drugs ? diffDrugs(cur.drugs, imp.drugs) : null;
  const routes = imp.routes ? diffRoutes(cur.routes, imp.routes) : null;
  const freqs = imp.frequencies ? diffFreqs(cur.frequencies, imp.frequencies) : null;
  const staff = imp.staff ? diffStaff(cur.staff, imp.staff) : null;
  const mucosa = imp.mucosa ? diffMucosa(cur.mucosa, imp.mucosa) : null;
  const stool = imp.stool ? diffRoutes(cur.stool, imp.stool) : null;
  const vomit = imp.vomit ? diffRoutes(cur.vomit, imp.vomit) : null;
  const mental = imp.mental ? diffRoutes(cur.mental, imp.mental) : null;
  const n = (d: ListDiff | null) => (d ? d.added.length + d.removed.length + d.changed.length : 0);
  return { normChanges, drugs, routes, freqs, staff, mucosa, stool, vomit, mental, total: normChanges + [drugs, routes, freqs, staff, mucosa, stool, vomit, mental].reduce((t, d) => t + n(d), 0) };
}
export function exportReference(cur: Current, normsVersion: number | null, exportedAt: string): string {
  return JSON.stringify({ format: REF_FORMAT, formatVersion: 1, exportedAt, normsVersion, norms: cur.norms, drugs: cur.drugs, routes: cur.routes, frequencies: cur.frequencies, staff: cur.staff, mucosa: cur.mucosa, stool: cur.stool, vomit: cur.vomit, mental: cur.mental }, null, 2);
}
export function emptyTemplate(): string {
  return JSON.stringify({ format: REF_FORMAT, formatVersion: 1, title: '', norms: emptyNorms(), drugs: [], routes: [], frequencies: DEFAULT_FREQS, staff: [], mucosa: DEFAULT_MUCOSA, stool: [], vomit: [], mental: [] }, null, 2);
}
