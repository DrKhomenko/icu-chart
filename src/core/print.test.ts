import { describe, expect, it } from 'vitest';
import pkg from '../../package.json';
import type { InfEvent, MarkEvent, Outcome, Patient, PatientDay, Prescription } from '../db/db';
import { noteLine, statusNotes } from './statusNotes';
import { MGCS_CAT_FOOTNOTE, scaleById } from './scales';
import {
  buildPrintSheet, compactCellText, dayRangeText, filterEmptyPrintRows, footerLine, formatGeneratedAt, formatMonPrint,
  modelOwnerKeys, MODULE_VERSION, paginatePrintSheet, printScaleDetails, shortMeaningRu,
} from './print';
import { OFF_FORMULARY_LABEL } from './formulary';

const ISO = '2026-11-27T15:00:00+03:00';
const NOW = new Date('2026-11-27T16:00:00+03:00'); // 16:00 — слоты 12–15 уже в прошлом

function day(over: Partial<PatientDay> = {}): PatientDay {
  return {
    id: 'd1', patientId: 'p1', date: '2026-11-27', hospitalDay: '2', doctor: 'Иванова П.',
    problems: 'гастроэнтерит', status: 'ИТ', attention: 'не кормить с вечера',
    severity: 'red', normGroup: 'dog',
    catheter: { type: 'в/в', size: '22G', placedOn: '2026-11-26' },
    rowFreq: { temp: { everyH: 4, fromHour: 12 } },
    infusion: { solution: '', rate: '', additives: '' },
    diet: { diet: 'голод', dailyVolume: '', feedings: '0', portion: '', percentRer: '', water: 'дробно' },
    createdAt: ISO, deviceId: 't', chronic: 'ХБП', allergies: 'пенициллин',
    ...over,
  };
}
function patient(over: Partial<Patient> = {}): Patient {
  return { id: 'p1', code: 'С-101', name: 'Бакс', species: 'собака', createdAt: ISO, deviceId: 't', ...over };
}
function rx(over: Partial<Prescription> = {}): Prescription {
  return {
    id: 'rx1', patientDayId: 'd1', drug: 'Маропитант', concentration: '10', concUnit: 'мг/мл',
    doseMgKg: '1', route: 'в/в', frequency: 'SID', freqKind: 'timed', slots: [2], // 14:00
    windowMin: null, prescribedBy: 'АК', createdAt: ISO, deviceId: 't', cancelledAt: null, cancelledBy: null,
    ...over,
  };
}
function ev(over: Partial<MarkEvent> & Pick<MarkEvent, 'kind' | 'rowId' | 'slot'>): MarkEvent {
  return {
    id: over.id ?? `e-${over.kind}-${over.rowId}-${over.slot}`,
    patientDayId: 'd1', time: '2026-11-27T14:05:00+03:00', value: null, status: 'done',
    authorInitials: 'АК', createdAt: ISO, deviceId: 't', ...over,
  };
}

describe('печатный лист суток', () => {
  it('версия модуля совпадает с package.json', () => {
    expect(MODULE_VERSION).toBe(pkg.version);
  });

  it('сутки в шапке: 27.11 12:00 – 28.11 11:00', () => {
    expect(dayRangeText('2026-11-27')).toBe('27.11 12:00 – 28.11 11:00');
  });

  it('сформировано и колонтитул со стр. N из M', () => {
    expect(formatGeneratedAt(new Date(Date.UTC(2026, 11, 1, 9, 55, 0) - 3 * 3600000))).toBe('01.12.2026 09:55');
    expect(footerLine('01.12.2026 09:55', '0.1.0', 1, 2)).toBe('Сформировано 01.12.2026 09:55 · версия модуля 0.1.0 · стр. 1 из 2');
  });

  it('стрелки вне нормы только из уже записанных flags, свои пороги не вводятся', () => {
    expect(formatMonPrint('38,5', 'temp').text).toBe('38,5');
    expect(formatMonPrint('38,5', 'temp').oor).toBe(false);
    expect(formatMonPrint('40,1', 'temp', { temp: 'up' }).text).toBe('40,1↑');
    expect(formatMonPrint('40,1', 'temp', { temp: 'up' }).oor).toBe(true);
    expect(formatMonPrint({ sys: '80', dia: '40', map: '53', mapManual: false }, 'bp', { sys: 'down' }).text).toBe('80/40↓');
  });

  it('шапка без данных владельца; исход без «согласие владельца», даже если отметка есть', () => {
    const out: Outcome = {
      id: 'o1', patientId: 'p1', patientDayId: 'd1', kind: 'euthanized', time: '2026-11-27T18:00:00+03:00',
      doctor: 'Иванова П.', ownerConsent: true, authorInitials: 'АК', createdAt: ISO, deviceId: 't',
      cancelledRxIds: [], stopEventIds: [],
    };
    const model = buildPrintSheet({
      day: day(), patient: patient(), rxs: [], events: [], infEvents: [], outcome: out,
      now: NOW, generatedAt: NOW, defaultWindow: null,
    });
    expect(modelOwnerKeys(model)).toEqual([]);
    expect(model.outcome).toContain('Эвтаназия');
    expect(model.outcome).toContain('Иванова П.');
    expect(model.outcome.toLowerCase()).not.toMatch(/владел|соглас/);
    expect(model.patientName).toBe('Бакс');
    expect(model.species).toBe('собака');
    expect(model.weightText).toBe('вес не указан');
    expect(model.severity).toBe('Критический');
    expect(model.problems).toBe('гастроэнтерит');
    expect(model.catheter).toContain('в/в');
    expect(model.catheter).toContain('22G');
    expect(model.catheter).not.toMatch(/поставил|замена|новая постановка/);
    const withCath = buildPrintSheet({
      day: day({ catheter: { type: 'в/в', size: '20G', placedOn: '2026-11-26', placement: 'replace', placedBy: 'Иванова' }, handoverNote: 'следить за диурезом' }),
      patient: patient(), rxs: [], events: [], infEvents: [], outcome: null,
      now: NOW, generatedAt: NOW, defaultWindow: null,
    });
    expect(withCath.catheter).toContain('замена');
    expect(withCath.catheter).toContain('поставил Иванова');
    expect(withCath.notes.some(n => n.text?.includes('Комментарий смены') && n.text.includes('диурезом'))).toBe(true);
  });

  it('вес в шапке, курс «день N из M», сделано / пропущено «!» / просрочено «!»', () => {
    const course = rx({
      id: 'rxc', drug: 'Амоксициллин', frequency: 'BID', slots: [0, 12], // 12:00 и 00:00
      courseLen: 5, courseStartDate: '2026-11-26', courseDate: '2026-11-27', courseOriginId: 'rxc0',
    });
    const events: MarkEvent[] = [
      ev({ kind: 'weight', rowId: 'dayWeight', slot: 0, value: '12,5', time: '2026-11-27T12:10:00+03:00' }),
      ev({ kind: 'rx', rowId: 'rxc', slot: 0, status: 'done', authorInitials: 'АК', time: '2026-11-27T12:08:00+03:00' }),
      ev({ kind: 'rx', rowId: 'rxc', slot: 12, status: 'skipped', authorInitials: 'ПВ', reason: 'отказался', time: '2026-11-27T00:10:00+03:00' }),
      ev({ kind: 'mon', rowId: 'temp', slot: 0, value: '38,6', time: '2026-11-27T12:05:00+03:00' }),
    ];
    const model = buildPrintSheet({
      day: day(), patient: patient(), rxs: [course], events, infEvents: [], outcome: null,
      now: NOW, generatedAt: NOW, defaultWindow: null,
    });
    expect(model.weightText).toBe('12,5 кг');
    const row = model.gridRows.find(r => r.id === 'rx-rxc')!;
    expect(row.sub).toContain('день 2 из 5');
    expect(row.cells[0].kind).toBe('done');
    expect(row.cells[0].text).toBe('АК');
    expect(row.cells[0].sub).toBe('12:08');
    expect(row.cells[0].bang).toBe(false);
    expect(row.cells[12].kind).toBe('skipped');
    expect(row.cells[12].bang).toBe(true);
    // temp every 4h from 12: planned 0,4,8,12,16,20 — slot 4 = 16:00 is NOW exactly? 16:00 is slot 4.
    // NOW is 16:00, slot 0 done, slot 4 starts now — may be due not overdue. slot? 4 hours: 12,16,20,0,4,8.
    // Wait everyH 4 fromHour 12 → slots 0,4,8,12,16,20. NOW=16:00 is start of slot 4 (16:00).
    // Slot 0 is done. Nothing overdue in the past empty? There is no past empty planned if only slot 0 is past...
    // 12:00 done. Next is 16:00 = now, not overdue yet typically (due at start).
    // Add an overdue: mon slot would have been  ? Let's use a SID rx at 14:00 (slot 2) with no mark — NOW is 16:00, overdue.
    const late = rx({ id: 'rxl', drug: 'Омепразол', slots: [2] });
    const model2 = buildPrintSheet({
      day: day(), patient: patient(), rxs: [late], events: [], infEvents: [], outcome: null,
      now: NOW, generatedAt: NOW, defaultWindow: 60,
    });
    const r = model2.gridRows.find(x => x.id === 'rx-rxl')!;
    expect(r.cells[2].kind).toBe('overdue');
    expect(r.cells[2].bang).toBe(true);
    expect(r.cells[3].bang).toBe(false);
  });

  it('шкалы: meaning_ru, без threshold_note_ru/caveats_ru; сноска mGCS только у кошки', () => {
    const mgcs = scaleById('modified_glasgow_coma_scale')!;
    const answers = { motor: 6, verbal: 5, eye: 4 };
    const evScale = (species: 'собака' | 'кошка', id: string): MarkEvent => ev({
      id, kind: 'scale', rowId: 'modified_glasgow_coma_scale', slot: 4,
      time: '2026-11-27T14:00:00+03:00', value: 'ignored',
      scale: { scaleId: 'modified_glasgow_coma_scale', total: 15, totalMax: 18, answers },
    });
    const dog = buildPrintSheet({
      day: day(), patient: patient({ species: 'собака' }), rxs: [], events: [evScale('собака', 's1')],
      infEvents: [], outcome: null, now: NOW, generatedAt: NOW, defaultWindow: null,
    });
    const cat = buildPrintSheet({
      day: day(), patient: patient({ species: 'кошка', name: 'Мурка' }), rxs: [], events: [evScale('кошка', 's2')],
      infEvents: [], outcome: null, now: NOW, generatedAt: NOW, defaultWindow: null,
    });
    expect(dog.scales).toHaveLength(1);
    expect(dog.scales[0].meaning).toBeTruthy();
    expect(JSON.stringify(dog.scales)).not.toMatch(/threshold_note|caveats|Reassess|WSAVA FAQ|grave|guarded|rescue analgesia/i);
    expect(mgcs.threshold_note_ru && JSON.stringify(dog.scales).includes(mgcs.threshold_note_ru)).toBeFalsy();
    expect(dog.scales[0].footnotes.join(' ')).not.toContain(MGCS_CAT_FOOTNOTE);
    expect(cat.scales[0].footnotes.join(' ')).toContain(MGCS_CAT_FOOTNOTE);
  });

  it('в PDF короткие подписи шкал по решению Клиники, без английских цитат', () => {
    const csu = scaleById('csu_canine_acute_pain')!;
    const bcs = scaleById('wsava_bcs_dog_9')!;
    const csuDet = printScaleDetails(csu, { scaleId: csu.id, total: 2, totalMax: 4, answers: { behavior: 2, palpation: 2, body_tension: 2 } });
    const line = [csuDet.meaning, ...csuDet.footnotes].filter(Boolean).join(' · ');
    expect(line).toBe('От лёгкой до умеренной · пересмотреть анальгезию');
    const bcsDet = printScaleDetails(bcs, { scaleId: bcs.id, total: 4, totalMax: 9, answers: { bcs: 4 } });
    expect(bcsDet.meaning).toBe('Идеал (4–5 из 9)');
    expect(shortMeaningRu(csu.thresholds.find(th => th.min === 2)!.meaning_ru)).toBe('От лёгкой до умеренной');
    expect(JSON.stringify({ csuDet, bcsDet })).not.toMatch(/Reassess|WSAVA FAQ|considered ideal/i);
  });

  it('в клетке слизистых коротко «роз · 1,5 с», полный текст в заметках; пустые строки скрыты', () => {
    expect(compactCellText('розовые, СНК 1,5 с', 'mucosa')).toBe('роз · 1,5 с');
    const events: MarkEvent[] = [
      ev({ kind: 'mon', rowId: 'mucosa', slot: 0, value: 'розовые, СНК 1,5 с', time: '2026-11-27T12:07:00+03:00' }),
    ];
    const model = buildPrintSheet({
      day: day(), patient: patient(), rxs: [], events, infEvents: [], outcome: null,
      now: NOW, generatedAt: NOW, defaultWindow: null,
    });
    const muc = model.gridRows.find(r => r.id === 'mon-mucosa')!;
    expect(muc.cells[0].text).toBe('роз · 1,5 с');
    const texts = model.notes.map(n => `${n.time || ''} ${n.text}`);
    expect(texts.some(s => s.includes('розовые, СНК 1,5 с') && s.includes('Слизистые'))).toBe(true);
    expect(model.gridRows.some(r => r.id === 'mon-rr' || r.id === 'mon-appetite' || r.id === 'lab-labs')).toBe(false);
    expect(filterEmptyPrintRows(model.gridRows).every(r => r.kind === 'section' || r.cells.some(c => c.kind !== 'empty' || c.text))).toBe(true);
  });

  it('инфузии и баланс, если есть в модели', () => {
    const inf: InfEvent = {
      id: 'i1', patientId: 'p1', patientDayId: 'd1', infusionId: 'inf1', kind: 'start',
      time: '2026-11-27T12:00:00+03:00', solution: 'NaCl 0,9%', additives: '', rate: '10', rateUnit: 'мл/ч',
      authorInitials: 'АК', createdAt: ISO, deviceId: 't',
    };
    const model = buildPrintSheet({
      day: day(), patient: patient(), rxs: [], events: [], infEvents: [inf], outcome: null,
      now: NOW, generatedAt: NOW, defaultWindow: null,
    });
    expect(model.infusions).toHaveLength(1);
    expect(model.infusions[0].solution).toBe('NaCl 0,9%');
    expect(model.infusionSum).toMatch(/мл/);
  });

  it('четыре назначения с пустыми строками мониторинга остаются на первой странице вместе', () => {
    const rxs = [
      rx({ id: 'rxc', drug: 'Амоксициллин', frequency: 'BID', slots: [0, 12], courseLen: 5, courseStartDate: '2026-11-26', courseDate: '2026-11-27', courseOriginId: 'rxc0' }),
      rx({ id: 'rx-mar', drug: 'Маропитант', slots: [2] }),
      rx({ id: 'rx-met', drug: 'Метронидазол', slots: [6], doseMgKg: '10' }),
      rx({ id: 'rx-ome', drug: 'Омепразол', slots: [2] }),
    ];
    const events: MarkEvent[] = [
      ev({ kind: 'weight', rowId: 'dayWeight', slot: 0, value: '12,5' }),
      ev({ kind: 'mon', rowId: 'temp', slot: 0, value: '38,6' }),
      ev({ kind: 'mon', rowId: 'mucosa', slot: 0, value: 'розовые, СНК 1,5 с' }),
      ev({
        kind: 'scale', rowId: 'csu_canine_acute_pain', slot: 3, time: '2026-11-27T13:10:00+03:00',
        scale: { scaleId: 'csu_canine_acute_pain', total: 2, totalMax: 4, answers: { behavior: 2, palpation: 2, body_tension: 2 } },
      }),
      ev({
        kind: 'scale', rowId: 'wsava_bcs_dog_9', slot: 3, time: '2026-11-27T13:15:00+03:00',
        scale: { scaleId: 'wsava_bcs_dog_9', total: 4, totalMax: 9, answers: { bcs: 4 } },
      }),
    ];
    const inf: InfEvent = {
      id: 'i1', patientId: 'p1', patientDayId: 'd1', infusionId: 'inf1', kind: 'start',
      time: '2026-11-27T12:00:00+03:00', solution: 'NaCl 0,9%', additives: '', rate: '10', rateUnit: 'мл/ч',
      authorInitials: 'АК', createdAt: ISO, deviceId: 't',
    };
    const model = buildPrintSheet({
      day: day(), patient: patient(), rxs, events, infEvents: [inf], outcome: null,
      now: NOW, generatedAt: NOW, defaultWindow: 60,
    });
    const pages = paginatePrintSheet(model);
    const p1 = pages[0].rows.map(r => r.label).join(' ');
    expect(p1).toContain('Амоксициллин');
    expect(p1).toContain('Маропитант');
    expect(p1).toContain('Метронидазол');
    expect(p1).toContain('Омепразол');
    expect(pages[0].blocks.some(b => b.t === 'notes' || b.t === 'scales' || b.t === 'infusions')).toBe(true);
    if (pages.length > 1) {
      const p2rx = pages[1].rows.filter(r => r.kind === 'rx');
      expect(p2rx).toHaveLength(0); // не отрывать одно назначение на следующую страницу
    }
  });

  it('длинный список назначений даёт 2+ страницы, шапка часов на страницах с сеткой, «стр. N из M»', () => {
    const rxs = Array.from({ length: 18 }, (_, i) => rx({ id: `rx${i}`, drug: `Препарат ${i + 1}`, slots: [i % 24] }));
    const model = buildPrintSheet({
      day: day(), patient: patient(), rxs, events: [
        ev({ kind: 'weight', rowId: 'dayWeight', slot: 0, value: '8' }),
        ev({
          kind: 'scale', rowId: 'csu_canine_acute_pain', slot: 3, time: '2026-11-27T13:10:00+03:00',
          scale: { scaleId: 'csu_canine_acute_pain', total: 2, totalMax: 4, answers: { behavior: 2, palpation: 2, body_tension: 2 } },
        }),
      ], infEvents: [], outcome: null, now: NOW, generatedAt: NOW, defaultWindow: null,
    });
    const pages = paginatePrintSheet(model);
    expect(pages.length).toBeGreaterThanOrEqual(2);
    expect(pages[0].showPassport).toBe(true);
    expect(pages[0].showHourHead).toBe(true);
    expect(pages[0].page).toBe(1);
    expect(pages[0].total).toBe(pages.length);
    expect(pages[0].footer).toContain(`стр. 1 из ${pages.length}`);
    expect(pages[pages.length - 1].footer).toContain(`стр. ${pages.length} из ${pages.length}`);
    const gridPages = pages.filter(p => p.rows.some(r => r.kind === 'rx' || r.kind === 'mon'));
    expect(gridPages.length).toBeGreaterThanOrEqual(2);
    for (const p of gridPages) expect(p.showHourHead).toBe(true);
  });

  it('назначение вне справочника в PDF несёт метку, справочный препарат — нет', () => {
    const model = buildPrintSheet({
      day: day(), patient: patient(),
      rxs: [rx({ id: 'rx1', drug: 'Маропитант' }), rx({ id: 'rx2', drug: 'НеизвестныйПрепарат' })],
      events: [], infEvents: [], outcome: null, now: NOW, generatedAt: NOW, defaultWindow: null,
    });
    const rows = model.gridRows.filter(r => r.kind === 'rx');
    expect(rows.map(r => r.label)).toEqual(['Маропитант', `НеизвестныйПрепарат (${OFF_FORMULARY_LABEL})`]);
  });
});

describe('лента заметок по состоянию', () => {
  const n = (id: string, slot: number, time: string, note: string, by: string, deviceId = 'devA') =>
    ({ ...ev({ kind: 'note', rowId: 'status', slot, status: 'done' }), id, time, createdAt: time, note, authorInitials: by, deviceId });
  it('заметки разных часов и смен не перезаписывают друг друга, порядок по времени', () => {
    const events = [n('b', 9, '2026-11-27T18:00:00Z', 'стабилен', 'ПВ', 'devB'), n('a', 0, '2026-11-27T09:00:00Z', 'рвота 1 раз', 'АК')];
    const list = statusNotes(events);
    expect(list.map(x => x.text)).toEqual(['рвота 1 раз', 'стабилен']);
    expect(list.map(x => x.shift)).toEqual(['день', 'ночь']);
    expect(noteLine(list[1])).toMatch(/^\d\d:\d\d · ночь · ПВ · стабилен$/);
  });
  it('ошибочная заметка гасится void-событием, остальные остаются', () => {
    const v = { ...ev({ kind: 'note', rowId: 'a', slot: 0, status: 'void' }), id: 'v' };
    expect(statusNotes([n('a', 0, '2026-11-27T09:00:00Z', 'ошибка', 'АК'), n('b', 1, '2026-11-27T10:00:00Z', 'ок', 'АК'), v]).map(x => x.id)).toEqual(['b']);
  });
  it('PDF: старый комментарий смены и лента заметок без дублей', () => {
    const m = buildPrintSheet({
      day: day({ handoverNote: 'старая заметка' }), patient: patient(), rxs: [], infEvents: [], outcome: null,
      events: [n('a', 0, '2026-11-27T09:00:00Z', 'рвота 1 раз', 'АК')], now: NOW, generatedAt: NOW, defaultWindow: null,
    });
    expect(m.notes.filter(x => x.text?.includes('рвота'))).toHaveLength(1);
    expect(m.notes.some(x => x.text === 'Заметка (день): рвота 1 раз' && x.author === 'АК')).toBe(true);
    expect(m.notes.some(x => x.text?.includes('старая заметка'))).toBe(true);
  });
});

