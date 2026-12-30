import { describe, expect, it } from 'vitest';
import { buildInfusions, outsideDayText, overlapsDay, stepVisibleOnDay, validateStep, type DayWindow, type InfEventLike } from './infusion';
import { dayStart, nextDayKey } from './day';

// Условные значения: сутки листа 09.12.2026 12:00 → 10.12.2026 12:00, «сейчас» 10.12.2026 14:20.
const from = dayStart('2026-12-09').getTime(), to = dayStart(nextDayKey('2026-12-09')).getTime();
const win: DayWindow = { fromMs: from, toMs: to, label: '09.12.26 12:00 – 10.12.26 12:00' };
const now = new Date(Date.UTC(2026, 11, 10, 14, 20) - 3 * 3600000).getTime();
const at = (d: number, h: number, m = 0) => new Date(Date.UTC(2026, 11, d, h, m) - 3 * 3600000).toISOString();
const base = { kind: 'start' as const, time: at(10, 14, 20), solution: 'Раствор условный', rate: '12,5', rateUnit: 'мл/ч', authorInitials: 'АК' };

describe('инфузия: запись вне суток открытого листа не пропадает молча', () => {
  it('старт «сейчас» на листе прошлых суток блокируется понятным текстом; без окна — как раньше', () => {
    expect(validateStep(base, null, now, win)).toBe(outsideDayText(win));
    expect(validateStep(base, null, now)).toBeNull();
  });
  it('старт внутри суток и старт до суток (ещё идёт) проходят', () => {
    expect(validateStep({ ...base, time: at(9, 15) }, null, now, win)).toBeNull();
    expect(validateStep({ ...base, time: at(9, 10) }, null, now, win)).toBeNull();
  });
  it('граница: ровно конец суток уже вне листа, минута раньше — внутри', () => {
    expect(stepVisibleOnDay('start', to, win)).toBe(false);
    expect(stepVisibleOnDay('start', to - 60000, win)).toBe(true);
    expect(stepVisibleOnDay('change', to, win)).toBe(false);
  });
  it('остановка: после конца суток видна (полоса идёт до края), до начала суток — нет', () => {
    expect(stepVisibleOnDay('stop', to + 3600000, win)).toBe(true);
    expect(stepVisibleOnDay('stop', from, win)).toBe(false);
    expect(stepVisibleOnDay('stop', from - 3600000, win)).toBe(false);
  });
  it('согласие с отрисовкой: всё, что пропускает проверка, потом видно на листе суток', () => {
    const ev = (kind: 'start' | 'stop', time: string, id: string): InfEventLike => ({ id, infusionId: 'i', kind, time, createdAt: time, solution: kind === 'stop' ? '' : 'Раствор условный', additives: '', rate: kind === 'stop' ? '' : '10', rateUnit: kind === 'stop' ? '' : 'мл/ч', authorInitials: 'АК' });
    const startNow = buildInfusions([ev('start', at(10, 14, 20), 's')])[0];
    expect(overlapsDay(startNow, from, to)).toBe(stepVisibleOnDay('start', startNow.firstMs, win)); // false = раньше терялась
    const startIn = buildInfusions([ev('start', at(9, 15), 's')])[0];
    expect(overlapsDay(startIn, from, to)).toBe(true);
  });
});
