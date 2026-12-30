import { blockedForBilling, futureTimeText, TIME_ACK } from './futureTime';
// Печатный лист суток ОРИТ: модель, клетки сетки и разбивка на страницы A4 альбом.
// Номер «стр. N из M» ставится своей вёрсткой: в Safari / Chrome @page { @bottom-* } не даёт «из M».
import { statusNotes } from './statusNotes';
import { lateEntryText } from '../db/db';
import type { EditLog, InfEvent, MarkEvent, Outcome, Patient, PatientDay, Prescription } from '../db/db';
import { ageText } from './age';
import { dayTime, overdueCount, monSlots, rowFreqLabel, rxSlots, stateOf, inactiveDose, stoppedNote } from './compute';
import { urineCellDisplay } from './urine';
import { courseCounterText, isLastCourseDay, isMultiDayCourse, startDateOf, weightChanged } from './course';
import { clinicTime, clinicClock, clinicLocale, catheterPlaceLabel, hhmm, hourLabel, HOURS, isNightSlot, isThirdHour, nextDayKey, ruDateShort, SLOTS } from './day';
import { buildInfusions, fmtMl, infusionTotal, rateText, sumTotals } from './infusion';
import { rxLine, showPm } from './lists';
import { outcomeLabel } from './outcome';
import { MON_ROWS, MON_ROW_BY_ID } from './rows';
import { resultDetails, scaleById } from './scales';
import { severityLabel, severityOf } from './severity';
import { labeledDrugName } from './formulary';
import { formatProcMl, isProcedure, procTotalMl } from './procedures';
import { feedBanInSlot, FEED_MON_ROW, legacyFeedingOther, withLegacyFeeding } from './feeding';
import { rxVolume } from './volume';
import { anesForDay, anesSpanText } from './anesthesia';
import { buildFluidPlans, fluidStepLines } from './fluids';
import { infRateMarkerText, isInfRateOrder, liveOrders, orderCellText, orderState, orderTypeOf, ORDER_TYPES, type OrderView } from './orders';
import type { CellState } from './state';
import { wardMoves, wardMoveText } from './ward';
import { painBySlot } from './pain';
import { painShort } from './pain';
import { buildCatheters, catheterCells, catheterFull, cathetersInRange } from './catheter';
import { dayStart } from './day';
import { buildLabBlank, labBlankHeightMm, type LabBlankModel } from './labBlank';

export const MODULE_VERSION = '0.1.0';
export const CLINIC_NAME = 'Крымский ветеринарный госпиталь';
export const PRINT_MARK = 'стр.';

/** Высоты в мм для разбивки на A4 альбом (297×210), поля 8 мм. */
export const PAGE_H_MM = 210;
export const PAGE_W_MM = 297;
/** Поля .print-page: 8mm сверху, 16mm снизу (там колонтитул). Не вычитать их повторно. */
const PAD_TOP = 8;
const PAD_BOTTOM = 16;
const SAFETY = 6;
const STRIP_H = 11;
const PASSPORT_H = 15;
const THEAD_H = 7;
const SECTION_H = 5.2;
const MON_ROW_H = 6.6;
const RX_ROW_H = 9.8;
const BLOCK_TITLE_H = 5;
const BLOCK_LINE_H = 5;
const NOTE_LINE_H = 4.5;

export function dayRangeText(date: string): string {
  return `${ruDateShort(date)} 12:00 – ${ruDateShort(nextDayKey(date))} 11:00`;
}

export function formatGeneratedAt(d: Date): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${p(clinicClock(d).getDate())}.${p(clinicClock(d).getMonth() + 1)}.${clinicClock(d).getFullYear()} ${p(clinicClock(d).getHours())}:${p(clinicClock(d).getMinutes())}`;
}

export function footerLine(generatedAt: string, version: string, page: number, total: number): string {
  return `Сформировано ${generatedAt} · версия модуля ${version} · стр. ${page} из ${total}`;
}

/** ord-*: разовые назначения. Всё ещё не выполненное (ord-open, в т.ч. «пора» и «просрочено») печатается пунктиром; просроченное — пунктир с «!». */
export type PrintCellKind = 'discontinued' | 'empty' | 'value' | 'done' | 'skipped' | 'planned' | 'overdue' | 'ord-open' | 'ord-overdue' | 'ord-done' | 'ord-skipped' | 'anes';

export interface PrintCell {
  text: string;
  sub?: string;
  kind: PrintCellKind;
  bang: boolean;
  night: boolean;
  third: boolean;
  oor: boolean;
  carried: boolean;
  /** «внесено позже · ЧЧ:ММ · инициалы», если сохранено больше чем через 1 ч после измерения. */
  late?: string;
  /** Время введения позже текущего момента. */
  future?: string;
  futureUnconfirmed?: boolean;
  /** Мелкая строка курсивом (разовые: «назначено 14:00»). */
  note?: string;
  /** Разовое «не выполнено»: значок заметки ✎. */
  pencil?: boolean;
}

export interface PrintGridRow {
  id: string;
  kind: 'section' | 'mon' | 'lab' | 'rx' | 'proc' | 'order' | 'anes';
  label: string;
  sub?: string;
  cells: PrintCell[];
  cancelled?: boolean;
  lastCourseDay?: boolean;
}

export interface PrintScaleRow {
  time: string;
  author: string;
  name: string;
  total: string;
  meaning: string;
  footnotes: string[];
}

export interface PrintInfusionRow {
  solution: string;
  detail: string;
  mlText: string;
}

export interface PrintNoteRow {
  time?: string;
  author?: string;
  text: string;
}

export interface PrintSheetModel {
  clinic: string;
  patientName: string;
  species: string;
  weightText: string;
  dayRange: string;
  severity: string;
  problems: string;
  hospitalDay: string;
  doctor: string;
  code: string;
  status: string;
  age: string;
  /** Владелец пациента (необязательно). Пусто — в PDF не печатается. */
  ownerName: string;
  catheter: string;
  chronic: string;
  allergies: string;
  attention: string;
  dietLines: string[];
  gridRows: PrintGridRow[];
  infusions: PrintInfusionRow[];
  infusionSum: string;
  infusionNote: string;
  scales: PrintScaleRow[];
  /** Бланки анализов (стиль IDEXX), по одному на панель анализатора. */
  labs?: LabBlankModel[];
  /** Переводы между стационарами за эти сутки (из журнала правок). */
  wardMoves?: string[];
  /** Катетеры, стоявшие в эти сутки: полные строки. */
  catheters?: string[];
  /** Жидкостная терапия: записи мастера за эти сутки. */
  fluids?: string[];
  notes: PrintNoteRow[];
  outcome: string;
  generatedAt: string;
  moduleVersion: string;
}

export type PrintBlock =
  | { t: 'diet'; lines: string[] }
  | { t: 'infusions'; rows: PrintInfusionRow[]; sum: string; note: string }
  | { t: 'scales'; rows: PrintScaleRow[] }
  | { t: 'labs'; blank: LabBlankModel }
  | { t: 'wards'; lines: string[] }
  | { t: 'cath'; lines: string[] }
  | { t: 'fluids'; lines: string[] }
  | { t: 'notes'; rows: PrintNoteRow[] }
  | { t: 'outcome'; text: string };

export interface PrintPage {
  page: number;
  total: number;
  showPassport: boolean;
  showHourHead: boolean;
  rows: PrintGridRow[];
  blocks: PrintBlock[];
  footer: string;
  model: PrintSheetModel;
}

function emptyCells(): PrintCell[] {
  return Array.from({ length: SLOTS }, (_, i) => ({
    text: '', kind: 'empty' as const, bang: false, night: isNightSlot(i), third: isThirdHour(i), oor: false, carried: false,
  }));
}

export function formatMonPrint(
  value: MarkEvent['value'],
  rowId: string,
  flags?: MarkEvent['flags'],
  urineCtx?: { slot?: number; weightKg?: number | null; events?: readonly MarkEvent[] },
): { text: string; sub?: string; oor: boolean } {
  const ar = (k: string) => (flags?.[k] === 'up' ? '↑' : flags?.[k] === 'down' ? '↓' : '');
  const oor = !!flags && Object.keys(flags).length > 0;
  const row = MON_ROW_BY_ID[rowId];
  if (value == null) return { text: '', oor: false };
  if (typeof value === 'string') {
    if (rowId === 'urine') {
      const u = urineCellDisplay(value, urineCtx);
      return { text: u.main + ar(rowId), sub: u.sub, oor };
    }
    const main = (row?.kind === 'pm' ? showPm(value) : value) + ar(rowId);
    return { text: main, oor };
  }
  return { text: `${value.sys}/${value.dia}${ar('sys') || ar('dia')}`, sub: value.map ? `(${value.map})${value.mapManual ? '*' : ''}${ar('map')}` : undefined, oor };
}

/** Доля латинских букв среди букв; > 0,5 считаем английской вставкой. */
function mostlyLatin(s: string): boolean {
  const letters = [...s].filter(c => /[A-Za-zА-Яа-яЁё]/.test(c));
  if (!letters.length) return false;
  const latin = letters.filter(c => /[A-Za-z]/.test(c)).length;
  return latin / letters.length > 0.5;
}

/** Короткая русская часть meaning_ru для печати: без «Бланк:…», FAQ и английских цитат. Новых формулировок не вводит. */
export function shortMeaningRu(text: string): string {
  let s = (text ?? '').trim();
  s = s.replace(/\s*Бланк:[^.]*\.?/gi, '');
  s = s.replace(/\s*;?\s*WSAVA FAQ:\s*«[^»]*»\.?/gi, '');
  s = s.replace(/«([^»]*)»/g, (all, inner) => mostlyLatin(inner) ? '' : all);
  s = s.replace(/\(([^)]*)\)/g, (all, inner) => mostlyLatin(inner) ? '' : all);
  s = s.replace(/\(\s*([^);]*?)\s*;\s*\)/g, '($1)');
  s = s.replace(/\(\s*([^)]*?)\s*[:;]\s*\)/g, '($1)');
  s = s.replace(/:\s*—/g, ' —');
  s = s.replace(/\s{2,}/g, ' ').replace(/\s+([.,;:])/g, '$1');
  s = s.replace(/\(\s+/g, '(').replace(/\s+\)/g, ')');
  s = s.replace(/[.;]\s*$/g, '').replace(/^[,;.\s]+|[,;\s]+$/g, '').trim();
  return s;
}

/** Печатная подпись шкалы: короткий meaning_ru + сноски, без дубля. Полный текст остаётся в окне оценки. */
export function printScaleDetails(scale: Parameters<typeof resultDetails>[0], a: Parameters<typeof resultDetails>[1], species?: string): { meaning: string; footnotes: string[] } {
  const det = resultDetails(scale, a, species);
  const meaning = shortMeaningRu(det.meaning);
  const footnotes = det.footnotes.filter(f => f && !meaning.includes(f));
  return { meaning, footnotes };
}

/** Короткий текст клетки без разрыва слов. Полное значение — в заметках, если сократили. */
export function compactCellText(full: string, rowId = ''): string {
  const t = (full ?? '').trim();
  if (!t) return '';
  if (rowId === 'mucosa') {
    const crt = t.match(/(\d+([.,]\d+)?)\s*с/);
    const word = t.match(/^[А-Яа-яЁёA-Za-z]+/);
    if (word && crt) {
      const stem = word[0].length > 3 ? word[0].slice(0, 3).toLowerCase() : word[0].toLowerCase();
      return `${stem} · ${crt[1].replace('.', ',')} с`;
    }
  }
  if (t.length <= 10) return t;
  const cut = t.slice(0, 10);
  const i = Math.max(cut.lastIndexOf(' '), cut.lastIndexOf('·'), cut.lastIndexOf(','));
  const base = (i >= 3 ? cut.slice(0, i) : cut).trim();
  return `${base}…`;
}

export function rowHasEntry(row: PrintGridRow): boolean {
  if (row.kind === 'section' || row.kind === 'rx' || row.kind === 'proc') return true;
  if (row.kind === 'order') return row.cells.some(c => c.kind !== 'empty');
  if (row.kind === 'anes') return row.cells.some(c => c.kind === 'anes');
  return row.cells.some(c => c.kind === 'value' || c.kind === 'done' || c.kind === 'skipped' || c.kind === 'overdue' || !!c.text);
}

/** Скрыть в печати строки без единой записи за сутки; пустые заголовки секций тоже. */
export function filterEmptyPrintRows(rows: PrintGridRow[]): PrintGridRow[] {
  const kept = rows.filter(r => r.kind === 'section' || rowHasEntry(r));
  return kept.filter((r, i) => {
    if (r.kind !== 'section') return true;
    for (const x of kept.slice(i + 1)) {
      if (x.kind === 'section') break;
      return true;
    }
    return false;
  });
}

function latestByKey(events: readonly MarkEvent[]): Map<string, MarkEvent> {
  const m = new Map<string, MarkEvent>();
  const list = events.slice().sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  for (const e of list) m.set(`${e.kind}|${e.rowId}|${e.slot}`, e);
  return m;
}

function monCell(
  e: MarkEvent | undefined,
  rowId: string,
  slot: number,
  planned: boolean,
  st: string,
  urineCtx?: { weightKg?: number | null; events?: readonly MarkEvent[] },
): PrintCell {
  const night = isNightSlot(slot), third = isThirdHour(slot);
  if (e && e.status !== 'void') {
    const v = formatMonPrint(e.value, rowId, e.flags, rowId === 'urine' ? { slot, weightKg: urineCtx?.weightKg, events: urineCtx?.events } : undefined);
    const skipped = e.status === 'skipped';
    return {
      text: v.text, sub: v.sub, kind: skipped ? 'skipped' : 'value', bang: skipped,
      night, third, oor: v.oor, carried: !!e.carried, late: lateEntryText(e) || undefined,
    };
  }
  if (st === 'overdue') return { text: '', kind: 'overdue', bang: true, night, third, oor: false, carried: false };
  if (planned) return { text: '', kind: 'planned', bang: false, night, third, oor: false, carried: false };
  return { text: '', kind: 'empty', bang: false, night, third, oor: false, carried: false };
}

function rxCell(e: MarkEvent | undefined, planned: boolean, st: string, slot: number): PrintCell {
  const night = isNightSlot(slot), third = isThirdHour(slot);
  if (e && e.status !== 'void') {
    if (e.status === 'skipped') {
      return { text: e.authorInitials || 'проп.', sub: 'проп.', kind: 'skipped', bang: true, night, third, oor: false, carried: false };
    }
    return { text: e.authorInitials || '✓', sub: hhmm(e.time), kind: 'done', bang: false, night, third, oor: false, carried: false, late: lateEntryText(e) || undefined };
  }
  if (st === 'overdue') return { text: '', kind: 'overdue', bang: true, night, third, oor: false, carried: false };
  if (planned) return { text: '', kind: 'planned', bang: false, night, third, oor: false, carried: false };
  return { text: '', kind: 'empty', bang: false, night, third, oor: false, carried: false };
}

function futureCell(c: PrintCell, e: MarkEvent | undefined, events: readonly MarkEvent[], now: Date): PrintCell {
  const warning = futureTimeText(e, now.getTime());
  if (!warning || !e) return c;
  const unconfirmed = blockedForBilling(e, events, now.getTime());
  return { ...c, sub: warning.split(' · ')[1], future: unconfirmed ? 'время в будущем, не подтверждено' : 'время в будущем', ...(unconfirmed ? { futureUnconfirmed: true } : {}) };
}

function discontinuedCell(c: PrintCell, discontinued: boolean): PrintCell {
  return discontinued ? { ...c, text: 'отм.', kind: 'discontinued', bang: false } : c;
}

const URG: Record<CellState, number> = { overdue: 0, due: 1, planned: 2, skipped: 3, done: 4, none: 5 };
/** Клетка печати для разовых назначений: ещё не выполненное — пунктиром (ord-open; просрочено — ещё и «!»). */
export function orderPrintCell(os: OrderView[], slot: number, now: Date, win: number | null): PrintCell {
  const night = isNightSlot(slot), third = isThirdHour(slot);
  const base = { bang: false, night, third, oor: false, carried: false };
  if (!os.length) return { ...base, text: '', kind: 'empty' };
  const rated = os.map(o => ({ o, st: orderState(o, now, win) })).sort((a, b) => URG[a.st] - URG[b.st] || a.o.plannedAt.getTime() - b.o.plannedAt.getTime());
  const { o, st } = rated[0];
  const t = orderCellText(o, st);
  const more = rated.length > 1 ? ` +${rated.length - 1}` : '';
  if (st === 'done') return { ...base, text: t.main + more, note: t.note, kind: 'ord-done' };
  if (st === 'skipped') return { ...base, text: t.main, sub: (t.sub ?? '') + more, pencil: t.pencil, kind: 'ord-skipped' };
  if (st === 'overdue') return { ...base, bang: true, text: t.main, sub: (t.sub ?? '') + more, kind: 'ord-overdue' };
  return { ...base, text: t.main, sub: (t.sub ?? '') + more, kind: 'ord-open' };
}

/** Анестезия в печати: строка с заливкой по часам от начала до конца; в крайних клетках — время начала и конца («идёт» — не закончена на момент печати). Метка «карта открыта» без начала не печатается. */
export function anesPrintRows(dayKey: string, anesEvents: MarkEvent[], now: Date): PrintGridRow[] {
  const ids = new Set(anesEvents.map(e => e.patientDayId));
  const segs = anesForDay(anesEvents, ids, dayKey, now).filter(s => !s.planned && !s.invalid);
  return segs.map(sg => {
    const from = ((): number => { const [y, m, d] = dayKey.split('-').map(Number); return clinicTime(y, m - 1, d, 12).getTime(); })();
    const first = Math.min(SLOTS - 1, Math.floor((sg.fromMs - from) / 3600000));
    const last = Math.min(SLOTS - 1, Math.max(first, Math.ceil((sg.toMs - from) / 3600000) - 1));
    const hm = (ms: number) => { const d = new Date(ms); return `${String(clinicClock(d).getHours()).padStart(2, '0')}:${String(clinicClock(d).getMinutes()).padStart(2, '0')}`; };
    const startText = sg.cutL ? '◂' : hm(sg.fromMs);
    const endText = sg.cutR ? '▸' : sg.open ? 'идёт' : hm(sg.toMs);
    const cells = emptyCells().map((c, i) => {
      if (i < first || i > last) return c;
      if (first === last) return { ...c, kind: 'anes' as const, text: startText, sub: endText };
      if (i === first) return { ...c, kind: 'anes' as const, text: startText };
      if (i === last) return { ...c, kind: 'anes' as const, text: endText };
      return { ...c, kind: 'anes' as const, text: '' };
    });
    return { id: `anes-${sg.view.id}`, kind: 'anes' as const, label: 'Анестезия', sub: sg.view.procedure || anesSpanText(sg.view), cells };
  });
}

export function buildPrintSheet(input: {
  day: PatientDay;
  patient: Patient | undefined;
  rxs: Prescription[];
  events: MarkEvent[];
  infEvents: InfEvent[];
  outcome: Outcome | null | undefined;
  now: Date;
  generatedAt: Date;
  defaultWindow: number | null;
  moduleVersion?: string;
  drugs?: { name: string; bolusUnit?: string; criUnit?: string; concentration?: string; concUnit?: string }[];
  /** События анестезии всех суток этого пациента (анестезия через 12:00 видна на обоих листах). Без них — как раньше, только события этих суток. */
  anesEvents?: MarkEvent[];
  /** Журнал правок этих суток: из него берутся переводы между стационарами. */
  edits?: EditLog[];
  /** События катетеров всех суток пациента. Без них — только события этих суток. */
  catheterEvents?: MarkEvent[];
  /** События запрета на кормление всех суток пациента. */
  feedEvents?: MarkEvent[];
}): PrintSheetModel {
  const { day, patient, infEvents, outcome, now, generatedAt, defaultWindow } = input;
  const events = withLegacyFeeding(input.events), rxs = input.rxs;
  const drugs = input.drugs ?? [];
  const version = input.moduleVersion ?? MODULE_VERSION;
  const latest = latestByKey(events);
  const printCaths = buildCatheters((input.catheterEvents ?? events).filter(e => e.kind === 'catheter'));
  const weights = events.filter(e => e.kind === 'weight' && e.status !== 'void').sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const w = weights[0];
  const weightKg = w && w.value != null && String(w.value).trim() !== '' ? Number(String(w.value).replace(',', '.')) : null;
  const weightText = w && w.value != null && String(w.value).trim() !== ''
    ? `${String(w.value).replace('.', ',')} кг`
    : 'вес не указан';

  const gridRows: PrintGridRow[] = [];
  gridRows.push(...anesPrintRows(day.date, input.anesEvents ?? events, now));
  gridRows.push({ id: 'sec-mon', kind: 'section', label: 'Мониторинг', cells: emptyCells() });
  for (const r of MON_ROWS) {
    const planned = monSlots(day, r.id);
    const cells = Array.from({ length: SLOTS }, (_, i) => {
      const e = latest.get(`mon|${r.id}|${i}`);
      const st = planned.includes(i) && !(e && e.status !== 'void')
        ? stateOf({ kind: 'mon', rowId: r.id, slot: i }, day, rxs, events, now, defaultWindow)
        : 'none';
      let c = monCell(e, r.id, i, planned.includes(i), st, { weightKg, events });
      if (r.id !== FEED_MON_ROW) return c;
      const other = legacyFeedingOther(events, day.id, i);
      const c0 = other == null ? c : { ...c, sub: [c.sub, `кормл.: ${other}`].filter(Boolean).join(' ') };
      c = c0;
      const ban = feedBanInSlot(input.feedEvents ?? events, day.date, i);
      if (!ban) return c;
      const first = i === 0 || feedBanInSlot(input.feedEvents ?? events, day.date, i - 1) !== ban;
      return { ...c, sub: [c.sub, first ? 'Не кормить' : '▨'].filter(Boolean).join(' ') };
    });
    const f = day.rowFreq[r.id];
    const freq = f ? (rowFreqLabel(f).full === 'кратность не задана' ? '' : rowFreqLabel(f).full) : '';
    gridRows.push({ id: `mon-${r.id}`, kind: 'mon', label: r.label, sub: freq || undefined, cells });
  }
  {
    const cells = Array.from({ length: SLOTS }, (_, i) => {
      const e = latest.get(`lab|labs|${i}`);
      const night = isNightSlot(i), third = isThirdHour(i);
      if (e && e.status !== 'void' && e.value != null && String(e.value).trim()) {
        return { text: labCellText(e), kind: 'value' as const, bang: false, night, third, oor: false, carried: false };
      }
      return { text: '', kind: 'empty' as const, bang: false, night, third, oor: false, carried: false };
    });
    gridRows.push({ id: 'lab-labs', kind: 'lab', label: 'Анализы', cells });
  }
  {
    const pains = painBySlot(events);
    const cells = emptyCells().map((c, i) => { const e = pains.get(i); return e?.scale ? { ...c, text: (e.scale.total ?? '—') + '/' + e.scale.totalMax, sub: painShort(e.scale.scaleId), kind: 'value' as const } : c; });
    gridRows.push({ id: 'pain-row', kind: 'lab', label: 'Боль', cells });
    const cc = catheterCells(printCaths, day.date);
    gridRows.push({ id: 'cath-row', kind: 'lab', label: 'Катетер', cells: emptyCells().map((c, i) => { const v = cc.get(i); if (!v) return c; const [a, ...b] = v.split(' '); return { ...c, text: a, sub: b.join(' ') || undefined, kind: 'value' as const }; }) });
  }
  {
    const ords = liveOrders(events).filter(o => !isInfRateOrder(o));
    const types = [...ORDER_TYPES.filter(t => ords.some(o => o.type === t.id)), ...[...new Set(ords.map(o => o.type))].filter(id => !ORDER_TYPES.some(t => t.id === id)).map(orderTypeOf)];
    if (types.length) gridRows.push({ id: 'sec-ord', kind: 'section', label: 'Разовые назначения', cells: emptyCells() });
    for (const t of types) {
      const cells = Array.from({ length: SLOTS }, (_, i) => orderPrintCell(ords.filter(o => o.type === t.id && o.slot === i), i, dayTime(day, now), defaultWindow));
      gridRows.push({ id: `ord-${t.id}`, kind: 'order', label: t.rowLabel, cells });
    }
  }
  const drugRxs = rxs.filter(r => !isProcedure(r));
  const procRxs = rxs.filter(isProcedure);
  gridRows.push({ id: 'sec-rx', kind: 'section', label: 'Назначения', cells: emptyCells() });
  for (const rx of drugRxs) {
    const planned = rxSlots(rx, day.date, day.closedAt);
    const cells = Array.from({ length: SLOTS }, (_, i) => {
      const e = latest.get(`rx|${rx.id}|${i}`);
      const st = planned.includes(i) && !(e && e.status !== 'void')
        ? stateOf({ kind: 'rx', rowId: rx.id, slot: i }, day, rxs, events, now, defaultWindow)
        : 'none';
      return futureCell(discontinuedCell(rxCell(e, planned.includes(i), st, i), inactiveDose(rx, day.closedAt, st)), e, events, now);
    });
    const cnt = courseCounterText(rx, day.date, startDateOf(rx, day.date));
    const last = isMultiDayCourse(rx) && isLastCourseDay(rx, day.date, startDateOf(rx, day.date));
    const drug = drugs.find(d => d.name.toLowerCase() === rx.drug.trim().toLowerCase());
    const vol = rxVolume(rx, weightKg, drug);
    const parts = [rxLine(rx), vol?.ok ? vol.text : '', rx.ownerSupply ? 'Свой' : '', !rx.ownerSupply && rx.billed ? 'Списан' : '', rx.awaitingDoctorConfirm && !rx.cancelledAt ? 'Ждёт врача' : '', cnt ? (last ? `${cnt} · последние сутки` : cnt) : '', rx.cancelledAt ? (stoppedNote(rx, day.closedAt) || 'отменено') : '', weightChanged(rx, weightKg) ? 'вес изменился — проверьте дозу' : ''].filter(Boolean);
    gridRows.push({
      id: `rx-${rx.id}`,
      kind: 'rx',
      label: labeledDrugName(rx.drug, drugs, rx),
      sub: parts.join(' · ') || undefined,
      cells,
      cancelled: !!rx.cancelledAt,
      lastCourseDay: last,
    });
  }

  if (procRxs.length > 0) {
    gridRows.push({ id: 'sec-proc', kind: 'section', label: 'Манипуляции', cells: emptyCells() });
    for (const rx of procRxs) {
      const planned = rxSlots(rx, day.date, day.closedAt);
      const cells = Array.from({ length: SLOTS }, (_, i) => {
        const e = latest.get(`rx|${rx.id}|${i}`);
        const st = planned.includes(i) && !(e && e.status !== 'void')
          ? stateOf({ kind: 'rx', rowId: rx.id, slot: i }, day, rxs, events, now, defaultWindow)
          : 'none';
        const c = futureCell(discontinuedCell(rxCell(e, planned.includes(i), st, i), inactiveDose(rx, day.closedAt, st)), e, events, now);
        if (e && e.status === 'done' && e.value && String(e.value).trim() && String(e.value).trim() !== '✓') {
          return { ...c, text: String(e.value).trim() };
        }
        return c;
      });
      const cnt = courseCounterText(rx, day.date, startDateOf(rx, day.date));
      const last = isMultiDayCourse(rx) && isLastCourseDay(rx, day.date, startDateOf(rx, day.date));
      const tot = rx.trackVolume ? procTotalMl(rx.id, events) : 0;
      const parts = [rx.route, rx.frequency, tot > 0 ? `всего ${formatProcMl(tot)}` : '', cnt ? (last ? `${cnt} · последние сутки` : cnt) : '', rx.cancelledAt ? (stoppedNote(rx, day.closedAt) || 'отменено') : ''].filter(Boolean);
      gridRows.push({
        id: `proc-${rx.id}`,
        kind: 'proc',
        label: rx.drug,
        sub: parts.join(' · ') || undefined,
        cells,
        cancelled: !!rx.cancelledAt,
        lastCourseDay: last,
      });
    }
  }

  const dayFrom = /* 12:00 */ ((): number => {
    const [y, m, d] = day.date.split('-').map(Number);
    return clinicTime(y, m - 1, d, 12).getTime();
  })();
  const dayTo = dayFrom + 24 * 3600000;
  const views = buildInfusions(infEvents).filter(v => {
    const a = v.firstMs, b = v.stoppedMs ?? now.getTime();
    return a < dayTo && b > dayFrom;
  });
  const totals = views.map(v => infusionTotal(v, dayFrom, dayTo, now.getTime(), Number.isFinite(weightKg as number) ? weightKg : null));
  const sum = sumTotals(totals);
  const openRatePlans = liveOrders(events).filter(o => isInfRateOrder(o) && o.status === 'open');
  const infusions: PrintInfusionRow[] = views.map((v, i) => {
    const cur = v.current ?? v.lastRunning ?? v.segments[v.segments.length - 1];
    const t = totals[i];
    const status = v.stoppedMs
      ? `остановлена ${hhmm(new Date(v.stoppedMs))}`
      : v.pausedMs != null
        ? `на паузе с ${hhmm(new Date(v.pausedMs))} (было ${rateText(cur)})`
        : `${rateText(cur)}${cur.additives ? ' · ' + cur.additives : ''}`;
    const segs = v.segments.length > 1 ? ` · отрезков: ${v.segments.length}` : '';
    const pauseNote = v.pauses.length > 0 && v.pausedMs == null ? ` · пауз: ${v.pauses.length}` : '';
    const plans = openRatePlans
      .filter(o => o.infusionId === v.infusionId)
      .map(o => `план ${hhmm(o.plannedAt)} ${infRateMarkerText(o)}`)
      .join(', ');
    const planNote = plans ? ` · ${plans}` : '';
    const ml = t.ml != null ? `${fmtMl(t.ml)} мл` : '—';
    const extra = t.needsWeight ? ' (нужен вес)' : t.notVolume && t.ml == null ? ` (${cur.rateUnit})` : '';
    return { solution: v.segments[0].solution, detail: status + segs + pauseNote + planNote, mlText: ml + extra };
  });
  const legacy = day.infusion;
  const hasLegacy = !!(legacy.solution || legacy.rate || legacy.additives);
  let infusionNote = '';
  if (views.length > 0 && sum.partial) infusionNote = 'В сумму не входят инфузии в единицах без объёма (например, мкг/кг/мин) и мл/кг/ч без веса дня.';
  if (hasLegacy) infusionNote = [infusionNote, `Прежняя запись (до обновления): ${legacy.solution || '—'}, ${legacy.rate ? `${legacy.rate} ${legacy.rateUnit ?? ''}`.trim() : 'скорость не указана'}${legacy.additives ? `, ${legacy.additives}` : ''}`].filter(Boolean).join(' ');

  const scales: PrintScaleRow[] = events
    .filter(e => e.kind === 'scale' && e.status !== 'void' && e.scale)
    .slice()
    .sort((a, b) => a.time.localeCompare(b.time) || a.createdAt.localeCompare(b.createdAt))
    .map(e => {
      const def = scaleById(e.scale!.scaleId);
      const det = def ? printScaleDetails(def, e.scale!, patient?.species) : { meaning: '', footnotes: [] as string[] };
      const total = e.scale!.total != null ? `${e.scale!.total}${e.scale!.totalMax != null ? '/' + e.scale!.totalMax : ''}` : '';
      return {
        time: hhmm(e.time),
        author: e.authorInitials,
        name: def?.name_ru || def?.name || e.scale!.scaleId,
        total,
        meaning: det.meaning,
        footnotes: det.footnotes,
      };
    });

  const overflowNotes: PrintNoteRow[] = [];
  for (const row of gridRows) {
    if (row.kind !== 'mon' && row.kind !== 'lab') continue;
    const rowId = row.id.startsWith('mon-') ? row.id.slice(4) : row.id === 'lab-labs' ? 'labs' : '';
    for (let i = 0; i < row.cells.length; i++) {
      const c = row.cells[i];
      const full = [c.text, c.sub].filter(Boolean).join(' ');
      if (!full) continue;
      const short = compactCellText(c.text, rowId);
      if (short !== c.text) {
        overflowNotes.push({ time: `${hourLabel(i)}:00`, text: `${row.label}: ${full}` });
        c.text = short;
      }
    }
  }
  for (const row of gridRows) {
    if (row.kind !== 'order') continue;
    const type = row.id.slice(4);
    row.cells.forEach((c, i) => {
      if (c.kind !== 'ord-skipped') return;
      const full = liveOrders(events).filter(o => o.type === type && o.slot === i && o.status === 'skipped').map(o => (o.reason ?? '').trim()).filter(Boolean);
      for (const r of full) overflowNotes.push({ time: `${hourLabel(i)}:00`, text: `${row.label}, не выполнено, заметка: ${r}` });
    });
  }
  gridRows.splice(0, gridRows.length, ...filterEmptyPrintRows(gridRows));

  const notes: PrintNoteRow[] = [];
  if (day.attention.trim()) notes.push({ text: `Внимание: ${day.attention.trim()}` });
  if ((day.handoverNote ?? '').trim()) notes.push({ text: `Комментарий смены: ${day.handoverNote!.trim()}` });
  for (const n of statusNotes(events)) notes.push({ time: n.time, author: n.author, text: `Заметка (${n.shift}): ${n.text}` });
  const slotNotes = events
    .filter(e => e.kind !== 'note' && e.kind !== TIME_ACK && e.note && e.note.trim() && e.status !== 'void' && (e.kind !== 'mon' || latest.get(`mon|${e.rowId}|${e.slot}`)?.id === e.id))
    .sort((a, b) => a.time.localeCompare(b.time) || a.createdAt.localeCompare(b.createdAt));
  const seen = new Set<string>();
  for (const e of slotNotes) {
    const key = `${e.slot}|${e.note!.trim()}|${e.authorInitials}`;
    if (seen.has(key)) continue;
    seen.add(key);
    notes.push({ time: hhmm(e.time), author: e.authorInitials, text: e.note!.trim() });
  }
  notes.push(...overflowNotes);

  const diet = day.diet;
  const dietLines: string[] = [];
  if (diet.diet || diet.dailyVolume || diet.feedings || diet.portion || diet.percentRer || diet.water) {
    const bits = [
      diet.diet && `диета: ${diet.diet}`,
      diet.dailyVolume && `сут. объём: ${diet.dailyVolume}`,
      diet.feedings && `кормлений: ${diet.feedings}`,
      diet.portion && `порция: ${diet.portion}`,
      diet.percentRer && `% от сут. N: ${diet.percentRer}`,
      diet.water && `вода: ${diet.water}`,
    ].filter(Boolean) as string[];
    if (bits.length) dietLines.push(bits.join(' · '));
  }

  const cath = [
    day.catheter.type,
    day.catheter.size,
    catheterPlaceLabel(day.catheter.placement),
    day.catheter.placedOn ? `с ${ruDateShort(day.catheter.placedOn)}` : '',
    day.catheter.placedBy ? `поставил ${day.catheter.placedBy}` : '',
  ].filter(Boolean).join(' ');
  const outcomeText = outcome
    ? [outcomeLabel(outcome.kind), hhmm(outcome.time), clinicLocale(new Date(outcome.time), { day: '2-digit', month: '2-digit', year: 'numeric' }, 'date'), outcome.doctor].filter(Boolean).join(' · ')
    : '';

  return {
    clinic: CLINIC_NAME,
    patientName: patient?.name?.trim() || 'Без клички',
    species: patient?.species || '',
    weightText,
    dayRange: dayRangeText(day.date),
    severity: severityLabel(severityOf(day)),
    problems: day.problems || '',
    hospitalDay: day.hospitalDay || '',
    doctor: day.doctor || '',
    code: patient?.code || '',
    status: day.status || '',
    age: ageText(patient, day.date),
    ownerName: patient?.ownerName?.trim() || '',
    catheter: cath,
    chronic: day.chronic || '',
    allergies: day.allergies || '',
    attention: day.attention || '',
    dietLines,
    gridRows,
    infusions,
    infusionSum: views.length ? (sum.ml != null ? `${fmtMl(sum.ml)} мл` : '—') : '',
    infusionNote,
    scales,
    labs: printLabs(events, patient, day.date),
    catheters: (() => { const from = dayStart(day.date).getTime(); const to = from + 24 * 3600000; const at = new Date(Math.min(now.getTime(), to)); return cathetersInRange(printCaths, from, to).map(c => catheterFull(c, at)); })(),
    fluids: buildFluidPlans(events.filter(e => e.kind === 'fluid' && e.patientDayId === day.id)).flatMap(p => p.steps.flatMap(fluidStepLines)),
    wardMoves: wardMoves((input.edits ?? []).filter(e => e.patientDayId === day.id)).map(wardMoveText),
    notes,
    outcome: outcomeText,
    generatedAt: formatGeneratedAt(generatedAt),
    moduleVersion: version,
  };
}

/** Клетка «Анализы» на часовой сетке: при панелях с бланка — «✓ N» (число панелей), подробности в бланке ниже; иначе текст как введён. */
export function labCellText(e: Pick<MarkEvent, 'value' | 'labs'>): string {
  const n = Array.isArray(e.labs) ? e.labs.length : 0;
  return n ? '✓ ' + n : String(e.value ?? '');
}

/** Последняя запись каждого часа строки «Анализы» с панелями анализатора → бланки, по времени. */
export function printLabs(events: MarkEvent[], patient: Patient | undefined, dayDate: string): LabBlankModel[] {
  const latest = new Map<number, MarkEvent>();
  for (const e of events) if (e.kind === 'lab') { const p = latest.get(e.slot); if (!p || e.createdAt > p.createdAt) latest.set(e.slot, e); }
  const out: { t: string; m: LabBlankModel }[] = [];
  for (const e of latest.values()) {
    if (e.status === 'void' || !Array.isArray(e.labs)) continue;
    for (const p of e.labs) {
      const m = buildLabBlank(p, { patientName: patient?.name, species: patient?.species, age: ageText(patient, dayDate), fallbackTime: e.time });
      if (m.sections.length) out.push({ t: p?.takenAt || e.time || '', m });
    }
  }
  return out.sort((a, b) => a.t.localeCompare(b.t)).map(x => x.m);
}

function cellLong(c: PrintCell): boolean {
  return (c.text?.length ?? 0) > 8 || (c.sub?.length ?? 0) > 8;
}
function rowHeight(row: PrintGridRow): number {
  if (row.kind === 'section') return SECTION_H;
  const long = row.cells.some(cellLong) || (row.sub?.length ?? 0) > 40;
  if ((row.kind === 'rx' || row.kind === 'proc') && row.cells.some(c => c.futureUnconfirmed)) return 22;
  if (row.kind === 'rx' || row.kind === 'proc') return long ? 10 : RX_ROW_H;
  if (row.kind === 'order') return row.cells.some(c => c.note) ? 15 : RX_ROW_H;
  if (row.kind === 'anes') return row.cells.some(c => c.sub) || (row.sub?.length ?? 0) > 40 ? 10.5 : MON_ROW_H;
  return long ? 10.5 : MON_ROW_H;
}

function blockHeight(b: PrintBlock): number {
  if (b.t === 'diet') return BLOCK_TITLE_H + b.lines.length * BLOCK_LINE_H;
  if (b.t === 'infusions') return BLOCK_TITLE_H + b.rows.length * BLOCK_LINE_H + (b.sum ? BLOCK_LINE_H : 0) + (b.note ? NOTE_LINE_H * 2 : 0);
  if (b.t === 'scales') {
    let h = BLOCK_TITLE_H;
    for (const s of b.rows) {
      const len = s.name.length + s.meaning.length + s.footnotes.join(' ').length + 20;
      h += BLOCK_LINE_H + (len > 140 ? NOTE_LINE_H : 0);
    }
    return h;
  }
  if (b.t === 'notes') return BLOCK_TITLE_H + b.rows.length * NOTE_LINE_H;
  if (b.t === 'cath') return BLOCK_TITLE_H + b.lines.length * BLOCK_LINE_H * 1.6;
  if (b.t === 'fluids') return BLOCK_TITLE_H + b.lines.reduce((a, l) => a + BLOCK_LINE_H * Math.max(1, Math.ceil(l.length / 150)), 0);
  if (b.t === 'wards') return BLOCK_TITLE_H + b.lines.length * BLOCK_LINE_H;
  if (b.t === 'labs') return BLOCK_TITLE_H + labBlankHeightMm(b.blank);
  return BLOCK_TITLE_H + BLOCK_LINE_H;
}

function collectBlocks(model: PrintSheetModel): PrintBlock[] {
  const out: PrintBlock[] = [];
  if (model.catheters?.length) out.push({ t: 'cath', lines: model.catheters });
  if (model.fluids?.length) out.push({ t: 'fluids', lines: model.fluids });
  if (model.wardMoves?.length) out.push({ t: 'wards', lines: model.wardMoves });
  if (model.dietLines.length) out.push({ t: 'diet', lines: model.dietLines });
  if (model.infusions.length || model.infusionNote) out.push({ t: 'infusions', rows: model.infusions, sum: model.infusionSum, note: model.infusionNote });
  if (model.scales.length) out.push({ t: 'scales', rows: model.scales });
  for (const blank of model.labs ?? []) out.push({ t: 'labs', blank });
  if (model.notes.length) out.push({ t: 'notes', rows: model.notes });
  if (model.outcome) out.push({ t: 'outcome', text: model.outcome });
  return out;
}

function pageBudget(showPassport: boolean, showHourHead: boolean): number {
  return PAGE_H_MM - PAD_TOP - PAD_BOTTOM - STRIP_H - (showPassport ? PASSPORT_H : 0) - (showHourHead ? THEAD_H : 0) - SAFETY;
}

export function paginatePrintSheet(model: PrintSheetModel): PrintPage[] {
  const rows = model.gridRows;
  const blocks = collectBlocks(model);
  type Acc = { showPassport: boolean; showHourHead: boolean; rows: PrintGridRow[]; blocks: PrintBlock[] };
  const acc: Acc[] = [];
  let cur: Acc = { showPassport: true, showHourHead: true, rows: [], blocks: [] };
  let used = 0;
  let budget = pageBudget(true, true);

  const pushPage = () => {
    if (!cur.rows.length && !cur.blocks.length) return;
    acc.push(cur);
    cur = { showPassport: false, showHourHead: true, rows: [], blocks: [] };
    used = 0;
    budget = pageBudget(false, true);
  };

  for (const row of rows) {
    const h = rowHeight(row);
    if (used + h > budget && (cur.rows.length || cur.blocks.length)) {
      pushPage();
      budget = pageBudget(false, true);
    }
    cur.rows.push(row);
    used += h;
  }

  const placeBlock = (b: PrintBlock) => {
    const h = blockHeight(b);
    const needHead = cur.rows.length > 0; // hour head already accounted if rows present
    if (used + h > budget && (cur.rows.length || cur.blocks.length)) {
      pushPage();
      // blocks-only page: no hour head
      cur.showHourHead = false;
      budget = pageBudget(false, false);
    } else if (cur.rows.length === 0) {
      cur.showHourHead = false;
      budget = pageBudget(cur.showPassport, false);
    }
    void needHead;
    cur.blocks.push(b);
    used += h;
  };
  for (const b of blocks) placeBlock(b);

  if (cur.rows.length || cur.blocks.length) acc.push(cur);
  if (!acc.length) acc.push({ showPassport: true, showHourHead: true, rows: [], blocks: [] });

  const total = acc.length;
  return acc.map((p, i) => ({
    page: i + 1,
    total,
    showPassport: p.showPassport,
    showHourHead: p.showHourHead,
    rows: p.rows,
    blocks: p.blocks,
    footer: footerLine(model.generatedAt, model.moduleVersion, i + 1, total),
    model,
  }));
}

/** Для тестов: в модели печатного листа нет телефона, адреса и прочих контактов владельца. Поле «Владелец» (ownerName) печатается по решению Александра 10.12.2026. */
export function modelOwnerKeys(model: PrintSheetModel): string[] {
  const blob = JSON.stringify(model).toLowerCase();
  const hits: string[] = [];
  for (const k of ['телефон', 'телефон', 'phone', 'address', 'адрес', 'email', 'паспорт', 'consent', 'согласие владельца']) {
    if (blob.includes(k)) hits.push(k);
  }
  return hits;
}

export function hourHeadLabels(): string[] {
  return HOURS.map(h => String(h));
}

export { overdueCount };
