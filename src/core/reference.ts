// Импорт/экспорт справочников (нормы, препараты, пути введения) одним JSON-файлом. Формат — REFERENCE-FORMAT.md.
import { DEFAULT_FREQS, type Freq, type FreqKind } from './freq';
import { DEFAULT_MUCOSA, type Mucosa, type Staff } from './lists';
import { diffNorms, emptyNorms, NORM_GROUPS, NORM_PARAMS, validateNorms, type NormGroup, type NormsData } from './norms';

export const REF_FORMAT = 'icu-reference';
/** Единицы диапазона CRI. Болюс / прерывистое введение — всегда мг/кг. */
export const CRI_UNITS = ['мкг/кг/мин', 'мг/кг/ч', 'мл/кг/ч'] as const;
export type CriUnit = typeof CRI_UNITS[number];
export function isCriUnit(s: string): s is CriUnit { return (CRI_UNITS as readonly string[]).includes(s); }
/** Диапазоны доз поставляются пустыми — их вносит клиника. doseMin/doseMax — болюс/прерывисто, мг/кг; cri* — CRI. */
export interface Drug {
  name: string; concentration: string; concUnit: string; defaultRoute: string;
  doseMin?: string; doseMax?: string;
  criMin?: string; criMax?: string; criUnit?: string; criSource?: string;
  note: string;
}
/** Подсказка диапазона: при CRI — поля cri*, иначе болюс (мг/кг). Только подсказка, ничего не блокирует. */
export function drugDoseHint(d: Drug, mode: 'bolus' | 'cri'): string | null {
  if (mode === 'cri') {
    if (!d.criMin && !d.criMax) return null;
    const u = (d.criUnit || '').trim();
    return `Диапазон CRI по справочнику: ${d.criMin || '—'}–${d.criMax || '—'}${u ? ' ' + u : ''}`;
  }
  if (!d.doseMin && !d.doseMax) return null;
  return `Диапазон по справочнику: ${d.doseMin || '—'}–${d.doseMax || '—'} мг/кг`;
}
export interface ParsedRef { norms?: Partial<Record<NormGroup, NormsData[NormGroup]>>; drugs?: Drug[]; routes?: string[]; frequencies?: Freq[]; staff?: Staff[]; mucosa?: Mucosa[]; stool?: string[]; vomit?: string[]; mental?: string[] }
export interface ParseResult { ok: boolean; errors: string[]; warnings: string[]; data?: ParsedRef }

const str = (v: unknown): string => (v == null ? '' : typeof v === 'number' ? String(v) : typeof v === 'string' ? v.trim() : '');
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

export function parseReference(text: string): ParseResult {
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
        const dmin = num(d.doseMin), dmax = num(d.doseMax), cmin = num(d.criMin), cmax = num(d.criMax);
        const criUnit = str(d.criUnit), criSource = str(d.criSource);
        if ((dmin && !isFinite(Number(dmin))) || (dmax && !isFinite(Number(dmax)))) { errors.push(`Препарат «${name}»: диапазон доз — числа`); return; }
        if (dmin && dmax && Number(dmin) > Number(dmax)) { errors.push(`Препарат «${name}»: нижняя граница дозы больше верхней`); return; }
        if ((cmin && !isFinite(Number(cmin))) || (cmax && !isFinite(Number(cmax)))) { errors.push(`Препарат «${name}»: диапазон CRI — числа`); return; }
        if (cmin && cmax && Number(cmin) > Number(cmax)) { errors.push(`Препарат «${name}»: нижняя граница CRI больше верхней`); return; }
        if (criUnit && !isCriUnit(criUnit)) { errors.push(`Препарат «${name}»: единица CRI — мкг/кг/мин, мг/кг/ч или мл/кг/ч`); return; }
        const rec: Drug = { name, concentration: str(d.concentration), concUnit: str(d.concUnit), defaultRoute: str(d.defaultRoute), doseMin: dmin, doseMax: dmax, note: str(d.note) };
        if (cmin) rec.criMin = cmin;
        if (cmax) rec.criMax = cmax;
        if (criUnit) rec.criUnit = criUnit;
        if (criSource) rec.criSource = criSource;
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
      const seen = new Set<string>(); data.staff = [];
      raw.staff.forEach((m, i) => {
        if (!isObj(m)) { errors.push(`Сотрудник №${i + 1}: нужен объект`); return; }
        const initials = str(m.initials).toUpperCase(), fullName = str(m.fullName);
        if (!initials) { errors.push(`Сотрудник №${i + 1}: нет инициалов`); return; }
        if (seen.has(initials)) { errors.push(`Инициалы «${initials}» повторяются`); return; }
        seen.add(initials); data.staff!.push({ fullName, initials, role: str(m.role) });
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
  const v = (d: Drug) => [d.concentration, d.concUnit, d.defaultRoute, d.doseMin || '', d.doseMax || '', d.criMin || '', d.criMax || '', d.criUnit || '', d.criSource || '', d.note || ''].join('\0');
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
