import { describe, expect, it } from 'vitest';
import type { MarkEvent, Patient, PatientDay, Prescription } from '../db/db';
import { buildBoardPatient, lastPain, overduePhrase, ownerKeysInBoard, sortBoard, soonRx } from './board';

const ISO = '2026-12-01T12:00:00+03:00';
// 13:30 — слот 13:00 уже идёт, 14:00 ещё в окне 2 ч, 16:00 уже нет.
const NOW = new Date('2026-12-01T13:30:00+03:00');
const TODAY = '2026-12-01';

function day(over: Partial<PatientDay> = {}): PatientDay {
  return {
    id: 'd1', patientId: 'p1', date: TODAY, hospitalDay: '2', doctor: 'Иванова',
    problems: 'гастроэнтерит', status: 'ИТ', attention: '',
    severity: 'red', catheter: { type: '', size: '', placedOn: '' }, rowFreq: {},
    infusion: { solution: '', rate: '', additives: '' },
    diet: { diet: '', dailyVolume: '', feedings: '', portion: '', percentRer: '', water: '' },
    createdAt: ISO, deviceId: 't', ...over,
  };
}
function patient(over: Partial<Patient> = {}): Patient {
  return { id: 'p1', code: 'С-1', name: 'Бакс', species: 'собака', createdAt: ISO, deviceId: 't', ...over };
}
function rx(id: string, drug: string, slots: number[], over: Partial<Prescription> = {}): Prescription {
  return {
    id, patientDayId: 'd1', drug, concentration: '10', concUnit: 'мг/мл', doseMgKg: '1',
    route: 'в/в', frequency: 'SID', freqKind: 'timed', slots, windowMin: 60, prescribedBy: 'АК',
    createdAt: ISO, deviceId: 't', cancelledAt: null, cancelledBy: null, ...over,
  };
}
function ev(over: Partial<MarkEvent> & Pick<MarkEvent, 'kind' | 'rowId' | 'slot'>): MarkEvent {
  return {
    id: over.id ?? `e-${over.kind}-${over.rowId}`, patientDayId: 'd1', time: TODAY + 'T13:00:00+03:00',
    value: null, status: 'done', authorInitials: 'АК', createdAt: ISO, deviceId: 't', ...over,
  };
}

describe('доска отделения и передача смены', () => {
  it('сортирует по срочности: просрочки, затем тяжесть', () => {
    const a = buildBoardPatient({
      patient: patient({ id: 'pa', name: 'Альфа' }),
      day: day({ id: 'da', patientId: 'pa', severity: 'green' }),
      rxs: [rx('r1', 'Омепразол', [0])], // 12:00, при 13:30 и окне 60 мин — просрочено
      events: [], now: NOW, today: TODAY, defaultWindow: 60,
    });
    const b = buildBoardPatient({
      patient: patient({ id: 'pb', name: 'Бета' }),
      day: day({ id: 'db', patientId: 'pb', severity: 'red' }),
      rxs: [], events: [], now: NOW, today: TODAY, defaultWindow: 60,
    });
    expect(a.overdue).toBeGreaterThan(0);
    const s = sortBoard([b, a]);
    expect(s[0].name).toBe('Альфа'); // больше просрочек важнее тяжести
    expect(s[0].overdue).toBeGreaterThan(s[1].overdue);
  });

  it('ближайшее введение в следующие 2 часа, не просроченное', () => {
    const rxs = [
      rx('past', 'Омепразол', [0]), // 12:00 просрочено
      rx('soon', 'Маропитант', [2]), // 14:00 — через 30 мин
      rx('later', 'Цефтриаксон', [4]), // 16:00 — через 2.5 ч, вне окна
    ];
    const n = soonRx(day(), rxs, [], NOW, 60);
    expect(n?.drug).toBe('Маропитант');
    expect(n?.time).toBe('14:00');
  });

  it('последняя оценка боли — только шкалы боли, не BCS', () => {
    const events: MarkEvent[] = [
      ev({
        kind: 'scale', rowId: 'wsava_bcs_dog_9', slot: 3, time: TODAY + 'T14:00:00+03:00',
        scale: { scaleId: 'wsava_bcs_dog_9', total: 5, totalMax: 9, answers: { bcs: 5 } },
      }),
      ev({
        kind: 'scale', rowId: 'csu_canine_acute_pain', slot: 2, time: TODAY + 'T13:10:00+03:00',
        scale: { scaleId: 'csu_canine_acute_pain', total: 2, totalMax: 4, answers: { behavior: 2, palpation: 2, body_tension: 2 } },
      }),
    ];
    const p = lastPain(events);
    expect(p?.time).toBe('13:10');
    expect(p?.text).toBe('CSU 2/4');
    expect(p?.text).not.toMatch(/упитанн|meaning|идеал/i);
  });

  it('карточка передачи: курс, пропуски, заметка; без данных владельца', () => {
    const course = rx('c1', 'Амоксициллин', [0, 12], {
      courseLen: 5, courseStartDate: '2026-11-30', courseDate: TODAY, courseOriginId: 'c0',
    });
    const row = buildBoardPatient({
      patient: patient(),
      day: day({ handoverNote: 'следить за рвотой' }),
      rxs: [course],
      events: [ev({ kind: 'rx', rowId: 'c1', slot: 0, status: 'skipped', authorInitials: 'ПВ', time: TODAY + 'T12:10:00+03:00' })],
      now: NOW, today: TODAY, defaultWindow: 60,
    });
    expect(row.rxs[0].course).toBe('день 2 из 5');
    expect(row.skipped.some(s => s.label === 'Амоксициллин' && s.author === 'ПВ')).toBe(true);
    expect(row.handoverNote).toBe('следить за рвотой');
    expect(row.ward).toBe('dogs');
    expect(ownerKeysInBoard(row)).toEqual([]);
  });

  it('плашка просрочки называет препарат и время, при нескольких — +N', () => {
    expect(overduePhrase([{ label: 'Омепразол', time: '20:00' }])).toBe('Просрочено: Омепразол 20:00');
    expect(overduePhrase([{ label: 'Омепразол', time: '20:00' }, { label: 'Температура', time: '16:00' }])).toBe('Просрочено: Омепразол 20:00 +1');
  });
});
