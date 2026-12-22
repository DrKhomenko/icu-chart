import { describe, expect, it } from 'vitest';
import { isPlannedPatient, normalizePhoneHref, patientAdmissionStatus } from './patientMeta';
import { hasParsedFields, parsePatientCard } from './patientCardOcr';
import { buildBoardPatient, sortBoard } from './board';
import type { Patient, PatientDay, Prescription } from '../db/db';

describe('normalizePhoneHref', () => {
  it('нормализует российские номера с 8, +7, 7 и 10-значные с 9', () => {
    expect(normalizePhoneHref('+7 (978) 123-45-67')).toBe('tel:+79781234567');
    expect(normalizePhoneHref('8 978 123-45-67')).toBe('tel:+79781234567');
    expect(normalizePhoneHref('79781234567')).toBe('tel:+79781234567');
    expect(normalizePhoneHref('978 123 45 67')).toBe('tel:+79781234567');
  });

  it('сохраняет международные и короткие местные номера, отбрасывает мусор', () => {
    expect(normalizePhoneHref('+380 50 123 45 67')).toBe('tel:+380501234567');
    expect(normalizePhoneHref('55-12-34')).toBe('tel:551234');
    expect(normalizePhoneHref('')).toBeNull();
    expect(normalizePhoneHref('нет телефона')).toBeNull();
    expect(normalizePhoneHref('1234')).toBeNull();
  });
});

describe('статус «Запланирован»', () => {
  it('обратно совместим со старыми записями без поля status', () => {
    expect(isPlannedPatient(undefined)).toBe(false);
    expect(isPlannedPatient({})).toBe(false);
    expect(patientAdmissionStatus({})).toBe('active');
    expect(isPlannedPatient({ status: 'active' })).toBe(false);
    expect(isPlannedPatient({ status: 'planned' })).toBe(true);
    expect(patientAdmissionStatus({ status: 'planned' })).toBe('planned');
  });

  it('на доске запланированный пациент не даёт ложных просрочек и идёт после активных', () => {
    const baseDay: PatientDay = {
      id: 'd1', patientId: 'p1', date: '2026-12-22', hospitalDay: '1', doctor: 'АК',
      problems: 'плановая операция', status: '', attention: '', severity: '', normGroup: '',
      catheter: { type: '', size: '', placedOn: '' }, rowFreq: {},
      infusion: { solution: '', rate: '', additives: '' },
      diet: { diet: '', dailyVolume: '', feedings: '', portion: '', percentRer: '', water: '' },
      createdAt: '2026-12-22T09:00:00.000Z', deviceId: 'dev1',
    };
    const rx: Prescription = {
      id: 'rx1', patientDayId: 'd1', drug: 'Цефтриаксон', concentration: '', concUnit: '',
      doseMgKg: '', route: 'в/в', frequency: 'q12h', slots: [0, 12], windowMin: 30,
      prescribedBy: 'АК', cancelledAt: null, cancelledBy: '', createdAt: '2026-12-22T09:00:00.000Z', deviceId: 'dev1',
    };
    const plannedPatient: Patient = {
      id: 'p1', code: '001', name: 'Бублик', species: 'собака', status: 'planned',
      createdAt: '2026-12-22T09:00:00.000Z', deviceId: 'dev1',
    };
    const activePatient: Patient = {
      id: 'p2', code: '002', name: 'Мурка', species: 'кошка',
      createdAt: '2026-12-22T09:00:00.000Z', deviceId: 'dev1',
    };
    const now = new Date('2026-12-22T15:00:00+03:00');
    const rowPlanned = buildBoardPatient({ patient: plannedPatient, day: baseDay, rxs: [rx], events: [], now, today: '2026-12-22', defaultWindow: 30 });
    const rowActive = buildBoardPatient({ patient: activePatient, day: { ...baseDay, id: 'd2', patientId: 'p2' }, rxs: [], events: [], now, today: '2026-12-22', defaultWindow: 30 });

    expect(rowPlanned.planned).toBe(true);
    expect(rowPlanned.overdue).toBe(0);
    expect(rowPlanned.overdueList).toEqual([]);
    expect(rowPlanned.soon).toBeNull();

    const sorted = sortBoard([rowPlanned, rowActive]);
    expect(sorted.map(r => r.patientId)).toEqual(['p2', 'p1']);
  });
});

describe('parsePatientCard (фото-OCR / Live Text карточки E-note)', () => {
  it('разбирает полную русскоязычную карточку с явными метками и высокой уверенностью', () => {
    const text = [
      'Карта № 48219',
      'Кличка: Тестовый Барсик',
      'Вид: Кот',
      'Порода: Метис',
      'Дата рождения: 15.04.2022',
      'Владелец: Тестов Иван Иванович',
      'Телефон: +7 (978) 000-11-22',
      'Примечание: любит сухой корм',
    ].join('\n');

    const d = parsePatientCard(text);
    expect(hasParsedFields(d)).toBe(true);
    expect(d.code).toEqual({ value: '48219', confidence: 'high' });
    expect(d.name).toEqual({ value: 'Тестовый Барсик', confidence: 'high' });
    expect(d.species).toEqual({ value: 'кошка', confidence: 'high' });
    expect(d.breed).toEqual({ value: 'Метис', confidence: 'high' });
    expect(d.age?.value.birthDate).toBe('2022-04-15');
    expect(d.age?.confidence).toBe('high');
    expect(d.ownerName).toEqual({ value: 'Тестов Иван Иванович', confidence: 'high' });
    expect(d.ownerPhone).toEqual({ value: '+7 (978) 000-11-22', confidence: 'high' });
    expect(d.unrecognizedLines).toEqual(['Примечание: любит сухой корм']);
  });

  it('разбирает строку с несколькими полями, относительный возраст и телефон в строке владельца', () => {
    const text = [
      'Кличка: Рекс, вид: собака; порода: лабрадор',
      'Возраст: 3 года 6 мес.',
      'Владелец: Примерная Анна Сергеевна тел. 8 978 000-22-33',
    ].join('\n');

    const d = parsePatientCard(text);
    expect(d.name?.value).toBe('Рекс');
    expect(d.species?.value).toBe('собака');
    expect(d.breed?.value).toBe('лабрадор');
    expect(d.age?.value).toEqual({ ageYears: '3', ageMonths: '6', raw: '3 года 6 мес.' });
    expect(d.ownerName?.value).toBe('Примерная Анна Сергеевна');
    expect(d.ownerPhone?.value).toBe('8 978 000-22-33');
  });

  it('помечает эвристически найденные без метки поля как low confidence и не теряет нераспознанное', () => {
    const text = [
      '8 (978) 000-33-44',
      '20.05.2024',
      'Неизвестная строка бланка',
    ].join('\n');

    const d = parsePatientCard(text);
    expect(d.ownerPhone).toEqual({ value: '8 (978) 000-33-44', confidence: 'low' });
    expect(d.age).toEqual({ value: { birthDate: '2024-05-20', raw: '20.05.2024' }, confidence: 'low' });
    expect(d.unrecognizedLines).toEqual(['Неизвестная строка бланка']);
  });

  it('на пустом тексте возвращает пустой черновик', () => {
    const d = parsePatientCard('   \n  ');
    expect(hasParsedFields(d)).toBe(false);
    expect(d.unrecognizedLines).toEqual([]);
  });
});
