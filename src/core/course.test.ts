import { describe, expect, it } from 'vitest';
import { DEFAULT_FREQS, freqByLabel, freqSlots } from './freq';
import { HOURS, nextDayKey } from './day';
import {
  COURSE_MAX, courseCopyId, courseCovers, courseCounterText, courseDayIndex, courseLength,
  courseOffset, courseSlotsOnDay, formatWeightKg, isLastCourseDay, isMultiDayCourse,
  originIdOf, parseCourseInput, sameWeight, startDateOf, weightChanged,
} from './course';

const F = (l: string) => freqByLabel(DEFAULT_FREQS, l)!;
const D0 = '2026-11-26';
const D1 = nextDayKey(D0);
const D2 = nextDayKey(D1);
const D3 = nextDayKey(D2);
const D4 = nextDayKey(D3);
const h = (hour: number) => HOURS.indexOf(hour);

describe('поля курса: старые записи и счётчик', () => {
  it('без полей — курс на 1 сутки, счётчика нет, другие сутки не покрывает', () => {
    const rx = {};
    expect(courseLength(rx)).toBe(1);
    expect(isMultiDayCourse(rx)).toBe(false);
    expect(courseDayIndex(rx, D0, D0)).toBe(1);
    expect(courseCovers(rx, D1, D0)).toBe(false);
    expect(courseCounterText(rx, D0, D0)).toBe('');
    expect(originIdOf({ id: 'r1' })).toBe('r1');
    expect(startDateOf({}, D0)).toBe(D0);
  });
  it('3 суток: день 1–3, последние сутки — третий день; 4-й не покрыт', () => {
    const rx = { courseLen: 3, courseStartDate: D0 };
    expect(courseDayIndex(rx, D0, D0)).toBe(1);
    expect(courseDayIndex(rx, D1, D0)).toBe(2);
    expect(courseDayIndex(rx, D2, D0)).toBe(3);
    expect(courseDayIndex(rx, D3, D0)).toBeNull();
    expect(isLastCourseDay(rx, D2, D0)).toBe(true);
    expect(isLastCourseDay(rx, D1, D0)).toBe(false);
    expect(courseCounterText(rx, D1, D0)).toBe('день 2 из 5'.replace('5', '3'));
    expect(courseCounterText(rx, D1, D0)).toBe('день 2 из 3');
  });
  it('до отмены: «день N», без последних суток', () => {
    const rx = { courseUntilCancel: true, courseStartDate: D0 };
    expect(courseLength(rx)).toBe(Infinity);
    expect(courseCounterText(rx, D4, D0)).toBe('день 5');
    expect(isLastCourseDay(rx, D4, D0)).toBe(false);
    expect(courseCovers(rx, '2027-01-01', D0)).toBe(true);
  });
  it('дата раньше начала — вне курса; детерминированный id копии', () => {
    expect(courseOffset(D1, D0)).toBeNull();
    expect(courseCopyId('abc-1', D1)).toBe('c:abc-1:2026-11-27');
    expect(courseCopyId('abc-1', D1)).toBe(courseCopyId('abc-1', D1));
  });
  it('ввод: пресеты, другое число, потолок, «до отмены»', () => {
    expect(parseCourseInput({ preset: 1 })).toEqual({ courseLen: 1 });
    expect(parseCourseInput({ preset: 7 })).toEqual({ courseLen: 7 });
    expect(parseCourseInput({ preset: 'until' })).toEqual({ courseUntilCancel: true });
    expect(parseCourseInput({ preset: 'other', other: '4' })).toEqual({ courseLen: 4 });
    expect(parseCourseInput({ preset: 'other', other: String(COURSE_MAX + 5) }).courseLen).toBe(COURSE_MAX);
    expect(parseCourseInput({ preset: 'other', other: '0' })).toEqual({ courseLen: 1 });
  });
});

describe('сетка часов: BID каждые 12 ч, ритм через границу суток, q48h', () => {
  it('первые сутки BID совпадают с прежним freqSlots; следующие сутки — те же часы (ритм 12 ч)', () => {
    const first = 8;
    expect(courseSlotsOnDay({ freq: F('BID'), startDate: D0, dayDate: D0, firstHour: first }))
      .toEqual(freqSlots(F('BID'), first));
    expect(courseSlotsOnDay({ freq: F('BID'), startDate: D0, dayDate: D1, firstHour: first }))
      .toEqual(freqSlots(F('BID'), first));
    expect(courseSlotsOnDay({ freq: F('BID'), startDate: D0, dayDate: D0, firstHour: first }).map(i => HOURS[i]).sort((a, b) => a - b))
      .toEqual([8, 20]);
  });
  it('q8h: на вторых сутках 12:00 появляется по ритму от первого введения 20:00 (не «обёрнутый» час первых суток)', () => {
    // Первые сутки — как раньше: 12, 20, 04 (тест freq уже фиксирует это).
    expect(courseSlotsOnDay({ freq: F('q8h'), startDate: D0, dayDate: D0, firstHour: 20 }))
      .toEqual(freqSlots(F('q8h'), 20));
    // 20:00 D0, 04:00 D1 (ещё лист D0), 12:00 D1, 20:00 D1, 04:00 D2 (лист D1).
    expect(courseSlotsOnDay({ freq: F('q8h'), startDate: D0, dayDate: D1, firstHour: 20 }))
      .toEqual([h(12), h(20), h(4)].sort((a, b) => a - b));
  });
  it('q48h: введение раз в двое суток, промежуточный лист пустой', () => {
    expect(courseSlotsOnDay({ freq: F('q48h'), startDate: D0, dayDate: D0, firstHour: 3 })).toEqual([h(3)]);
    expect(courseSlotsOnDay({ freq: F('q48h'), startDate: D0, dayDate: D1, firstHour: 3 })).toEqual([]);
    expect(courseSlotsOnDay({ freq: F('q48h'), startDate: D0, dayDate: D2, firstHour: 3 })).toEqual([h(3)]);
    expect(courseSlotsOnDay({ freq: F('q48h'), startDate: D0, dayDate: D3, firstHour: 3 })).toEqual([]);
  });
  it('PRN и CRI — без клеток; разово на следующие сутки — тот же час (интервал 24 ч)', () => {
    expect(courseSlotsOnDay({ freq: F('PRN'), startDate: D0, dayDate: D1, firstHour: 15 })).toEqual([]);
    expect(courseSlotsOnDay({ freq: F('CRI'), startDate: D0, dayDate: D1, firstHour: 15 })).toEqual([]);
    expect(courseSlotsOnDay({ freq: F('Разово'), startDate: D0, dayDate: D0, firstHour: 15 })).toEqual([h(15)]);
    expect(courseSlotsOnDay({ freq: F('Разово'), startDate: D0, dayDate: D1, firstHour: 15 })).toEqual([h(15)]);
  });
  it('ручные часы повторяются каждые сутки; на первых сутках можно взять уже сохранённые slots', () => {
    const custom = [14, 22];
    expect(courseSlotsOnDay({ freq: F('BID'), startDate: D0, dayDate: D0, firstHour: 8, originSlots: [h(14), h(22)] }))
      .toEqual([h(14), h(22)]);
    expect(courseSlotsOnDay({ freq: F('BID'), startDate: D0, dayDate: D1, firstHour: 8, customHours: custom }))
      .toEqual([h(14), h(22)]);
  });
});

describe('вес: не пересчитываем, только сравниваем', () => {
  it('нет веса на старте или нет веса дня — пометки нет; другой вес — есть; запятая и точка равны', () => {
    expect(weightChanged({}, 12)).toBe(false);
    expect(weightChanged({ weightKgAtStart: '12,5' }, null)).toBe(false);
    expect(weightChanged({ weightKgAtStart: '12,5' }, 12.5)).toBe(false);
    expect(weightChanged({ weightKgAtStart: '12.5' }, 12.5)).toBe(false);
    expect(weightChanged({ weightKgAtStart: '12,5' }, 13)).toBe(true);
    expect(sameWeight('10', 10)).toBe(true);
    expect(formatWeightKg(12.5)).toBe('12,5');
  });
});

describe('защита от лишних часов при переносе курса (Bug A)', () => {
  it('SID с двумя ошибочными customHours не переносит 2 кружка на следующие сутки', () => {
    const next = courseSlotsOnDay({ freq: F('SID'), startDate: D0, dayDate: D1, firstHour: 12, customHours: [12, 14] });
    expect(next).toHaveLength(1);
    expect(next).toEqual([h(12)]);
  });
  it('BID с 3 ошибочными customHours не переносит 3 кружка на следующие сутки', () => {
    const next = courseSlotsOnDay({ freq: F('BID'), startDate: D0, dayDate: D1, firstHour: 8, customHours: [8, 14, 20] });
    expect(next).toHaveLength(2);
    expect(next).toEqual(freqSlots(F('BID'), 8));
  });
});
