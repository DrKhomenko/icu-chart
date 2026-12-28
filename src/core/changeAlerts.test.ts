import { describe, expect, it } from 'vitest';
import { changeAlerts, changeBadge } from './changeAlerts';
import type { EditLog, InfEvent, MarkEvent, PatientDay, Prescription } from '../db/db';

const T0 = '2026-12-28T06:00:00.000Z';
const at = (min: number) => new Date(Date.parse(T0) + min * 60000).toISOString();
const now = new Date(at(120));
const day = { id: 'd1', patientId: 'p1', createdAt: T0 } as PatientDay;
const rx = (o: Partial<Prescription>): Prescription => ({ id: 'r1', patientDayId: 'd1', drug: 'Цефтриаксон', concentration: '', concUnit: 'мг/мл', doseMgKg: '25', doseUnit: 'мг/кг', route: '', frequency: 'BID', slots: [], windowMin: null, prescribedBy: 'АХ', createdAt: at(30), deviceId: 'devB', cancelledAt: null, cancelledBy: null, ...o });
const inf = (o: Partial<InfEvent>): InfEvent => ({ id: 'i1', patientId: 'p1', patientDayId: 'd1', infusionId: 'n1', kind: 'start', time: at(30), solution: 'Норадреналин', additives: '', rate: '1,5', rateUnit: 'мл/ч', authorInitials: 'АХ', createdAt: at(30), deviceId: 'devB', ...o });
const ack = (min: number): MarkEvent => ({ id: 'a' + min, patientDayId: 'd1', kind: 'change_ack', rowId: 'change_ack', slot: 0, time: at(min), value: null, status: 'done', authorInitials: 'МК', createdAt: at(min), deviceId: 'devA' });
const edit = (o: Partial<EditLog>): EditLog => ({ id: 'e1', entity: 'назначение', entityId: 'r1', patientDayId: 'd1', field: 'doseMgKg', oldValue: '25', newValue: '30', authorInitials: 'АХ', at: at(40), deviceId: 'devB', ...o });

describe('оповещения об изменениях', () => {
  it('изменение скорости и остановка ИПС', () => {
    const a = changeAlerts(day, [], [], [inf({}), inf({ id: 'i2', kind: 'change', rate: '2,5', time: at(40), createdAt: at(40) }), inf({ id: 'i3', infusionId: 'l1', solution: 'Лидокаин', kind: 'start' }), inf({ id: 'i4', infusionId: 'l1', solution: 'Лидокаин', kind: 'stop', time: at(45), createdAt: at(45) })], [], now);
    const texts = a.map(x => x.text);
    expect(texts.some(t => t.startsWith('ИПС Норадреналин: 1,5 мл/ч → 2,5 мл/ч · АХ · '))).toBe(true);
    expect(texts.some(t => t.startsWith('ИПС Лидокаин: стоп · АХ · '))).toBe(true);
    expect(changeBadge(a)).toBe(`Изменено (${a.length})`);
  });
  it('новое и отменённое назначение', () => {
    const a = changeAlerts(day, [rx({}), rx({ id: 'r2', drug: 'Метоклопрамид', createdAt: T0, cancelledAt: at(50), cancelledBy: 'АХ' })], [], [], [], now);
    expect(a[1].text.startsWith('Назначено: Цефтриаксон · 25 мг/кг · АХ · ')).toBe(true); expect(a[0].text.startsWith('Отменено: Метоклопрамид · АХ · ')).toBe(true);
  });
  it('правка дозы по журналу', () => {
    const a = changeAlerts(day, [rx({ createdAt: T0, doseMgKg: '30' })], [edit({})], [], [], now);
    expect(a).toHaveLength(1);
    expect(a[0].text).toContain('Изменено: Цефтриаксон (25 → 30)');
  });
  it('«Принял» снимает прежние, новое изменение после него снова показывает', () => {
    const infs = [inf({}), inf({ id: 'i2', kind: 'change', rate: '2,5', time: at(40), createdAt: at(40) })];
    expect(changeAlerts(day, [rx({})], [], infs, [ack(60)], now)).toHaveLength(0);
    const later = changeAlerts(day, [rx({})], [], [...infs, inf({ id: 'i5', kind: 'stop', time: at(70), createdAt: at(70) })], [ack(60)], now);
    expect(later.map(x => x.id)).toEqual(['infi5']);
  });
  it('оформление листа в первые минуты и записи старше суток не показываются', () => {
    expect(changeAlerts(day, [rx({ createdAt: at(1) })], [], [inf({ createdAt: at(1), time: at(1) })], [], now)).toHaveLength(0);
    expect(changeAlerts(day, [rx({})], [], [], [], new Date(at(30 + 25 * 60)))).toHaveLength(0);
  });
  it('одна плашка — тип и время', () => {
    const a = changeAlerts(day, [], [], [inf({})], [], now);
    expect(changeBadge(a)).toMatch(/^Изменено · ИПС · \d\d:\d\d$/);
  });
});
