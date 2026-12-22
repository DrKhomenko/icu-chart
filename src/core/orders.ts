// Разовые назначения (переоценка, анализы): назначил врач — выполнил ассистент.
// Хранятся как события kind 'order' в таблице events (синхронизируются как остальные отметки). Только добавление:
// назначение = событие op 'place', дальше события done / notdone / reopen / cancel с тем же orderId (= rowId).
// Состояние считается из всей цепочки; ничего не перезаписывается.
import type { MarkEvent } from '../db/db';
import { cellState, type CellState } from './state';
import { slotIndexOf } from './day';

export interface OrderType {
  id: string;
  /** Полное название — кнопка выбора, окно, строка в сетке. */
  label: string;
  /** Короткое слово в узкой клетке сетки (≈ 6–7 знаков). */
  short: string;
  /** Подпись строки сетки. */
  rowLabel: string;
}
/** Список типов: чтобы добавить новый тип — добавьте строку сюда (больше нигде править не нужно). */
export const ORDER_TYPES: readonly OrderType[] = [
  { id: 'reassess', label: 'Переоценка', short: 'Переоц.', rowLabel: 'Переоценка' },
  { id: 'labs', label: 'Анализы', short: 'Анализ', rowLabel: 'Взять анализы' },
];
export function orderTypeOf(id: string): OrderType {
  return ORDER_TYPES.find(t => t.id === id) ?? { id, label: id, short: id.slice(0, 7), rowLabel: id };
}

/** Больше стольких минут между назначенным и фактическим временем — время выполнения показывается в клетке. */
/** Тип разового назначения для плановой смены скорости ИПС (сервер icu-sync шлёт push с этим текстом). */
export const INF_RATE_ORDER_TYPE = 'смена скорости ИПС';
export const isInfRateOrder = (o: { type: string }): boolean => o.type === INF_RATE_ORDER_TYPE;
export const infRateMarkerText = (o: { rate?: string; rateUnit?: string }): string =>
  `→ ${(o.rate ?? '').trim()} ${o.rateUnit || 'мл/ч'}`.trim();

export const ORDER_LATE_MIN = 15;

export type OrderOp = 'place' | 'done' | 'notdone' | 'cancel' | 'reopen';
export interface OrderMeta {
  op: OrderOp;
  /** Тип назначения (у place). */
  type?: string;
  /** Что именно (например, какие анализы) — свободный текст врача, необязательно (у place). */
  note?: string;
  /** Для плановой смены скорости ИПС (у place). */
  infusionId?: string;
  rate?: string;
  rateUnit?: string;
}

export type OrderStatus = 'open' | 'done' | 'skipped' | 'cancelled';
export interface OrderStep { op: OrderOp; at: Date; by: string; reason?: string; time: Date }
export interface OrderView {
  id: string;
  type: string;
  slot: number;
  plannedAt: Date;
  note: string;
  orderedBy: string;
  orderedAt: Date;
  status: OrderStatus;
  infusionId?: string;
  rate?: string;
  rateUnit?: string;
  /** Фактическое время выполнения (для done) и кто выполнил. */
  doneAt?: Date; doneBy?: string;
  /** Для «не выполнено» и для отмены. */
  reason?: string; closedBy?: string; closedAt?: Date;
  steps: OrderStep[];
}

const isOrderEv = (e: MarkEvent): boolean => e.kind === 'order' && !!e.order;

/** Назначения суток из событий. Порядок цепочки — по времени записи (createdAt), при равенстве — как в списке. Отменённое — status 'cancelled' (терминально). */
export function buildOrders(events: readonly MarkEvent[]): OrderView[] {
  const byId = new Map<string, { e: MarkEvent; i: number }[]>();
  events.forEach((e, i) => { if (isOrderEv(e)) { const l = byId.get(e.rowId) ?? []; l.push({ e, i }); byId.set(e.rowId, l); } });
  const out: OrderView[] = [];
  for (const list of byId.values()) {
    list.sort((a, b) => a.e.createdAt.localeCompare(b.e.createdAt) || a.i - b.i);
    const place = list.find(x => x.e.order!.op === 'place')?.e;
    if (!place) continue;
    const v: OrderView = {
      id: place.rowId, type: place.order!.type ?? '', slot: place.slot, plannedAt: new Date(place.time), note: place.order!.note ?? '',
      orderedBy: place.authorInitials, orderedAt: new Date(place.createdAt), status: 'open', steps: [],
      ...(place.order!.infusionId ? { infusionId: place.order!.infusionId } : {}),
      ...(place.order!.rate ? { rate: place.order!.rate } : {}),
      ...(place.order!.rateUnit ? { rateUnit: place.order!.rateUnit } : {}),
    };
    for (const { e } of list) {
      const op = e.order!.op;
      v.steps.push({ op, at: new Date(e.createdAt), by: e.authorInitials, reason: e.reason, time: new Date(e.time) });
      if (op === 'place' || v.status === 'cancelled') continue;
      if (op === 'cancel') { v.status = 'cancelled'; v.reason = e.reason; v.closedBy = e.authorInitials; v.closedAt = new Date(e.createdAt); }
      else if (op === 'done') { v.status = 'done'; v.doneAt = new Date(e.time); v.doneBy = e.authorInitials; v.reason = undefined; }
      else if (op === 'notdone') { v.status = 'skipped'; v.reason = e.reason; v.closedBy = e.authorInitials; v.closedAt = new Date(e.createdAt); v.doneAt = undefined; v.doneBy = undefined; }
      else if (op === 'reopen') { v.status = 'open'; v.reason = undefined; v.doneAt = undefined; v.doneBy = undefined; v.closedBy = undefined; v.closedAt = undefined; }
    }
    out.push(v);
  }
  return out.sort((a, b) => a.plannedAt.getTime() - b.plannedAt.getTime() || a.orderedAt.getTime() - b.orderedAt.getTime());
}
/** Без отменённых — то, что видно в сетке, печати и счётчиках. */
export const liveOrders = (events: readonly MarkEvent[]): OrderView[] => buildOrders(events).filter(o => o.status !== 'cancelled');

/** Состояние клетки: planned / due / overdue (по окну клиники, как у назначений), done, skipped. Отменённое — none. */
export function orderState(o: OrderView, now: Date, windowMin: number | null): CellState {
  if (o.status === 'cancelled') return 'none';
  if (o.status === 'done') return 'done';
  if (o.status === 'skipped') return 'skipped';
  return cellState({ planned: true, slotStart: o.plannedAt, windowMin, now, marks: [] });
}

/** Выполнено не вовремя: время отличается от назначенного больше чем на 15 минут (раньше или позже). */
export function isOffTime(o: OrderView): boolean {
  return !!o.doneAt && Math.abs(o.doneAt.getTime() - o.plannedAt.getTime()) > ORDER_LATE_MIN * 60000;
}

export function overdueOrders(events: readonly MarkEvent[], now: Date, windowMin: number | null): OrderView[] {
  return liveOrders(events).filter(o => orderState(o, now, windowMin) === 'overdue');
}

const pad = (n: number) => String(n).padStart(2, '0');
export const hm = (d: Date) => `${pad(d.getHours())}:${pad(d.getMinutes())}`;

export interface OrderCellText {
  /** Основная строка клетки. */
  main: string;
  /** Мелкая вторая строка. */
  sub?: string;
  /** Строка курсивом («назн. 14:00») — только если выполнено не вовремя. */
  note?: string;
  /** «Не выполнено»: вместо слова причины — маленький значок заметки ✎ (текст заметки — в окне и в «Заметках» PDF). */
  pencil?: boolean;
}
/** Что писать в клетке сетки/печати: единый источник для экрана и PDF. */
export function orderCellText(o: OrderView, st: CellState): OrderCellText {
  const t = orderTypeOf(o.type);
  if (st === 'done') {
    const off = isOffTime(o);
    return off ? { main: `${hm(o.doneAt!)} ${o.doneBy ?? ''}`.trim(), note: `назн. ${hm(o.plannedAt)}` } : { main: o.doneBy ?? '' };
  }
  if (st === 'skipped') return { main: t.short, pencil: true };
  return { main: t.short, sub: o.orderedBy };
}

/** Проверка ввода. Возвращает текст ошибки или ''. */
export function validateOrderOp(a: { op: OrderOp; authorInitials: string; reason?: string; type?: string; time?: string }): string {
  if (!a.authorInitials.trim()) return 'Выберите инициалы';
  if (a.op === 'place' && !a.type) return 'Выберите, что назначить';
  if (a.op === 'notdone' && !(a.reason ?? '').trim()) return 'Напишите заметку — почему не выполнено';
  if ((a.op === 'done' || a.op === 'place') && a.time != null && !/^([01]?\d|2[0-3]):[0-5]\d$/.test(a.time)) return 'Время в формате ЧЧ:ММ';
  return '';
}

/** Слот клетки по назначенному времени (для проверок). */
export const orderSlot = (dayKey: string, at: Date): number | null => slotIndexOf(dayKey, at);

/** «ЧЧ:ММ» → ближайший к base момент (в пределах ±12 ч). */
export function timeNear(base: Date, hhmm: string): Date {
  const [h, m] = hhmm.split(':').map(Number);
  const d = new Date(base); d.setHours(h || 0, m || 0, 0, 0);
  const diff = d.getTime() - base.getTime();
  if (diff > 12 * 3600000) d.setDate(d.getDate() - 1);
  if (diff < -12 * 3600000) d.setDate(d.getDate() + 1);
  return d;
}

