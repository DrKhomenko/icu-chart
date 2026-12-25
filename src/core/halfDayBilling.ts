// Черновик списания за смену врачей для ручного копирования в E-note. Ничего не пишет в E-note и в карту.
// Препараты — по отметкам «выполнено» в смене, включая назначения, отменённые позже при выписке; «Свой» не списывается.
import type { InfEvent, MarkEvent, Prescription } from '../db/db';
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

/** Выполненные введения препаратов клиники за полусутки. Последняя отметка клетки решает: void снимает выполнение. */
export function givenDrugs(rxs: readonly Prescription[], events: readonly MarkEvent[], from: Date, to: Date): GivenDrug[] {
  const byId = new Map(rxs.map(r => [r.id, r]));
  const latest = new Map<string, MarkEvent>();
  for (const e of events) if (e.kind === 'rx') {
    const k = `${e.patientDayId}|${e.rowId}|${e.slot}`; const b = latest.get(k);
    if (!b || e.createdAt > b.createdAt) latest.set(k, e);
  }
  const out = new Map<string, GivenDrug>();
  for (const e of [...latest.values()].sort((a, b) => a.time.localeCompare(b.time))) {
    if (e.status !== 'done' || !inRange(e.time, from, to)) continue;
    const rx = byId.get(e.rowId);
    if (!rx || rx.ownerSupply) continue;
    // Курс на следующих сутках — копия с новым id. Одна строка, только если совпали препарат, путь, доза и концентрация.
    const dose = doseText(rx);
    const k = `${rx.drug}|${rx.route}|${dose}`;
    const g = out.get(k) ?? { drug: rx.drug, route: rx.route, dose, times: [] };
    g.times.push(hhmm(e.time));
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
export function halfDayConsumables(p: { drugs: GivenDrug[]; infusions: string[]; draft: HalfDraft }): { items: ConsumableItem[]; notes: string[] } {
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
  const notes = [
    ...p.drugs.map(g => `${g.drug}${g.dose ? ' ' + g.dose : ''}${g.route ? ' (' + g.route + ')' : ''} — введений: ${g.times.length}`),
    ...p.infusions.map(s => `Инфузия: ${s}`),
  ];
  return { items, notes };
}
