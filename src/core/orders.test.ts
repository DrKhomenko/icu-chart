import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import { cancelOrder, completeOrder, placeOrder, reopenOrder, skipOrder } from '../db/orders';
import { createPatientDay, db, type MarkEvent, type PatientDay } from '../db/db';
import { buildOrders, firstWord, isOffTime, liveOrders, orderCellText, orderState, orderTypeOf, ORDER_LATE_MIN, ORDER_TYPES, overdueOrders, validateOrderOp } from './orders';
import { overdueCount, overdueSplit, overdueText } from './compute';
import { buildBoardPatient, skippedOnDay } from './board';
import { countDay } from './audit';
import { buildPrintSheet } from './print';

const DATE = '2026-11-25';
// сутки 25.11 12:00 → 26.11 11:00; клетка 2 = 14:00
const at = (h: number, m = 0) => new Date(2026, 10, 25, h, m);
let seq = 0;
const ev = (rowId: string, op: string, o: Partial<MarkEvent> & { type?: string; note?: string } = {}): MarkEvent => ({
  id: `e${++seq}`, patientDayId: 'd', kind: 'order', rowId, slot: 2, time: at(14).toISOString(), value: null, status: 'done',
  authorInitials: 'АК', createdAt: new Date(2026, 10, 25, 13, 0, seq).toISOString(), deviceId: 'dev',
  order: { op: op as never, ...(o.type ? { type: o.type } : {}), ...(o.note ? { note: o.note } : {}) },
  ...(o.time ? { time: o.time } : {}), ...(o.status ? { status: o.status } : {}), ...(o.reason ? { reason: o.reason } : {}), ...(o.authorInitials ? { authorInitials: o.authorInitials } : {}),
});
const place = (id = 'o1', type = 'reassess') => ev(id, 'place', { type });

describe('разовые назначения: состояния', () => {
  const o = () => buildOrders([place()])[0];
  it('назначено → пора → просрочено по часу клетки (окно клиники не задано)', () => {
    expect(orderState(o(), at(13, 59), null)).toBe('planned');
    expect(orderState(o(), at(14, 0), null)).toBe('due');
    expect(orderState(o(), at(14, 59), null)).toBe('due');
    expect(orderState(o(), at(15, 0), null)).toBe('overdue');
  });
  it('окно клиники ±N минут работает как у назначений', () => {
    expect(orderState(o(), at(13, 40), 30)).toBe('due');
    expect(orderState(o(), at(14, 31), 30)).toBe('overdue');
  });
  it('выполнено / не выполнено / отменено', () => {
    expect(orderState(buildOrders([place(), ev('o1', 'done', { time: at(14, 5).toISOString(), authorInitials: 'ИП' })])[0], at(20), null)).toBe('done');
    expect(orderState(buildOrders([place(), ev('o1', 'notdone', { status: 'skipped', reason: 'спит' })])[0], at(20), null)).toBe('skipped');
    expect(orderState(buildOrders([place(), ev('o1', 'cancel', { status: 'void' })])[0], at(20), null)).toBe('none');
  });
  it('отменённое не показывается и не считается просроченным', () => {
    const list = [place(), ev('o1', 'cancel', { status: 'void' })];
    expect(liveOrders(list)).toHaveLength(0);
    expect(buildOrders(list)[0].status).toBe('cancelled');
    expect(overdueOrders(list, at(20), null)).toHaveLength(0);
  });
  it('после отмены поздние шаги не оживляют назначение', () => {
    const list = [place(), ev('o1', 'cancel', { status: 'void' }), ev('o1', 'done', { time: at(14).toISOString() })];
    expect(buildOrders(list)[0].status).toBe('cancelled');
  });
  it('снятие отметки возвращает назначение в открытое, потом оно снова просрочивается', () => {
    const list = [place(), ev('o1', 'done', { time: at(14, 1).toISOString() }), ev('o1', 'reopen')];
    const v = buildOrders(list)[0];
    expect(v.status).toBe('open'); expect(v.doneAt).toBeUndefined();
    expect(orderState(v, at(16), null)).toBe('overdue');
  });
  it('две независимые цепочки и порядок по назначенному времени', () => {
    const l = [place('b'), { ...ev('b', 'x'), order: { op: 'place' as const, type: 'labs' }, id: 'zz' }, ev('a', 'place', { type: 'labs', time: at(13, 20).toISOString() })];
    const v = buildOrders(l);
    expect(v.map(x => x.id)).toEqual(['a', 'b']);
  });
  it('цепочка без назначения (потерянный шаг) игнорируется', () => {
    expect(buildOrders([ev('x', 'done')])).toEqual([]);
  });
  it('обычные события не принимаются за назначения', () => {
    expect(buildOrders([{ ...place(), kind: 'rx' } as MarkEvent])).toEqual([]);
  });
});

describe('разовые назначения: клетка', () => {
  it(`порог ${ORDER_LATE_MIN} минут: ровно 15 — обычная клетка, 16 — со временем`, () => {
    const mk = (m: number) => buildOrders([place(), ev('o1', 'done', { time: at(14, m).toISOString(), authorInitials: 'ИП' })])[0];
    expect(isOffTime(mk(15))).toBe(false);
    expect(isOffTime(mk(16))).toBe(true);
    expect(orderCellText(mk(15), 'done')).toEqual({ main: 'ИП' });
    expect(orderCellText(mk(0), 'done')).toEqual({ main: 'ИП' });
  });
  it('больше 15 минут: две строки «14:40 АК» и «назн. 14:00»', () => {
    const v = buildOrders([place(), ev('o1', 'done', { time: at(14, 40).toISOString(), authorInitials: 'АК' })])[0];
    expect(orderCellText(v, 'done')).toEqual({ main: '14:40 АК', note: 'назн. 14:00' });
  });
  it('раньше назначенного больше чем на 15 минут — тоже показывается', () => {
    const v = buildOrders([place(), ev('o1', 'done', { time: at(13, 40).toISOString(), authorInitials: 'АК' })])[0];
    expect(orderCellText(v, 'done').note).toBe('назн. 14:00');
  });
  it('не выполнено: в клетке одно слово причины — последнее', () => {
    expect(firstWord('нет доступа к вене')).toBe('вене');
    expect(firstWord('пациент на КТ')).toBe('КТ');
    const sk = buildOrders([place(), ev('o1', 'notdone', { status: 'skipped', reason: 'нет доступа к вене' })])[0];
    expect(orderCellText(sk, 'skipped')).toEqual({ main: 'Переоц.', sub: 'вене' });
    expect(firstWord('нет вены.')).toBe('вены');
    expect(firstWord('')).toBe('');
    expect(firstWord(undefined)).toBe('');
  });
  it('назначено/пора/просрочено: короткое слово и инициалы врача; не выполнено: слово и причина', () => {
    const v = buildOrders([place('o1', 'labs')])[0];
    expect(orderCellText(v, 'planned')).toEqual({ main: 'Анализ', sub: 'АК' });
    expect(orderCellText(v, 'overdue')).toEqual({ main: 'Анализ', sub: 'АК' });
    const s = buildOrders([place(), ev('o1', 'notdone', { status: 'skipped', reason: 'спит' })])[0];
    expect(orderCellText(s, 'skipped')).toEqual({ main: 'Переоц.', sub: 'спит' });
  });
  it('список типов: переоценка и анализы; неизвестный тип не ломает вывод', () => {
    expect(ORDER_TYPES.map(t => t.id)).toEqual(['reassess', 'labs']);
    expect(orderTypeOf('новый').label).toBe('новый');
  });
});

describe('разовые назначения: проверка ввода', () => {
  it('«не выполнено» только с причиной', () => {
    expect(validateOrderOp({ op: 'notdone', authorInitials: 'АК', reason: '' })).toBe('Укажите причину');
    expect(validateOrderOp({ op: 'notdone', authorInitials: 'АК', reason: '   ' })).toBe('Укажите причину');
    expect(validateOrderOp({ op: 'notdone', authorInitials: 'АК', reason: 'спит' })).toBe('');
  });
  it('нужны инициалы, тип и время ЧЧ:ММ', () => {
    expect(validateOrderOp({ op: 'done', authorInitials: '' })).toBe('Выберите инициалы');
    expect(validateOrderOp({ op: 'place', authorInitials: 'АК' })).toBe('Выберите, что назначить');
    expect(validateOrderOp({ op: 'done', authorInitials: 'АК', time: '25:00' })).toBe('Время в формате ЧЧ:ММ');
  });
});

describe('разовые назначения: запись в базу', () => {
  const fresh = async (): Promise<PatientDay> => createPatientDay({ code: 'Р-' + (++seq), name: 'Тест', species: 'собака' }, DATE, {});
  const list = (d: PatientDay) => db.events.where('patientDayId').equals(d.id).toArray();
  const view = async (d: PatientDay) => buildOrders(await list(d))[0];

  it('назначить → выполнить: кто назначил/когда, кто выполнил/фактическое время', async () => {
    const d = await fresh();
    await placeOrder(d, { slot: 2, type: 'labs', note: 'газы крови', by: 'АК' });
    let o = await view(d);
    expect(o).toMatchObject({ type: 'labs', slot: 2, note: 'газы крови', orderedBy: 'АК', status: 'open' });
    expect(o.plannedAt.getHours()).toBe(14);
    expect(Math.abs(o.orderedAt.getTime() - Date.now())).toBeLessThan(5000);
    await completeOrder(d, o, { time: '14:40', by: 'ИП' });
    o = await view(d);
    expect(o).toMatchObject({ status: 'done', doneBy: 'ИП' });
    expect(o.doneAt!.getHours()).toBe(14); expect(o.doneAt!.getMinutes()).toBe(40);
    expect(o.orderedBy).toBe('АК');
  });
  it('назначение на минуты внутри часа клетки; вне часа — ошибка', async () => {
    const d = await fresh();
    await placeOrder(d, { slot: 2, type: 'reassess', time: '14:30', by: 'АК' });
    expect((await view(d)).plannedAt.getMinutes()).toBe(30);
    await expect(placeOrder(d, { slot: 2, type: 'reassess', time: '15:10', by: 'АК' })).rejects.toThrow('внутри часа');
    expect(await list(d)).toHaveLength(1);
  });
  it('«не выполнено» без причины не записывается, с причиной — записывается', async () => {
    const d = await fresh();
    await placeOrder(d, { slot: 3, type: 'reassess', by: 'АК' });
    const o = await view(d);
    await expect(skipOrder(d, o, { reason: ' ', by: 'ИП' })).rejects.toThrow('причину');
    expect(await list(d)).toHaveLength(1);
    await skipOrder(d, o, { reason: 'пациент на КТ', by: 'ИП' });
    expect(await view(d)).toMatchObject({ status: 'skipped', reason: 'пациент на КТ', closedBy: 'ИП' });
  });
  it('без инициалов ничего не пишется', async () => {
    const d = await fresh();
    await expect(placeOrder(d, { slot: 2, type: 'labs', by: '' })).rejects.toThrow('инициалы');
    expect(await list(d)).toHaveLength(0);
  });
  it('отмена: запись остаётся, в журнале правок — кто, что и когда', async () => {
    const d = await fresh();
    await placeOrder(d, { slot: 2, type: 'labs', by: 'АК' });
    const o = await view(d);
    await cancelOrder(d, o, { by: 'ВР', reason: 'ошибка ввода' });
    const evs = await list(d);
    expect(evs).toHaveLength(2);
    expect(evs.find(e => e.order?.op === 'cancel')).toMatchObject({ status: 'void', authorInitials: 'ВР', reason: 'ошибка ввода' });
    const logs = await db.edits.where('patientDayId').equals(d.id).toArray();
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatchObject({ entity: 'разовое назначение', entityId: o.id, field: 'отмена', newValue: 'отменено', authorInitials: 'ВР', reason: 'ошибка ввода' });
    expect(logs[0].oldValue).toContain('Анализы');
    expect(logs[0].oldValue).toContain('назначил АК');
    expect(logs[0].at).toBeTruthy();
    expect((await view(d)).status).toBe('cancelled');
  });
  it('отменить закрытое нельзя — сначала снять отметку (это тоже в журнале)', async () => {
    const d = await fresh();
    await placeOrder(d, { slot: 2, type: 'reassess', by: 'АК' });
    let o = await view(d);
    await completeOrder(d, o, { time: '14:05', by: 'ИП' });
    o = await view(d);
    await expect(cancelOrder(d, o, { by: 'АК' })).rejects.toThrow();
    await expect(completeOrder(d, o, { time: '14:10', by: 'ИП' })).rejects.toThrow();
    await reopenOrder(d, o, { by: 'АК' });
    expect((await view(d)).status).toBe('open');
    const logs = await db.edits.where('patientDayId').equals(d.id).toArray();
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatchObject({ field: 'отметка', newValue: 'снята', authorInitials: 'АК' });
    expect(logs[0].oldValue).toContain('выполнено 14:05');
  });
  it('закрытая исходом карта не принимает назначения', async () => {
    const d = await fresh();
    await db.days.update(d.id, { closedAt: new Date().toISOString() });
    await expect(placeOrder({ ...d, closedAt: new Date().toISOString() }, { slot: 2, type: 'labs', by: 'АК' })).rejects.toThrow('закрыта');
  });
  it('новые записи попадают в таблицу events — её синхронизирует существующий механизм', async () => {
    const d = await fresh();
    const e = await placeOrder(d, { slot: 2, type: 'labs', by: 'АК' });
    const row = (await db.events.get(e.id))!;
    expect(row.updatedAt).toBeTruthy();
    expect(row).toMatchObject({ kind: 'order', order: { op: 'place', type: 'labs' } });
  });
});

describe('разовые назначения: счётчики, доска, проверка данных', () => {
  const day = { ...({} as PatientDay), id: 'd', patientId: 'p', date: DATE, rowFreq: {}, closedAt: undefined } as PatientDay;
  it('просроченное разовое входит в общий счётчик и в «⏱ N просрочено»', () => {
    const l = [place()];
    expect(overdueCount(day, [], l, at(13), null)).toBe(0);
    expect(overdueCount(day, [], l, at(15, 5), null)).toBe(1);
    expect(overdueSplit(day, [], l, at(15, 5), null)).toEqual({ rx: 0, mon: 0, ord: 1 });
    expect(overdueText({ rx: 1, mon: 0, ord: 2 })).toBe('1 назначение · 2 разовых');
    expect(overdueText({ rx: 0, mon: 0, ord: 1 })).toBe('1 разовое');
  });
  it('без разовых форма счётчика прежняя', () => {
    expect(overdueSplit(day, [], [], at(15), null)).toEqual({ rx: 0, mon: 0 });
  });
  it('выполненное и отменённое в просрочку не попадают', () => {
    expect(overdueCount(day, [], [place(), ev('o1', 'done', { time: at(14, 5).toISOString() })], at(20), null)).toBe(0);
    expect(overdueCount(day, [], [place(), ev('o1', 'cancel', { status: 'void' })], at(20), null)).toBe(0);
  });
  it('доска: просрочка и «не выполнено» видны', () => {
    const p = { id: 'p', code: '', name: 'Тест', species: 'собака', createdAt: '', deviceId: '' };
    const b = buildBoardPatient({ patient: p, day, rxs: [], events: [place(), place('o2', 'labs'), ev('o2', 'notdone', { status: 'skipped', reason: 'спит' })], now: at(16), today: DATE, defaultWindow: null });
    expect(b.overdue).toBe(1);
    expect(b.overdueList).toEqual([{ label: 'Переоценка', time: '14:00' }]);
    expect(b.skipped).toEqual([{ label: 'Анализы', time: '14:00', author: 'АК' }]);
  });
  it('в счётчике записей листа цепочка — одно назначение, отменённое не считается', () => {
    const l = [place(), ev('o1', 'done', { time: at(14).toISOString() }), place('o2'), ev('o2', 'cancel', { status: 'void' })];
    expect(countDay(day, l, [], []).events).toBe(1);
  });
});

describe('разовые назначения: PDF', () => {
  const d = { id: 'd', patientId: 'p', date: DATE, hospitalDay: '1', doctor: '', problems: '', status: '', attention: '', catheter: { type: '', size: '', placedOn: '' }, rowFreq: {}, infusion: { solution: '', rate: '', additives: '' }, diet: { diet: '', dailyVolume: '', feedings: '', portion: '', percentRer: '', water: '' }, createdAt: '', deviceId: '' } as PatientDay;
  const sheet = (events: MarkEvent[], now: Date) => buildPrintSheet({ day: d, patient: undefined, rxs: [], events, infEvents: [], outcome: null, now, generatedAt: now, defaultWindow: null });
  const row = (m: ReturnType<typeof sheet>, type: string) => m.gridRows.find(r => r.id === `ord-${type}`);

  it('без разовых назначений в печати нет ни раздела, ни строк', () => {
    const m = sheet([], at(20));
    expect(m.gridRows.some(r => r.kind === 'order' || r.id === 'sec-ord')).toBe(false);
  });
  it('назначено печатается пунктиром (ord-open), «пора» — жирной рамкой, просроченное — жирной рамкой с «!»', () => {
    const open = row(sheet([place()], at(13)), 'reassess')!;
    expect(open.cells[2]).toMatchObject({ kind: 'ord-open', text: 'Переоц.', sub: 'АК', bang: false });
    const due = row(sheet([place()], at(14, 30)), 'reassess')!;
    expect(due.cells[2].kind).toBe('ord-due');
    const late = row(sheet([place()], at(16)), 'reassess')!;
    expect(late.cells[2]).toMatchObject({ kind: 'ord-overdue', bang: true });
  });
  it('выполненное — обычная клетка; больше 15 минут — со временем и «назначено»', () => {
    const ok = row(sheet([place(), ev('o1', 'done', { time: at(14, 10).toISOString(), authorInitials: 'ИП' })], at(20)), 'reassess')!;
    expect(ok.cells[2]).toMatchObject({ kind: 'ord-done', text: 'ИП' });
    expect(ok.cells[2].note).toBeUndefined();
    const off = row(sheet([place(), ev('o1', 'done', { time: at(14, 40).toISOString(), authorInitials: 'АК' })], at(20)), 'reassess')!;
    expect(off.cells[2]).toMatchObject({ kind: 'ord-done', text: '14:40 АК', note: 'назн. 14:00' });
  });
  it('не выполнено — с причиной; длинная причина целиком уходит в заметки листа', () => {
    const m = sheet([place(), ev('o1', 'notdone', { status: 'skipped', reason: 'пациент на дополнительном обследовании' })], at(20));
    const c = row(m, 'reassess')!.cells[2];
    expect(c.kind).toBe('ord-skipped');
    expect(c.sub).toBe('обследовании');
    expect(m.notes.some(n => n.text.includes('пациент на дополнительном обследовании'))).toBe(true);
  });
  it('отменённое в печать не попадает', () => {
    const m = sheet([place(), ev('o1', 'cancel', { status: 'void' })], at(20));
    expect(m.gridRows.some(r => r.kind === 'order')).toBe(false);
  });
});
