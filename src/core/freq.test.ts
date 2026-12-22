import { describe, expect, it } from 'vitest';
import { DEFAULT_FREQS, freqByLabel, freqHours, freqMaxSlots, freqSlots, tapHour, type Freq } from './freq';
import { HOURS } from './day';
import { parseReference } from './reference';

const F = (l: string) => freqByLabel(DEFAULT_FREQS, l)!;

describe('кратности', () => {
  it('SID/BID/TID/QID: число введений и равные интервалы от первого часа', () => {
    expect(freqHours(F('SID'), 9)).toEqual([9]);
    expect(freqHours(F('BID'), 8)).toEqual([8, 20]);
    expect(freqHours(F('TID'), 6)).toEqual([6, 14, 22]);
    expect(freqHours(F('QID'), 20)).toEqual([20, 2, 8, 14]);
  });
  it('каждые N часов, переход через полночь и границу суток 12→11', () => {
    expect(freqHours(F('q8h'), 20)).toEqual([20, 4, 12]);
    expect(freqSlots(F('q8h'), 20)).toEqual([0, 8, 16]); // 12:00, 20:00, 04:00
    expect(freqSlots(F('q6h'), 11)).toEqual([HOURS.indexOf(11), HOURS.indexOf(17), HOURS.indexOf(23), HOURS.indexOf(5)].sort((a, b) => a - b));
    expect(freqSlots(F('q1h'), 12)).toHaveLength(24);
    expect(freqSlots(F('q24h'), 3)).toEqual([HOURS.indexOf(3)]);
    expect(freqSlots(F('q48h'), 3)).toEqual([HOURS.indexOf(3)]);
  });
  it('разово — один час; PRN и CRI — без кружков', () => {
    expect(freqSlots(F('Разово'), 15)).toEqual([HOURS.indexOf(15)]);
    expect(freqSlots(F('PRN'), 15)).toEqual([]);
    expect(freqSlots(F('CRI'), 15)).toEqual([]);
    expect(freqSlots(F('BID'), null)).toEqual([]);
  });
  it('фиксированные часы клиники заменяют равные интервалы', () => {
    const bid: Freq = { ...F('BID'), fixedHours: [8, 20] };
    expect(freqHours(bid, 3)).toEqual([8, 20]);
    expect(freqHours(bid, null)).toEqual([8, 20]);
    expect(freqHours({ ...F('BID'), intervalH: 12 }, 7)).toEqual([7, 19]);
  });
  it('без фиксированных часов список поставляется пустым — подстановок нет', () => {
    expect(DEFAULT_FREQS.every(x => x.fixedHours.length === 0)).toBe(true);
  });
  it('кратности в файле справочников: проверка', () => {
    const ok = parseReference(JSON.stringify({ format: 'icu-reference', formatVersion: 1, frequencies: [{ label: 'BID', perDay: 2, fixedHours: [8, 20] }, { label: 'PRN', kind: 'prn' }] }));
    expect(ok.ok).toBe(true);
    expect(ok.data!.frequencies![0]).toMatchObject({ label: 'BID', kind: 'timed', perDay: 2, fixedHours: [8, 20] });
    const bad = (x: object) => parseReference(JSON.stringify({ format: 'icu-reference', formatVersion: 1, frequencies: [x] })).ok;
    expect(bad({ label: 'X' })).toBe(false);
    expect(bad({ label: 'X', perDay: 2, fixedHours: [25] })).toBe(false);
    expect(bad({ label: 'X', kind: 'foo' })).toBe(false);
    expect(bad({ perDay: 2 })).toBe(false);
  });
});

describe('tapHour: согласованность кратности и выбранных часов', () => {
  it('SID / Разово / q24h: касание другого часа заменяет единственный час, а не добавляет второй кружок', () => {
    const r1 = tapHour([], F('SID'), 12);
    expect(r1.slots).toEqual([HOURS.indexOf(12)]);
    const r2 = tapHour(r1.slots, F('SID'), 14);
    expect(r2.slots).toEqual([HOURS.indexOf(14)]);
    expect(r2.firstHour).toBe(14);
    expect(tapHour([HOURS.indexOf(8)], F('Разово'), 20).slots).toEqual([HOURS.indexOf(20)]);
    expect(tapHour([HOURS.indexOf(8)], F('q24h'), 20).slots).toEqual([HOURS.indexOf(20)]);
  });
  it('BID / TID / QID не накапливают лишние кружки; ручная правка в пределах кратности работает', () => {
    const bid1 = tapHour([], F('BID'), 8);
    expect(bid1.slots).toEqual(freqSlots(F('BID'), 8));
    // При 2 выбранных часах касание нового часа переставляет ритм, не делает 3 кружка
    const bidReset = tapHour(bid1.slots, F('BID'), 10);
    expect(bidReset.slots).toHaveLength(2);
    expect(bidReset.slots).toEqual(freqSlots(F('BID'), 10));
    // Снять один час и выбрать другой вручную — остаётся 2 ручных часа
    const bidRemoved = tapHour(bid1.slots, F('BID'), 20);
    expect(bidRemoved.slots).toEqual([HOURS.indexOf(8)]);
    const bidCustom = tapHour(bidRemoved.slots, F('BID'), 22);
    expect(bidCustom.slots).toEqual([HOURS.indexOf(8), HOURS.indexOf(22)].sort((a, b) => a - b));
    expect(freqMaxSlots(F('TID'))).toBe(3);
    expect(freqMaxSlots(F('QID'))).toBe(4);
  });
  it('произвольная кратность без perDay/intervalH допускает свободный выбор часов', () => {
    const manual: Freq = { label: 'Своя', kind: 'timed', perDay: null, intervalH: null, fixedHours: [] };
    expect(freqMaxSlots(manual)).toBeNull();
    const a = tapHour([HOURS.indexOf(12)], manual, 15);
    const b = tapHour(a.slots, manual, 21);
    expect(b.slots).toHaveLength(3);
  });
});
