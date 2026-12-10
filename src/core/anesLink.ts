// Передача между листом ОРИТ и наркозной картой. Оба сайта на одном origin (drkhomenko.github.io, разные пути), но у установленных иконок iPad хранилища разные,
// поэтому данные идут (1) в ссылке и (2) через сервер клиники событиями kind:'anesthesia'. Здесь — только ссылки; без сети и без базы.
import type { AnesPatient } from './anesthesia';

export const ANES_APP_PATH = '../anesthesia-chart/';
const q = (o: Record<string, string | undefined>): string => {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(o)) if (v != null && v.trim() !== '') p.set(k, v.trim().slice(0, 300));
  return p.toString();
};
/** Адрес наркозной карты рядом с этим сайтом: …/icu-chart/ → …/anesthesia-chart/. */
export function anesthesiaBase(baseUri: string): string { return new URL(ANES_APP_PATH, baseUri).href; }

/** Ссылка «начать анестезию у этого пациента»: параметры в #-части (на сервер не уходят). */
export function startUrl(base: string, a: { linkId: string; patientId: string; dayId: string; dayDate: string; patient: AnesPatient }): string {
  const p = a.patient;
  return `${base}#/icu?${q({ v: '1', link: a.linkId, pid: a.patientId, day: a.dayId, date: a.dayDate, name: p.name, sp: p.species, w: p.weightKg, age: p.age, code: p.code, al: p.allergies, own: p.owner })}`;
}
export const openCaseUrl = (base: string, caseId: string): string => `${base}#/case/${encodeURIComponent(caseId)}/header`;
export const caseUrlPdf = (base: string, caseId: string): string => `${base}#/case/${encodeURIComponent(caseId)}/print`;

export interface ReturnImport { link: string; day: string; caseId: string; caseNumber: string; startAt: string | null; endAt: string | null; procedure: string }
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/;
/** Разбор «возврата из наркозной карты» (#/anesthesia?...). Битое → null, ничего не записывается. */
export function parseReturn(hash: string): ReturnImport | null {
  const m = /^#\/anesthesia\?(.*)$/.exec(hash);
  if (!m) return null;
  const p = new URLSearchParams(m[1]);
  if (p.get('v') !== '1') return null;
  const link = p.get('link') ?? '', day = p.get('day') ?? '';
  if (!link || !day) return null;
  const t = (k: string): string | null => { const v = p.get(k); return v && ISO.test(v) && Number.isFinite(Date.parse(v)) ? v : null; };
  const startAt = t('start'), endAt = t('end');
  if (!startAt && !endAt) return null;
  if (startAt && endAt && Date.parse(endAt) < Date.parse(startAt)) return null;
  return { link, day, caseId: p.get('case') ?? '', caseNumber: p.get('num') ?? '', startAt, endAt, procedure: (p.get('proc') ?? '').slice(0, 300) };
}
