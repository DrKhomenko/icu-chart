// Катетеры пациента: каждая постановка и снятие — отдельное событие (kind 'catheter') в таблице events.
// Отдельной таблицы нет, поэтому сервер синхронизации обновлять не нужно. Порогов «сколько стоять» нет.
import type { MarkEvent } from '../db/db';
import { clinicClock, slotIndexOf } from './day';
import { fromLocalInput } from './timeinput';

export const CATH_SITES = [
  { id: 'cephalic', label: 'передняя', full: 'передняя (v. cephalica)' },
  { id: 'saphenous_lat', label: 'задняя', full: 'задняя (латеральная подкожная)' },
  { id: 'saphenous_med', label: 'медиальная', full: 'медиальная подкожная' },
  { id: 'jugular', label: 'яремная', full: 'яремная' },
  { id: 'other', label: 'другое', full: 'другое' },
] as const;
export type CathSide = 'L' | 'R' | '';
export interface CatheterOp {
  op: 'place' | 'remove';
  mode?: 'new' | 'replace';
  /** Размер G числом строкой: «22». */
  size?: string;
  site?: string;
  siteOther?: string;
  side?: CathSide;
  /** Кто ставил / снял (инициалы или ФИО). */
  by?: string;
  reason?: string;
}
export interface CatheterView {
  id: string; patientDayId: string; placedAt: string; mode: 'new' | 'replace' | ''; size: string; site: string; siteOther: string; side: CathSide; by: string; author: string;
  removedAt: string | null; removeReason: string; removedBy: string;
}

export function normSize(raw: string): string { return raw.trim().replace(/\s*[gGгГ]\s*$/, '').replace(',', '.'); }
export function catheterError(f: { size: string; site: string; siteOther?: string; by: string; at: string }): string | null {
  if (!/^\d{1,2}$/.test(normSize(f.size))) return 'Размер — число G, например 22';
  if (!f.site) return 'Выберите место';
  if (f.site === 'other' && !(f.siteOther ?? '').trim()) return 'Опишите место';
  if (!f.by.trim()) return 'Кто ставил?';
  if (!f.at || !fromLocalInput(f.at)) return 'Дата и время постановки';
  return null;
}

/** Сборка катетеров из событий всех суток пациента. Последнее по createdAt событие каждого вида побеждает; void — отменено. */
export function buildCatheters(events: readonly MarkEvent[]): CatheterView[] {
  const by = new Map<string, MarkEvent[]>();
  for (const e of events) if (e.kind === 'catheter' && e.catheter) by.set(e.rowId, [...(by.get(e.rowId) ?? []), e]);
  const out: CatheterView[] = [];
  for (const [id, list] of by) {
    const last = (op: 'place' | 'remove') => list.filter(e => e.catheter!.op === op).sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
    const p = last('place');
    if (!p || p.status === 'void') continue;
    const r = last('remove');
    const rm = r && r.status !== 'void' ? r : undefined;
    const c = p.catheter!;
    out.push({ id, patientDayId: p.patientDayId, placedAt: p.time, mode: c.mode ?? '', size: c.size ?? '', site: c.site ?? '', siteOther: c.siteOther ?? '', side: c.side ?? '', by: c.by ?? '', author: p.authorInitials,
      removedAt: rm ? rm.time : null, removeReason: rm?.catheter?.reason ?? '', removedBy: rm ? (rm.catheter?.by || rm.authorInitials) : '' });
  }
  return out.sort((a, b) => b.placedAt.localeCompare(a.placedAt));
}
export const activeCatheters = (cs: CatheterView[], now: Date) => cs.filter(c => !c.removedAt || new Date(c.removedAt) > now);

const ymd = (d: Date) => Date.UTC(clinicClock(d).getFullYear(), clinicClock(d).getMonth(), clinicClock(d).getDate());
/** Номер суток: день постановки — 1-е сутки; считается до снятия (или до «сейчас»). */
export function catheterDayN(placedAt: string, end: Date | string): number {
  const a = new Date(placedAt), b = new Date(end);
  return Math.max(1, Math.round((ymd(b) - ymd(a)) / 86400000) + 1);
}
export function dayOrdinal(n: number): string { return n + (n % 10 === 3 && n % 100 !== 13 ? '-и' : '-е') + ' сутки'; }
export function siteText(c: Pick<CatheterView, 'site' | 'siteOther' | 'side'>): string {
  const s = c.site === 'other' ? c.siteOther.trim() : CATH_SITES.find(x => x.id === c.site)?.label ?? c.site;
  const side = c.side === 'L' ? 'лев.' : c.side === 'R' ? 'прав.' : '';
  return [side, s].filter(Boolean).join(' ');
}
const p2 = (n: number) => String(n).padStart(2, '0');
export const ddmm = (iso: string) => { const d = new Date(iso); return p2(clinicClock(d).getDate()) + '.' + p2(clinicClock(d).getMonth() + 1); };
export const ddmmhhmm = (iso: string) => { const d = new Date(iso); return ddmm(iso) + ' ' + p2(clinicClock(d).getHours()) + ':' + p2(clinicClock(d).getMinutes()); };
/** «Катетер 22G · лев. передняя · 15.12 · 2-е сутки»; снятый — «… · снят 17.12 · 3 сут.». */
export function catheterLine(c: CatheterView, now: Date): string {
  const head = ['Катетер ' + (c.size ? c.size + 'G' : ''), siteText(c), ddmm(c.placedAt)].filter(x => x.trim()).map(x => x.trim());
  const removed = c.removedAt && new Date(c.removedAt) <= now;
  if (!removed) return [...head, dayOrdinal(catheterDayN(c.placedAt, now))].join(' · ');
  return [...head, 'снят ' + ddmm(c.removedAt!), 'стоял ' + catheterDayN(c.placedAt, c.removedAt!) + ' сут.'].join(' · ');
}
/** Полная строка для листа и PDF. */
export function catheterFull(c: CatheterView, now: Date): string {
  const removed = !!c.removedAt && new Date(c.removedAt) <= now;
  return ['Катетер ' + (c.size ? c.size + 'G' : '—'), siteText(c), 'поставлен ' + ddmmhhmm(c.placedAt), c.mode === 'replace' ? 'замена' : c.mode === 'new' ? 'новый' : '', c.by ? 'ставил ' + c.by : '',
    ...(removed ? ['снят ' + ddmmhhmm(c.removedAt!), c.removeReason ? 'причина: ' + c.removeReason : '', c.removedBy, 'стоял ' + catheterDayN(c.placedAt, c.removedAt!) + ' сут.'] : [dayOrdinal(catheterDayN(c.placedAt, now))])]
    .filter(x => x && x.trim()).join(' · ');
}
/** Катетеры, стоявшие хотя бы часть интервала [from, to). */
export function cathetersInRange(cs: CatheterView[], from: number, to: number): CatheterView[] {
  return cs.filter(c => +new Date(c.placedAt) < to && (!c.removedAt || +new Date(c.removedAt) >= from));
}
/** Клетки сетки суток: постановка — «22G», снятие — «снят» в свой час. */
export function catheterCells(cs: CatheterView[], dayKey: string): Map<number, string> {
  const m = new Map<number, { at: string; t: string }[]>();
  const put = (iso: string, t: string) => { const i = slotIndexOf(dayKey, new Date(iso)); if (i != null) m.set(i, [...(m.get(i) ?? []), { at: iso, t }]); };
  for (const c of cs) { put(c.placedAt, c.size ? c.size + 'G' : 'кат.'); if (c.removedAt) put(c.removedAt, 'снят'); }
  return new Map([...m].map(([k, v]) => [k, v.sort((a, b) => a.at.localeCompare(b.at)).map(x => x.t).join(' ')]));
}
