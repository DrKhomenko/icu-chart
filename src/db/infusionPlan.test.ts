import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import { addInfEvent, createPatientDay, db, recordOutcome } from './db';
import { applyScheduledInfusionRate, cancelInfusionRatePlans, scheduleInfusionRate } from './orders';
import { buildInfusions, infusionTotal, validateStep, type InfEventLike } from '../core/infusion';
import { buildOrders, INF_RATE_ORDER_TYPE, infRateMarkerText, liveOrders, overdueOrders } from '../core/orders';
import { buildPrintSheet } from '../core/print';
import { dayStart, slotStart } from '../core/day';

const at = (d: number, h: number, m = 0) => new Date(Date.UTC(2026, 11, d, h, m, 0, 0) - 3 * 3600000).toISOString();
const ev = (id: string, kind: InfEventLike['kind'], time: string, extra: Partial<InfEventLike> = {}): InfEventLike => ({
  id, infusionId: 'inf-1', kind, time, createdAt: time,
  solution: kind === 'pause' || kind === 'stop' ? '' : 'Рингер',
  additives: kind === 'pause' || kind === 'stop' ? '' : 'KCl 10 мл',
  rate: kind === 'pause' || kind === 'stop' ? '' : '10',
  rateUnit: kind === 'pause' || kind === 'stop' ? '' : 'мл/ч',
  authorInitials: 'АК',
  ...extra,
});

describe('ИПС: пауза и возобновление (объём = 0 мл на паузе)', () => {
  const from = dayStart('2026-12-22').getTime();
  const to = from + 24 * 3600000;

  it('пауза даёт 0 мл, возобновление восстанавливает прежнюю скорость и состав', () => {
    const list: InfEventLike[] = [
      ev('e1', 'start', at(22, 12, 0)),
      ev('e2', 'pause', at(22, 13, 0)),
      // resume без явных полей — должен восстановить прежние раствор/добавки/скорость
      ev('e3', 'resume', at(22, 15, 0), { solution: '', additives: '', rate: '', rateUnit: '' }),
    ];
    const [v] = buildInfusions(list);
    expect(v.pausedMs).toBeNull();
    expect(v.pauses).toHaveLength(1);
    expect(v.segments).toHaveLength(2);
    expect(v.segments[1]).toMatchObject({ kind: 'resume', solution: 'Рингер', additives: 'KCl 10 мл', rate: '10', rateUnit: 'мл/ч' });
    // 12:00–13:00 (1 ч) + 15:00–16:00 (1 ч) = 20 мл; 13:00–15:00 (2 ч паузы) = 0 мл
    const tot = infusionTotal(v, from, to, new Date(at(22, 16, 0)).getTime(), null);
    expect(tot.ml).toBe(20);
  });

  it('пока инфузия на паузе, объём не растёт со временем', () => {
    const [v] = buildInfusions([ev('e1', 'start', at(22, 12, 0)), ev('e2', 'pause', at(22, 14, 0))]);
    expect(v.pausedMs).toBe(new Date(at(22, 14, 0)).getTime());
    expect(v.current).toBeNull();
    expect(v.lastRunning?.rate).toBe('10');
    expect(infusionTotal(v, from, to, new Date(at(22, 18, 0)).getTime(), null).ml).toBe(20);
  });

  it('несколько пауз за сутки — каждая даёт 0 мл', () => {
    const [v] = buildInfusions([
      ev('e1', 'start', at(22, 12, 0), { rate: '20' }),
      ev('e2', 'pause', at(22, 13, 0)),
      ev('e3', 'resume', at(22, 14, 0), { rate: '20' }),
      ev('e4', 'pause', at(22, 15, 0)),
      ev('e5', 'resume', at(22, 17, 0), { rate: '20' }),
      ev('e6', 'stop', at(22, 18, 0)),
    ]);
    expect(v.pauses).toHaveLength(2);
    // 12–13 (1ч) + 14–15 (1ч) + 17–18 (1ч) = 3ч * 20 мл/ч = 60 мл
    expect(infusionTotal(v, from, to, new Date(at(22, 20, 0)).getTime(), null).ml).toBe(60);
  });

  it('проверка шагов: нельзя поставить на паузу дважды или возобновить без паузы, можно остановить на паузе', () => {
    const [running] = buildInfusions([ev('e1', 'start', at(22, 12, 0))]);
    const [paused] = buildInfusions([ev('e1', 'start', at(22, 12, 0)), ev('e2', 'pause', at(22, 13, 0))]);
    const now = new Date(at(22, 14, 0)).getTime();
    expect(validateStep({ kind: 'pause', time: at(22, 13, 30), solution: '', rate: '', rateUnit: '', authorInitials: 'АК' }, running, now)).toBeNull();
    expect(validateStep({ kind: 'resume', time: at(22, 13, 30), solution: '', rate: '', rateUnit: '', authorInitials: 'АК' }, running, now)).not.toBeNull();
    expect(validateStep({ kind: 'pause', time: at(22, 13, 30), solution: '', rate: '', rateUnit: '', authorInitials: 'АК' }, paused, now)).not.toBeNull();
    expect(validateStep({ kind: 'resume', time: at(22, 13, 30), solution: '', rate: '', rateUnit: '', authorInitials: 'АК' }, paused, now)).toBeNull();
    expect(validateStep({ kind: 'stop', time: at(22, 13, 30), solution: '', rate: '', rateUnit: '', authorInitials: 'АК' }, paused, now)).toBeNull();
  });

  it('исход пациента автоматически останавливает инфузию на паузе', async () => {
    const day = await createPatientDay({ code: 'И-П1', name: 'Барсик', species: 'кошка' }, '2026-12-21', {});
    await addInfEvent({ patientId: day.patientId, patientDayId: day.id, infusionId: 'inf-p', kind: 'start', time: at(21, 12, 0), solution: 'NaCl 0,9%', additives: '', rate: '12', rateUnit: 'мл/ч', authorInitials: 'АК' });
    await addInfEvent({ patientId: day.patientId, patientDayId: day.id, infusionId: 'inf-p', kind: 'pause', time: at(21, 13, 0), solution: '', additives: '', rate: '', rateUnit: '', authorInitials: 'АК' });
    await recordOutcome(day.patientId, day.id, { kind: 'discharged', time: at(21, 14, 0), doctor: 'АК', authorInitials: 'АК', ownerConsent: false });
    const [v] = buildInfusions(await db.infEvents.where('patientId').equals(day.patientId).toArray());
    expect(v.stoppedMs).not.toBeNull();
    expect(v.pausedMs).toBeNull();
  });
});

describe('ИПС: плановая смена скорости (маркер, напоминание/просрочка, применение, идемпотентность)', () => {
  it('создаёт напоминание в events, идемпотентно на один час, просрочка видна, применение меняет скорость и закрывает push', async () => {
    const day = await createPatientDay({ code: 'И-С1', name: 'Муся', species: 'кошка' }, '2026-12-22', {});
    await addInfEvent({ patientId: day.patientId, patientDayId: day.id, infusionId: 'inf-s', kind: 'start', time: slotStart(day.date, 0).toISOString(), solution: 'Стерофундин', additives: 'KCl', rate: '10', rateUnit: 'мл/ч', authorInitials: 'АК' });

    const first = await scheduleInfusionRate(day, { infusionId: 'inf-s', solution: 'Стерофундин', slot: 4, rate: '25', rateUnit: 'мл/ч', by: 'АК' });
    expect(first).not.toBeNull();
    // Повторное планирование той же скорости в тот же час — идемпотентно (без дубля)
    const dup = await scheduleInfusionRate(day, { infusionId: 'inf-s', solution: 'Стерофундин', slot: 4, rate: '25', rateUnit: 'мл/ч', by: 'АК' });
    expect(dup).toBeNull();

    let evs = await db.events.where('patientDayId').equals(day.id).toArray();
    let open = liveOrders(evs).filter(o => o.type === INF_RATE_ORDER_TYPE && o.status === 'open');
    expect(open).toHaveLength(1);
    expect(infRateMarkerText(open[0])).toBe('→ 25 мл/ч');

    // Другая скорость на тот же час — отменяет прежний план и ставит новый
    await scheduleInfusionRate(day, { infusionId: 'inf-s', solution: 'Стерофундин', slot: 4, rate: '30', rateUnit: 'мл/ч', by: 'АК' });
    evs = await db.events.where('patientDayId').equals(day.id).toArray();
    expect(buildOrders(evs).map(o => o.status).sort()).toEqual(['cancelled', 'open']);
    open = liveOrders(evs).filter(o => o.type === INF_RATE_ORDER_TYPE && o.status === 'open');
    expect(open).toHaveLength(1);
    expect(infRateMarkerText(open[0])).toBe('→ 30 мл/ч');

    // Через час после слота 4 — попадает в overdueOrders (для push и ленты просрочек)
    const late = new Date(slotStart(day.date, 5).getTime() + 60000);
    expect(overdueOrders(evs, late, null).some(o => o.id === open[0].id)).toBe(true);

    // Печать: плановая смена скорости не дублируется в «Разовые назначения», но видна в строке инфузии
    const patient = await db.patients.get(day.patientId);
    const infEvs = await db.infEvents.where('patientId').equals(day.patientId).toArray();
    const sheet = buildPrintSheet({ day, patient, rxs: [], events: evs, infEvents: infEvs, outcome: null, now: slotStart(day.date, 2), generatedAt: slotStart(day.date, 2), defaultWindow: null });
    expect(sheet.gridRows.some(r => r.id === `ord-${INF_RATE_ORDER_TYPE}`)).toBe(false);
    expect(sheet.infusions[0].detail).toContain('→ 30 мл/ч');

    // Применение плановой скорости
    const [view] = buildInfusions(infEvs);
    const appliedAt = slotStart(day.date, 4);
    expect(await applyScheduledInfusionRate(day, open[0], view, { time: appliedAt, by: 'АК' })).toBe(true);

    evs = await db.events.where('patientDayId').equals(day.id).toArray();
    const updatedOrder = buildOrders(evs).find(o => o.id === open[0].id)!;
    expect(updatedOrder.status).toBe('done');
    expect(overdueOrders(evs, late, null)).toHaveLength(0);

    // Идемпотентность повторного применения
    expect(await applyScheduledInfusionRate(day, updatedOrder, view, { time: appliedAt, by: 'АК' })).toBe(false);

    const [afterView] = buildInfusions(await db.infEvents.where('patientId').equals(day.patientId).toArray());
    expect(afterView.segments).toHaveLength(2);
    expect(afterView.current).toMatchObject({ rate: '30', rateUnit: 'мл/ч', solution: 'Стерофундин', additives: 'KCl' });
  });

  it('остановка инфузии отменяет открытые плановые смены скорости', async () => {
    const day = await createPatientDay({ code: 'И-С2', name: 'Рекс', species: 'собака' }, '2026-12-22', {});
    await scheduleInfusionRate(day, { infusionId: 'inf-stop', solution: 'NaCl', slot: 6, rate: '40', rateUnit: 'мл/ч', by: 'АК' });
    await cancelInfusionRatePlans(day, 'inf-stop', 'АК');
    const evs = await db.events.where('patientDayId').equals(day.id).toArray();
    expect(liveOrders(evs)).toHaveLength(0);
  });
});
