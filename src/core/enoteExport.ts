import { blockedForBilling, futureWarningLine, isDoneCell } from './futureTime';
// Выписка суток (12:00–11:00) для вставки в E-note: собирается из той же модели, что и PDF листа, — без новых расчётов.
import { HOURS } from './day';
import type { PrintCell, PrintGridRow, PrintSheetModel } from './print';
import type { MarkEvent, Prescription } from '../db/db';
import { formatProcMl, isProcedure, sumProcDoneStringsMl } from './procedures';

const hh = (i: number) => String(HOURS[i]).padStart(2, '0') + ':00';
const filled = (r: PrintGridRow) => r.cells.map((c, i) => ({ c, i })).filter(x => x.c.kind === 'value' && x.c.text.trim());
const num = (s: string) => (/^-?\d+(?:[.,]\d+)?[↑↓]?$/.test(s.trim()) ? Number(s.replace(',', '.').replace(/[↑↓]/g, '')) : null);
const ddmmyyyy = (iso: string) => iso.split('-').reverse().join('.');

function monLine(r: PrintGridRow): string | null {
  const xs = filled(r);
  if (!xs.length) return null;
  const last = xs[xs.length - 1];
  const lastTxt = last.c.text + (last.c.sub ? ' ' + last.c.sub : '');
  const ns = xs.map(x => num(x.c.text));
  if (ns.every(n => n != null)) {
    const v = ns as number[], f = (n: number) => String(n).replace('.', ','), lo = Math.min(...v), hi = Math.max(...v);
    return r.label + ': ' + (lo === hi ? f(lo) : f(lo) + '–' + f(hi)) + ' (посл. ' + hh(last.i) + ' — ' + lastTxt + '; замеров ' + v.length + ')';
  }
  return r.label + ': посл. ' + hh(last.i) + ' — ' + lastTxt + (xs.length > 1 ? ' (замеров ' + xs.length + ')' : '');
}

function urineLine(r: PrintGridRow): string | null {
  const xs = filled(r);
  if (!xs.length) return null;
  let ml = 0;
  for (const x of xs) { const m = /(\d+(?:[.,]\d+)?)\s*мл(?!\/)/.exec(x.c.text); if (m) ml += Number(m[1].replace(',', '.')); }
  const items = xs.map(x => hh(x.i) + ' ' + x.c.text + (x.c.sub ? ' (' + x.c.sub + ')' : '')).join('; ');
  return 'Диурез' + (ml > 0 ? ': всего ' + Math.round(ml) + ' мл' : '') + ' — ' + items;
}

const doneTimes = (cells: PrintCell[]) => cells.filter(isDoneCell).map(c => (c.sub && /\d:\d/.test(c.sub) ? c.sub : '') + (c.text && c.text !== '✓' ? ' ' + c.text : '')).map(s => s.trim()).filter(Boolean);

export function buildEnoteDaySummary(m: PrintSheetModel, date: string): string {
  const out: string[] = [];
  const block = (title: string, lines: (string | null | undefined)[]) => {
    const ls = lines.filter((l): l is string => !!l && !!l.trim());
    if (ls.length) out.push('', title + ':', ...ls.map(l => '— ' + l));
  };
  out.push('ОРИТ — сутки ' + ddmmyyyy(date) + ' (12:00–11:00)');
  out.push([m.patientName, m.species, m.age].filter(Boolean).join(', '));
  const meta = [m.ownerName && 'владелец: ' + m.ownerName, m.code && '№ карты ' + m.code, m.severity && m.severity !== 'Не задана' && 'тяжесть: ' + m.severity, m.weightText && 'вес ' + m.weightText].filter(Boolean);
  if (meta.length) out.push(meta.join(' · '));
  if (m.problems) out.push('Проблемы: ' + m.problems);
  block('Палата', m.wardMoves ?? []);
  block('Состояние и заметки', m.notes.map(n => [n.time, n.text].filter(Boolean).join(' — ') + (n.author ? ' · ' + n.author : '')));
  const mon = m.gridRows.filter(r => r.kind === 'mon' || r.kind === 'lab');
  block('Мониторинг', mon.map(r => (/(^|-)urine$/.test(r.id) ? urineLine(r) : monLine(r))));
  block('Выполненные назначения', m.gridRows.filter(r => (r.kind === 'rx' || r.kind === 'order')).map(r => {
    const t = doneTimes(r.cells);
    if (!t.length) return null;
    const own = /(^|·\s)Свой(\s·|$)/.test(r.sub ?? '');
    const sub = (r.sub ?? '').split(' · ').filter(s => !['Свой', 'Списан', 'Ждёт врача'].includes(s)).join(' · ');
    return r.label + (own ? ' (свой)' : '') + (sub ? ' — ' + sub : '') + ' — ' + t.join(', ') + (r.cancelled ? ' (далее отменено)' : '');
  }));
  block('Манипуляции', m.gridRows.filter(r => r.kind === 'proc').map(r => {
    const t = doneTimes(r.cells);
    if (!t.length) return null;
    const tot = sumProcDoneStringsMl(t);
    return r.label + ' — ' + t.join(', ') + (tot > 0 ? ` (всего ${formatProcMl(tot)})` : '') + (r.cancelled ? ' (далее отменено)' : '');
  }));
  block('Инфузии (ИПС)', [...m.infusions.map(i => [i.solution, i.detail, i.mlText && 'за сутки ' + i.mlText].filter(Boolean).join(' — ')), m.infusions.length && m.infusionSum ? 'Итого жидкости за сутки: ' + m.infusionSum : null, m.infusions.length ? m.infusionNote : null]);
  block('Жидкостная терапия', m.fluids ?? []);
  block('Катетеры', m.catheters ?? []);
  block('Шкалы', m.scales.map(s => s.time + ' — ' + s.name + ': ' + s.total + (s.meaning ? ' (' + s.meaning + ')' : '') + (s.author ? ' · ' + s.author : '')));
  if (m.outcome) block('Исход', [m.outcome]);
  const future = futureWarningLine(m.gridRows.filter(r => r.kind === 'rx' || r.kind === 'proc').flatMap(r =>
    r.cells.filter(c => c.futureUnconfirmed).map(c => r.label + ' — ' + [c.sub, c.text].filter(Boolean).join(' '))));
  if (future) out.push('', future);
  return out.join('\n');
}

/** Позиции к «Чеку»: препараты клиники без «Свой». Отменённое при выписке остаётся, если его успели ввести. Плюс инфузии суток. */
export function buildEnoteBillingSummary(rxs: Prescription[], m: Pick<PrintSheetModel, 'infusions'>, events: readonly MarkEvent[] = []): string {
  const given = new Set<string>();
  const latest = new Map<string, MarkEvent>();
  for (const e of events) if (e.kind === 'rx') {
    const k = `${e.patientDayId}|${e.rowId}|${e.slot}`; const b = latest.get(k);
    if (!b || e.createdAt > b.createdAt) latest.set(k, e);
  }
  for (const e of latest.values()) if (e.status === 'done' && !blockedForBilling(e, events)) given.add(e.rowId);
  const held = new Set([...latest.values()].filter(e => blockedForBilling(e, events) && !given.has(e.rowId)).map(e => e.rowId));
  const lines = rxs.filter(r => !r.ownerSupply && !isProcedure(r) && (!r.cancelledAt || given.has(r.id)) && !held.has(r.id)).map(r => '— ' + r.drug + ([r.route, r.frequency].filter(Boolean).length ? ' (' + [r.route, r.frequency].filter(Boolean).join(', ') + ')' : '') + (r.billed ? ' — списан' : ''));
  for (const i of m.infusions) lines.push('— ' + i.solution + (i.mlText ? ' — ' + i.mlText : ''));
  return lines.length ? 'К списанию:\n' + lines.join('\n') : '';
}
