import { futureWarningLine, isDoneCell } from './futureTime';
import { formatProcMl, sumProcDoneStringsMl } from './procedures';
// История за смену врачей для «Анамнез» → «Дополнительная информация» в E-note.
// Дневная смена 09:00–19:00: утро 09:00–12:00 с листа предыдущих суток, 12:00–19:00 с текущего листа.
// Ночная смена 19:00–09:00 целиком на текущем листе суток (12:00–11:00).
import { clinicTime, clinicAt, clinicClock, clinicLocale, HOURS } from './day';
import type { PrintGridRow, PrintSheetModel } from './print';
import type { Half } from './halfDayBilling';
import { halfRange } from './halfDayBilling';
import type { MarkEvent, InfEvent, Outcome } from '../db/db';
import { buildInfusions, infusionTotal, fmtMl, rateText } from './infusion';
import { buildFluidPlans, fluidStepLines } from './fluids';
import { buildCatheters, siteText } from './catheter';
import { outcomeLabel } from './outcome';

/** Исходные записи: по их времени разделы относятся к смене, а не к листу целиком. */
export type ShiftSrc = { events: MarkEvent[]; infEvents: InfEvent[]; outcome: Outcome | null; now: Date };
const p2 = (n: number) => String(n).padStart(2, '0');
const hm = (ms: number) => { const d = new Date(ms); return p2(clinicClock(d).getHours()) + ':' + p2(clinicClock(d).getMinutes()); };
const inWin = (ms: number, from: Date, to: Date) => ms >= from.getTime() && ms < to.getTime();
/** «дд.мм чч:мм» из строки палаты; год — год листа, январь после декабрьского листа — следующий. */
function wardMs(line: string, partDate: string): number | null {
  const m = /(\d{2})\.(\d{2}) (\d{2}):(\d{2})/.exec(line);
  if (!m) return null;
  let y = Number(partDate.slice(0, 4));
  if (partDate.slice(5, 7) === '12' && m[2] === '01') y++;
  return clinicTime(y, Number(m[2]) - 1, Number(m[1]), Number(m[3]), Number(m[4])).getTime();
}

const hh = (i: number) => String(HOURS[i]).padStart(2, '0') + ':00';
const ddmmyyyy = (iso: string) => iso.split('-').reverse().join('.');
// Локальная дата: toISOString() в UTC+3 сдвигал её на день назад.
const ymdLocal = (d: Date) => clinicClock(d).getFullYear() + '-' + String(clinicClock(d).getMonth() + 1).padStart(2, '0') + '-' + String(clinicClock(d).getDate()).padStart(2, '0');
const num = (s: string) => (/^-?\d+(?:[.,]\d+)?[↑↓]?$/.test(s.trim()) ? Number(s.replace(',', '.').replace(/[↑↓]/g, '')) : null);

/** Слоты листа: слот 0 = 12:00 … слот 23 = 11:00. */
const CURRENT_SLOTS: Record<Half, number[]> = { 0: [0, 1, 2, 3, 4, 5, 6], 1: [7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20] };
const PREV_SLOTS: Record<Half, number[]> = { 0: [21, 22, 23], 1: [] };

type Part = { m: PrintSheetModel; slots: number[]; date: string };
const hourOf = (t?: string) => { const m = /^(\d{1,2}):/.exec(t ?? ''); return m ? Number(m[1]) : null; };
function inShift(time: string | undefined, from: Date, to: Date, partDate: string, slotHour: number): boolean {
  const h = hourOf(time);
  if (h == null) return true; // без времени — заметка листа, попадает в обе смены этого листа
  const d = clinicAt(partDate, slotHour < 12 ? 1 : 0, h, Number(time!.split(':')[1]) || 0);
  return d.getTime() >= from.getTime() && d.getTime() < to.getTime();
}

function monLine(label: string, xs: { i: number; text: string }[]): string | null {
  if (!xs.length) return null;
  const last = xs[xs.length - 1];
  const ns = xs.map(x => num(x.text));
  if (ns.every(n => n != null)) {
    const v = ns as number[], f = (n: number) => String(n).replace('.', ','), lo = Math.min(...v), hi = Math.max(...v);
    return label + ': ' + (lo === hi ? f(lo) : f(lo) + '–' + f(hi)) + ' (посл. ' + hh(last.i) + ' — ' + last.text + '; замеров ' + v.length + ')';
  }
  return label + ': посл. ' + hh(last.i) + ' — ' + last.text + (xs.length > 1 ? ' (замеров ' + xs.length + ')' : '');
}

export function buildEnoteShiftSummary(cur: PrintSheetModel, prev: PrintSheetModel | null, date: string, half: Half, src?: ShiftSrc): string {
  const { from, to, label } = halfRange(date, half);
  const prevDate = ymdLocal(clinicAt(date, -1));
  const parts: Part[] = [];
  if (half === 0 && prev) parts.push({ m: prev, slots: PREV_SLOTS[0], date: prevDate });
  parts.push({ m: cur, slots: CURRENT_SLOTS[half], date });

  const out: string[] = [];
  const block = (title: string, lines: (string | null | undefined)[]) => {
    const ls = lines.filter((l): l is string => !!l && !!l.trim());
    if (ls.length) out.push('', title + ':', ...ls.map(l => '— ' + l));
  };
  const shiftDate = half === 0 ? date : date;
  out.push('ОРИТ — ' + label.toLowerCase() + ', ' + ddmmyyyy(shiftDate) + (half === 1 ? '–' + ddmmyyyy(ymdLocal(clinicAt(date, 1))) : ''));
  out.push([cur.patientName, cur.species, cur.age].filter(Boolean).join(', '));
  const meta = [cur.ownerName && 'владелец: ' + cur.ownerName, cur.code && '№ карты ' + cur.code, cur.weightText && 'вес ' + cur.weightText].filter(Boolean);
  if (meta.length) out.push(meta.join(' · '));
  if (cur.problems) out.push('Проблемы: ' + cur.problems);
  if (half === 0 && !prev) out.push('Листа за предыдущие сутки нет — утро 09:00–12:00 сюда не попало.');

  const notes: string[] = [];
  for (const p of parts) for (const n of p.m.notes) {
    const h = hourOf(n.time);
    const slotHour = h ?? 12;
    if (h != null && !p.slots.some(s => HOURS[s] === h)) continue;
    if (!inShift(n.time, from, to, p.date, slotHour)) continue;
    notes.push([n.time, n.text].filter(Boolean).join(' — ') + (n.author ? ' · ' + n.author : ''));
  }
  block('Состояние и заметки', notes);

  const future: string[] = [];
  const rows = new Map<string, { label: string; kind: string; id: string; xs: { i: number; text: string }[]; done: string[]; sub?: string; cancelled?: boolean }>();
  for (const p of parts) for (const r of p.m.gridRows) {
    if (r.kind === 'section') continue;
    const key = r.kind + '|' + r.label;
    const acc = rows.get(key) ?? { label: r.label, kind: r.kind, id: r.id, xs: [], done: [], sub: r.sub, cancelled: r.cancelled };
    for (const i of p.slots) {
      const c: PrintGridRow['cells'][number] | undefined = r.cells[i];
      if (!c) continue;
      if ((r.kind === 'mon' || r.kind === 'lab') && c.kind === 'value' && c.text.trim()) acc.xs.push({ i, text: c.text + (c.sub ? ' ' + c.sub : '') });
      if ((r.kind === 'rx' || r.kind === 'proc' || r.kind === 'order') && c.futureUnconfirmed)
        future.push(r.label + ' — ' + [c.sub, c.text].filter(Boolean).join(' '));
      if ((r.kind === 'rx' || r.kind === 'proc' || r.kind === 'order') && isDoneCell(c)) {
        const t = ((c.sub && /\d:\d/.test(c.sub) ? c.sub : hh(i)) + (c.text && c.text !== '✓' ? ' ' + c.text : '')).trim();
        acc.done.push(t);
      }
    }
    rows.set(key, acc);
  }
  const all = [...rows.values()];
  block('Мониторинг', all.filter(r => r.kind === 'mon' || r.kind === 'lab').map(r => {
    if (/(^|-)urine$/.test(r.id)) return r.xs.length ? 'Диурез — ' + r.xs.map(x => hh(x.i) + ' ' + x.text).join('; ') : null;
    return monLine(r.label, r.xs);
  }));
  block('Выполненные назначения', all.filter(r => r.kind === 'rx' || r.kind === 'order').map(r => {
    if (!r.done.length) return null;
    const own = /(^|·\s)Свой(\s·|$)/.test(r.sub ?? '');
    const sub = (r.sub ?? '').split(' · ').filter(s => !['Свой', 'Списан', 'Ждёт врача'].includes(s)).join(' · ');
    return r.label + (own ? ' (свой)' : '') + (sub ? ' — ' + sub : '') + ' — ' + r.done.join(', ') + (r.cancelled ? ' (далее отменено)' : '');
  }));
  block('Манипуляции', all.filter(r => r.kind === 'proc').map(r => {
    if (!r.done.length) return null;
    const tot = sumProcDoneStringsMl(r.done);
    return r.label + ' — ' + r.done.join(', ') + (tot > 0 ? ` (всего ${formatProcMl(tot)})` : '') + (r.cancelled ? ' (далее отменено)' : '');
  }));
  if (!src) {
    const tag = (p: Part) => (parts.length > 1 ? ' (лист ' + ddmmyyyy(p.date) + ')' : '');
    block('Инфузии (ИПС)', parts.flatMap(p => p.m.infusions.map(i => [i.solution, i.detail, i.mlText && 'за лист ' + i.mlText].filter(Boolean).join(' — ') + tag(p))));
    block('Жидкостная терапия', parts.flatMap(p => (p.m.fluids ?? []).map(l => l + tag(p))));
    block('Катетеры', parts.flatMap(p => (p.m.catheters ?? []).map(l => l + tag(p))));
    block('Палата', parts.flatMap(p => (p.m.wardMoves ?? []).map(l => l + tag(p))));
    block('Исход', parts.map(p => p.m.outcome));
  } else {
    const f = from.getTime(), t = to.getTime(), nowMs = src.now.getTime();
    const w = Number(String(cur.weightText ?? '').replace(',', '.').replace(/[^\d.]/g, ''));
    const weightKg = w > 0 ? w : null;
    block('Инфузии (ИПС)', buildInfusions(src.infEvents).filter(v => v.firstMs < t && (v.stoppedMs ?? nowMs) > f).map(v => {
      const seg = [...v.segments].reverse().find(s => s.startMs < t) ?? v.segments[0];
      const tot = infusionTotal(v, f, t, nowMs, weightKg);
      const marks = [v.firstMs >= f && 'начата ' + hm(v.firstMs), v.stoppedMs != null && inWin(v.stoppedMs, from, to) && 'остановлена ' + hm(v.stoppedMs),
        ...v.segments.filter(s => s.kind === 'change' && inWin(s.startMs, from, to)).map(s => 'изменена ' + hm(s.startMs)),
        ...v.pauses.filter(x => inWin(x.startMs, from, to)).map(x => 'пауза ' + hm(x.startMs))].filter(Boolean).join(', ');
      const ml = tot.ml != null ? fmtMl(tot.ml) + ' мл' : '—';
      return [seg.solution, rateText(seg) + (seg.additives ? ' · ' + seg.additives : ''), marks, 'за смену ' + ml + (tot.needsWeight ? ' (нужен вес)' : '')].filter(Boolean).join(' — ');
    }));
    block('Жидкостная терапия', buildFluidPlans(src.events.filter(e => e.status !== 'void')).flatMap(p => p.steps.filter(s => inWin(new Date(s.time).getTime(), from, to)).flatMap(fluidStepLines)));
    block('Катетеры', buildCatheters(src.events).flatMap(c => {
      const name = ['Катетер ' + (c.size ? c.size + 'G' : '—'), siteText(c)].filter(Boolean).join(' · ');
      return [inWin(+new Date(c.placedAt), from, to) && [name, 'поставлен ' + hm(+new Date(c.placedAt)), c.mode === 'replace' ? 'замена' : '', c.by && 'ставил ' + c.by].filter(Boolean).join(' · '),
        c.removedAt && inWin(+new Date(c.removedAt), from, to) && [name, 'снят ' + hm(+new Date(c.removedAt)), c.removeReason && 'причина: ' + c.removeReason, c.removedBy].filter(Boolean).join(' · ')].filter((x): x is string => typeof x === 'string');
    }));
    block('Палата', parts.flatMap(p => (p.m.wardMoves ?? []).filter(l => { const ms = wardMs(l, p.date); return ms == null || inWin(ms, from, to); })));
    const o = src.outcome;
    block('Исход', [o && !o.voidedAt && inWin(new Date(o.time).getTime(), from, to) ? [outcomeLabel(o.kind), hm(new Date(o.time).getTime()), clinicLocale(new Date(o.time), undefined, 'date'), o.doctor].filter(Boolean).join(' · ') : null]);
  }
  const scales: string[] = [];
  for (const p of parts) for (const s of p.m.scales) {
    const h = hourOf(s.time);
    if (h != null && !p.slots.some(x => HOURS[x] === h)) continue;
    scales.push(s.time + ' — ' + s.name + ': ' + s.total + (s.meaning ? ' (' + s.meaning + ')' : '') + (s.author ? ' · ' + s.author : ''));
  }
  block('Шкалы', scales);
  if (future.length) out.push('', futureWarningLine(future));
  return out.join('\n');
}

/** 12:00–20:59 — дневная смена (идёт или только сдаётся), иначе ночная. */
export function defaultShift(now: Date): Half {
  const h = clinicClock(now).getHours();
  return h >= 12 && h < 21 ? 0 : 1;
}
