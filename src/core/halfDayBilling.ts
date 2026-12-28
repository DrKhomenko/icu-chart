// Черновик списания за смену врачей для ручного копирования в E-note. Ничего не пишет в E-note и в карту.
// Препараты — по отметкам «выполнено» в смене, включая назначения, отменённые позже при выписке; «Свой» не списывается.
import type { InfEvent, MarkEvent, Prescription } from '../db/db';
import { isProcedure } from './procedures';
import { buildInfusions, infusionTotal } from './infusion';
import { enoteDrugOf } from './enoteDrugMap';
import { parseTabQty, isTabletUnit } from './tablets';
import { givenVolume, rxVolume } from './volume';
import { slotStart } from './day';
import { hhmm } from './day';
import { rxParts } from './lists';

export type Half = 0 | 1;
/** Смены врачей: дневная 09:00–19:00 календарного дня листа, ночная 19:00–09:00 следующего утра.
 *  Утро 09:00–12:00 дневной смены лежит на предыдущем листе ОРИТ (сутки листа с 12:00). */
export function halfRange(dayKey: string, half: Half): { from: Date; to: Date; label: string } {
  const noon = slotStart(dayKey, 0);
  const at = (dayOffset: number, hour: number) => { const d = new Date(noon); d.setDate(d.getDate() + dayOffset); d.setHours(hour, 0, 0, 0); return d; };
  return half === 0
    ? { from: at(0, 9), to: at(0, 19), label: 'Дневная смена · 09:00–19:00' }
    : { from: at(0, 19), to: at(1, 9), label: 'Ночная смена · 19:00–09:00' };
}
const inRange = (iso: string, from: Date, to: Date) => { const t = new Date(iso).getTime(); return t >= from.getTime() && t < to.getTime(); };

export interface GivenDrug { drug: string; route: string; dose: string; times: string[] }

/** Доза и концентрация как в строке назначения, без «нет дозы» и пустых «—». */
function doseText(rx: Prescription): string {
  return rxParts(rx).slice(0, 2).map(p => p.text).filter(t => t && t !== '—' && t !== 'нет дозы').join(' · ');
}

export interface GivenMark { rx: Prescription; ev: MarkEvent }

/** Последняя отметка каждой клетки назначения; void снимает выполнение. */
function latestRxMarks(events: readonly MarkEvent[]): MarkEvent[] {
  const latest = new Map<string, MarkEvent>();
  for (const e of events) if (e.kind === 'rx') {
    const k = `${e.patientDayId}|${e.rowId}|${e.slot}`; const b = latest.get(k);
    if (!b || e.createdAt > b.createdAt) latest.set(k, e);
  }
  return [...latest.values()].sort((a, b) => a.time.localeCompare(b.time));
}

/** Выполненные введения препаратов клиники за полусутки, по одному на отметку. «Свой» не списывается. */
export function givenMarks(rxs: readonly Prescription[], events: readonly MarkEvent[], from: Date, to: Date): GivenMark[] {
  const byId = new Map(rxs.map(r => [r.id, r]));
  const out: GivenMark[] = [];
  for (const ev of latestRxMarks(events)) {
    if (ev.status !== 'done' || !inRange(ev.time, from, to)) continue;
    const rx = byId.get(ev.rowId);
    if (!rx || rx.ownerSupply || isProcedure(rx)) continue;
    out.push({ rx, ev });
  }
  return out;
}

/** Выполненные введения препаратов клиники за полусутки. Последняя отметка клетки решает: void снимает выполнение. */
export function givenDrugs(rxs: readonly Prescription[], events: readonly MarkEvent[], from: Date, to: Date): GivenDrug[] {
  const out = new Map<string, GivenDrug>();
  for (const { rx, ev } of givenMarks(rxs, events, from, to)) {
    // Курс на следующих сутках — копия с новым id. Одна строка, только если совпали препарат, путь, доза и концентрация.
    const dose = doseText(rx);
    const k = `${rx.drug}|${rx.route}|${dose}`;
    const g = out.get(k) ?? { drug: rx.drug, route: rx.route, dose, times: [] };
    g.times.push(hhmm(ev.time));
    out.set(k, g);
  }
  return [...out.values()];
}

/** Инфузии, которые шли в эти полусутки (хотя бы часть времени), по раствору. */
export function infusionsInHalf(infEvents: readonly InfEvent[], from: Date, to: Date): string[] {
  const by = new Map<string, InfEvent[]>();
  for (const e of infEvents) if (!e.voidedAt) { const l = by.get(e.infusionId) ?? []; l.push(e); by.set(e.infusionId, l); }
  const out: string[] = [];
  for (const list of by.values()) {
    list.sort((a, b) => a.time.localeCompare(b.time) || a.createdAt.localeCompare(b.createdAt));
    const start = list.find(e => e.kind === 'start');
    if (!start) continue;
    const stop = list.find(e => e.kind === 'stop');
    const s = new Date(start.time).getTime(), e = stop ? new Date(stop.time).getTime() : Infinity;
    if (s < to.getTime() && e > from.getTime()) out.push(start.solution || list[0].solution);
  }
  return out;
}

/** Постановка в/в катетера или первый старт инфузии в полусутках — повод предложить систему, удлинитель и катетер. */
export function needsLineHint(events: readonly MarkEvent[], infEvents: readonly InfEvent[], from: Date, to: Date): boolean {
  const placed = events.some(e => e.kind === 'catheter' && e.status !== 'void' && e.catheter?.op === 'place' && inRange(e.time, from, to));
  const started = infEvents.some(e => !e.voidedAt && e.kind === 'start' && inRange(e.time, from, to));
  return placed || started;
}

export const SYRINGES = ['1', '2', '5', '10', '20'] as const;
export const MANUAL_ITEMS = ['Паучи', 'Стерильные салфетки', 'Антисептик', 'Марля', 'Пробирки'] as const;
export const LINE_ITEMS = ['Система для инфузии', 'Удлинитель системы', 'В/в катетер'] as const;

export interface Qty { value: string; editedBy?: string }
export interface HalfDraft {
  pads: Qty; gloves: Qty;
  /** Шприцы, которые сотрудник правил или очистил вручную: автоподсчёт их не трогает. */
  syringeEdited?: Record<string, boolean>;
  syringes: Record<string, string>;
  line: Record<string, string>;
  manual: Record<string, string>;
}
export const emptyDraft = (): HalfDraft => ({
  pads: { value: '3' }, gloves: { value: '3' },
  syringes: Object.fromEntries(SYRINGES.map(s => [s, ''])),
  line: Object.fromEntries(LINE_ITEMS.map(s => [s, ''])),
  manual: Object.fromEntries(MANUAL_ITEMS.map(s => [s, ''])),
});

/** Названия и единицы как во вкладке «Расходные материалы» E-note. Нет в списке — название черновика, без выдуманной номенклатуры. */
export const ENOTE_SUPPLY: Record<string, { name: string; unit: string }> = {
  'Пелёнки': { name: 'Пеленки 90*60', unit: 'шт' },
  'Перчатки': { name: 'Перчатки хирургические', unit: 'пара' },
  'Система для инфузии': { name: 'Система инфузионная', unit: 'шт' },
  'Удлинитель системы': { name: 'Удлинитель системы МАГИСТРАЛЬ ОБЫЧНАЯ', unit: 'шт' },
  'В/в катетер': { name: 'Катетер в/в ( канюля интравенозная)', unit: 'шт' },
  'Паучи': { name: 'Пауч физиология', unit: 'шт' },
  'Марля': { name: 'Марля рулон', unit: '' },
};
const supplyLine = (name: string, qty: string) => {
  const m = ENOTE_SUPPLY[name];
  return `— ${m ? m.name : name}: ${qty.trim()}${m?.unit ? ' ' + m.unit : ''}`.trimEnd();
};

const qtyLine = (name: string, q: Qty, unit: string) => !q.value.trim() ? null
  : `— ${name}: ${q.value.trim()} ${unit}${q.editedBy ? ` · ${q.editedBy}` : ' (по умолчанию)'}`;

export function halfDayText(p: { label: string; date: string; patient: string; code?: string; drugs: GivenDrug[]; infusions: string[]; draft: HalfDraft; lineHint: boolean }): string {
  const d = p.draft;
  const out = [`Списание · ${p.label} · сутки ОРИТ ${p.date.split('-').reverse().join('.')}`, [p.patient, p.code && `№ карты ${p.code}`].filter(Boolean).join(' · ')];
  const block = (title: string, lines: (string | null)[]) => { const ls = lines.filter((l): l is string => !!l); if (ls.length) out.push('', title + ':', ...ls); };
  block('Препараты (выполнено)', p.drugs.map(g => `— ${g.drug}${g.dose ? ' ' + g.dose : ''}${g.route ? ' (' + g.route + ')' : ''} — введений: ${g.times.length} (${g.times.join(', ')})`));
  block('Инфузии', p.infusions.map(s => `— ${s}`));
  block('Расходные материалы', [
    qtyLine(ENOTE_SUPPLY['Пелёнки'].name, d.pads, ENOTE_SUPPLY['Пелёнки'].unit),
    qtyLine(ENOTE_SUPPLY['Перчатки'].name, d.gloves, ENOTE_SUPPLY['Перчатки'].unit),
    ...SYRINGES.filter(s => d.syringes[s]?.trim()).map(s => `— Шприц ${s} мл: ${d.syringes[s].trim()} шт`),
    ...LINE_ITEMS.filter(n => (d.line[n] ?? '').trim()).map(n => supplyLine(n, d.line[n])),
    ...MANUAL_ITEMS.filter(n => (d.manual[n] ?? '').trim()).map(n => supplyLine(n, d.manual[n])),
  ]);
  return out.join('\n');
}

export interface ConsumableItem { name: string; qty: number; unit: string }

const parseQty = (v?: string): number | null => {
  const n = Number(String(v ?? '').trim().replace(',', '.'));
  return Number.isFinite(n) && n > 0 ? n : null;
};

/** Структурированный список расходников с точными названиями E-note и заметки по препаратам/инфузиям без выдуманных количеств. */
export function halfDayConsumables(p: { drugs: GivenDrug[]; infusions: string[]; draft: HalfDraft; billed?: BilledShift }): { items: ConsumableItem[]; notes: string[] } {
  const d = p.draft;
  const items: ConsumableItem[] = [];
  const push = (key: string, raw?: string, nameOverride?: string, unitOverride?: string) => {
    const qty = parseQty(raw);
    if (qty == null) return;
    const m = ENOTE_SUPPLY[key];
    items.push({ name: nameOverride ?? m?.name ?? key, qty, unit: unitOverride ?? m?.unit ?? '' });
  };
  push('Пелёнки', d.pads.value);
  push('Перчатки', d.gloves.value);
  for (const s of SYRINGES) push(s, d.syringes[s], `Шприц ${s} мл`, 'шт');
  for (const n of LINE_ITEMS) push(n, d.line[n]);
  for (const n of MANUAL_ITEMS) push(n, d.manual[n]);
  for (const it of p.billed?.items ?? []) items.push({ ...it });
  const merged = new Map<string, ConsumableItem>();
  for (const it of items) {
    const k = `${it.name}|${it.unit}`;
    const b = merged.get(k);
    if (b) b.qty = roundQty(b.qty + it.qty, it.unit); else merged.set(k, { ...it });
  }
  const notes = p.billed ? p.billed.notes : [
    ...p.drugs.map(g => `${g.drug}${g.dose ? ' ' + g.dose : ''}${g.route ? ' (' + g.route + ')' : ''} — введений: ${g.times.length}`),
    ...p.infusions.map(s => `Инфузия: ${s}`),
  ];
  return { items: [...merged.values()], notes };
}

export interface BilledShift { items: ConsumableItem[]; notes: string[] }
type DrugRef = { name: string; bolusUnit?: string; criUnit?: string };

const roundQty = (n: number, unit?: string) => { const k = unit === 'таб' ? 1000 : 100; const r = Math.round(n * k) / k; return r === 0 && n > 0 ? Math.round(n * 10000) / 10000 : r; };
const numOf = (s: string) => { const n = Number(s.trim().replace(',', '.')); return Number.isFinite(n) && n > 0 ? n : null; };
const routeNorm = (s: string) => s.trim().toLowerCase().replace(/ё/g, 'е').replace(/\s+/g, ' ');
/** Инъекционные пути листа ОРИТ. CRI, внутрь, зонд, местно, ингаляции, интраназально, ректально — не инъекции шприцем. */
const INJECTION_ROUTES = new Set(['в/в', 'в/в болюс', 'вв', 'внутривенно', 'в/м', 'внутримышечно', 'п/к', 'подкожно', 'внутрикостно', 'в/к', 'эпидурально', 'интратрахеально']);
export const isInjectionRoute = (route: string) => INJECTION_ROUTES.has(routeNorm(route));

/** Вес листа — последняя неотменённая запись веса, как в печати листа. */
export function dayWeightKg(events: readonly MarkEvent[], patientDayId: string): number | null {
  const w = events.filter(e => e.patientDayId === patientDayId && e.kind === 'weight' && e.status !== 'void').sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
  return w && w.value != null ? numOf(String(w.value)) : null;
}

const drugOf = (rx: Prescription, drugs: readonly DrugRef[]) => drugs.find(d => d.name.toLowerCase() === rx.drug.trim().toLowerCase()) ?? null;

/** Фактическая доза из отметки («0,5 мл», «20 мг», «½ таб»); без неё — объём по назначению. null — достоверно не известно. */
function givenAmount(g: GivenMark, weightKg: number | null, drugs: readonly DrugRef[], want: 'ml' | 'tab'): number | null {
  const v = g.ev.value == null ? '' : String(g.ev.value).trim();
  if (v) {
    const m = /^(.+?)\s*(мл|мг|мкг|ед|таб)\.?$/i.exec(v);
    if (!m) return null;
    const unit = m[2].toLowerCase();
    if (want === 'tab') return unit === 'таб' ? parseTabQty(m[1]) : null;
    if (unit === 'таб') return null;
    const vol = givenVolume(m[1], unit === 'ед' ? 'ЕД' : unit, g.rx.concentration, g.rx.concUnit);
    return vol?.ok && vol.per === 'dose' ? vol.ml : null;
  }
  if (want === 'tab') return isTabletUnit(g.rx.concUnit) ? parseTabQty(g.rx.tabQty ?? '') : null;
  const vol = rxVolume(g.rx, weightKg, drugOf(g.rx, drugs));
  return vol?.ok && vol.per === 'dose' ? vol.ml : null;
}

/** Шприцы по объёму одного введения. */
export function syringesForVolume(vol: number): Partial<Record<(typeof SYRINGES)[number], number>> {
  if (!(vol > 0)) return {};
  const size = (v: number) => v <= 0.5 ? '1' : v <= 2 ? '2' : v <= 5 ? '5' : v <= 10 ? '10' : '20';
  if (vol <= 20) return { [size(vol)]: 1 };
  const n = Math.floor(vol / 20 + 1e-9), rest = vol - n * 20;
  return rest > 1e-6 ? { '20': n, [size(rest)]: 1 } : { '20': n };
}

/** Автоподсчёт шприцев на каждое выполненное инъекционное введение смены. Объём неизвестен — шприц не добавляется. */
export function autoSyringes(marks: readonly GivenMark[], events: readonly MarkEvent[], drugs: readonly DrugRef[] = []): Record<string, number> {
  const out: Record<string, number> = Object.fromEntries(SYRINGES.map(s => [s, 0]));
  for (const g of marks) {
    if (!isInjectionRoute(g.rx.route)) continue;
    const ml = givenAmount(g, dayWeightKg(events, g.rx.patientDayId), drugs, 'ml');
    if (ml == null) continue;
    for (const [s, n] of Object.entries(syringesForVolume(ml))) out[s] += n ?? 0;
  }
  return out;
}

/** Шприцы для черновика: ручная правка или очистка поля важнее автоподсчёта. */
export function withAutoSyringes(draft: HalfDraft, auto: Record<string, number>): HalfDraft {
  const syringes = { ...draft.syringes };
  for (const s of SYRINGES) if (!draft.syringeEdited?.[s] && !(syringes[s] ?? '').trim() && auto[s] > 0) syringes[s] = String(auto[s]);
  return { ...draft, syringes };
}

const noteOf = (rx: Prescription, n: number) => { const dose = doseText(rx); return `${rx.drug}${dose ? ' ' + dose : ''}${rx.route ? ' (' + rx.route + ')' : ''} — введений: ${n}`; };

/**
 * Препараты и инфузии смены для items E-note. В items — только однозначное соответствие словарю и достоверно известное
 * количество в учётной единице; всё остальное остаётся в notes без количеств.
 */
export function billedShift(p: { marks: readonly GivenMark[]; events: readonly MarkEvent[]; infEvents: readonly InfEvent[]; infusions: readonly string[]; from: Date; to: Date; now: Date; drugs?: readonly DrugRef[] }): BilledShift {
  const drugs = p.drugs ?? [];
  const items = new Map<string, ConsumableItem>();
  const add = (name: string, unit: string, qty: number) => { const k = `${name}|${unit}`; const b = items.get(k); if (b) b.qty += qty; else items.set(k, { name, qty, unit }); };
  const notes: string[] = [];

  const groups = new Map<string, GivenMark[]>();
  for (const g of p.marks) { const k = `${g.rx.drug}|${g.rx.route}|${doseText(g.rx)}|${g.rx.concentration}|${g.rx.concUnit}`; const l = groups.get(k) ?? []; l.push(g); groups.set(k, l); }
  for (const list of groups.values()) {
    const rx = list[0].rx;
    const m = enoteDrugOf(rx.drug, rx);
    let total = 0, known = !!m;
    for (const g of list) {
      const q = m ? givenAmount(g, dayWeightKg(p.events, g.rx.patientDayId), drugs, m.qty) : null;
      if (q == null) { known = false; break; }
      total += q;
    }
    if (m && known && total > 0) add(m.name, m.unit, total);
    else notes.push(noteOf(rx, list.length));
  }

  const fromMs = p.from.getTime(), toMs = p.to.getTime(), nowMs = Math.min(p.now.getTime(), toMs);
  const views = buildInfusions(p.infEvents);
  const bySolution = new Map<string, { ml: number; ok: boolean }>();
  for (const s of p.infusions) { const b = bySolution.get(s) ?? { ml: 0, ok: true }; bySolution.set(s, b); }
  for (const v of views) {
    if (!(v.firstMs < toMs && (v.stoppedMs == null || v.stoppedMs > fromMs))) continue;
    const start = p.infEvents.find(e => e.infusionId === v.infusionId && e.kind === 'start' && !e.voidedAt);
    const solutions = new Set(v.segments.map(s => s.solution));
    const name = start?.solution || v.segments[0].solution;
    const b = bySolution.get(name) ?? { ml: 0, ok: true };
    bySolution.set(name, b);
    const weight = start ? dayWeightKg(p.events, start.patientDayId) : null;
    const t = infusionTotal(v, fromMs, toMs, nowMs, weight);
    const mixed = solutions.size > 1 || v.segments.some(s => s.additives.trim());
    if (t.ml == null || t.needsWeight || t.notVolume || mixed) b.ok = false; else b.ml += t.ml;
  }
  for (const [solution, b] of bySolution) {
    const m = enoteDrugOf(solution, { concentration: '', concUnit: '' });
    if (m && m.qty === 'ml' && b.ok && b.ml > 0) add(m.name, m.unit, b.ml);
    else notes.push(`Инфузия: ${solution}`);
  }
  return { items: [...items.values()].map(i => ({ ...i, qty: roundQty(i.qty, i.unit) })), notes };
}

