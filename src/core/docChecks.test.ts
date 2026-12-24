import { describe, expect, it } from 'vitest';
import {
  dayCloseGaps, dayWeightOk, formatRxGiven, labEventNeedsComment, labItemOutOfRef, latestDayWeightKg,
  requireDayWeight, requireRateUnit, rxDoseAsPrescribed, sexDiagnosisHint, snapshotRxGiven, WEIGHT_REQUIRED_MSG,
} from './docChecks';
import type { MarkEvent, PatientDay, Prescription } from '../db/db';

const rx = (o: Partial<Prescription> = {}): Prescription => ({
  id: 'r1', patientDayId: 'd1', drug: 'Маропитант', concentration: '10', concUnit: 'мг/мл', doseMgKg: '1',
  route: 'в/в', frequency: 'SID', slots: [2], windowMin: null, prescribedBy: 'АК', createdAt: '', deviceId: 't',
  cancelledAt: null, cancelledBy: null, ...o,
});

describe('1. вес перед назначением', () => {
  it('нет веса или 0 кг — сохранить нельзя', () => {
    expect(dayWeightOk(null)).toBe(false);
    expect(dayWeightOk(0)).toBe(false);
    expect(dayWeightOk(-1)).toBe(false);
    expect(requireDayWeight(undefined)).toBe(WEIGHT_REQUIRED_MSG);
    expect(requireDayWeight(4.2)).toBeNull();
  });
  it('последний вес суток: 0 не считается весом, старые отметки читаются', () => {
    expect(latestDayWeightKg([])).toBeNull();
    expect(latestDayWeightKg([{ kind: 'weight', status: 'done', value: '0', createdAt: '2' }])).toBeNull();
    expect(latestDayWeightKg([
      { kind: 'weight', status: 'done', value: '3,5', createdAt: '1' },
      { kind: 'weight', status: 'done', value: '4', createdAt: '2' },
    ])).toBe(4);
  });
});

describe('2. снимок введения', () => {
  it('сохраняет препарат, дозу как в назначении, путь', () => {
    expect(snapshotRxGiven(rx(), { bolusUnit: 'мг/кг' })).toEqual({ drug: 'Маропитант', dose: '1', doseUnit: 'мг/кг', route: 'в/в' });
    expect(rxDoseAsPrescribed(rx({ doseMgKg: '5' }), { bolusUnit: 'мкг/кг' })).toEqual({ dose: '5', doseUnit: 'мкг/кг' });
    expect(formatRxGiven({ drug: 'Маропитант', dose: '1', doseUnit: 'мг/кг', route: 'в/в' }, '14:05')).toBe('Маропитант · 1 мг/кг · в/в · 14:05');
  });
});

describe('3. единица скорости ИПС', () => {
  it('без единицы сохранить нельзя', () => {
    expect(requireRateUnit('')).toMatch(/единиц/);
    expect(requireRateUnit('мл/ч')).toBeNull();
  });
});

describe('4. анализ вне референса', () => {
  it('значение вне референса определяется, без комментария запись помечена', () => {
    expect(labItemOutOfRef({ code: 'GLU', value: '12.7', unit: 'mmol/L', ref: '3.3-6.1', flag: '', error: false, known: true })).toBe(true);
    expect(labItemOutOfRef({ code: 'GLU', value: '5.0', unit: 'mmol/L', ref: '3.3-6.1', flag: '', error: false, known: true })).toBe(false);
    const ev = { status: 'done' as const, labs: [{ analyzer: 'easyra' as const, takenAt: '', items: [{ code: 'GLU', value: '12.7', unit: '', ref: '3.3-6.1', flag: 'H', error: false, known: true }] }] };
    expect(labEventNeedsComment(ev)).toBe(true);
    expect(labEventNeedsComment({ ...ev, labComment: 'контроль через 4 ч' })).toBe(false);
    expect(labEventNeedsComment({ status: 'done', labs: [] })).toBe(false);
  });
});

describe('5. закрытие суток', () => {
  const empty = { diary: '', handoverNote: '', diagnosis: '', problems: '', plan: '', recommendations: '' } as PatientDay;
  it('показывает, чего не хватает; старые сутки без новых полей тоже проверяются', () => {
    expect(dayCloseGaps(empty).map(g => g.id)).toEqual(['diary', 'diagnosis', 'plan', 'recommendations']);
    expect(dayCloseGaps({ ...empty, problems: 'панкреатит' }).map(g => g.id)).toEqual(['diary', 'plan', 'recommendations']);
    expect(dayCloseGaps({ ...empty, problems: 'x', plan: 'инфузия', recommendations: 'контроль' }, [{ text: 'ест' }])).toEqual([]);
  });
});

describe('6. пол и диагноз', () => {
  it('женский + предстательная / семенник; мужской + матка / яичники / пиометра', () => {
    expect(sexDiagnosisHint('female', 'аденома предстательной железы')?.text).toMatch(/женский/);
    expect(sexDiagnosisHint('женский', 'опухоль семенника')?.text).toMatch(/семенник/);
    expect(sexDiagnosisHint('male', 'пиометра')?.text).toMatch(/мужской/);
    expect(sexDiagnosisHint('male', 'новообразование яичников')).toBeTruthy();
    expect(sexDiagnosisHint('female', 'пиометра')).toBeNull();
    expect(sexDiagnosisHint('', 'пиометра')).toBeNull();
    expect(sexDiagnosisHint('male', '')).toBeNull();
  });
});

describe('старые записи без новых полей', () => {
  it('снимок и комментарий необязательны', () => {
    const old = { kind: 'rx', status: 'done' } as MarkEvent;
    expect(old.rxGiven).toBeUndefined();
    expect(labEventNeedsComment({ status: 'done' })).toBe(false);
  });
});
