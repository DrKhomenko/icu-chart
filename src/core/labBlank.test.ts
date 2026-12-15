import { describe, expect, it } from 'vitest';
import { formatLabUnit, buildLabBlank, CLINIC_LAB_NORMS, ERROR_TEXT, labRow, markerPos, NO_REF_TEXT, parseRef, sectionOf, type LabNormsTable } from './labBlank';
import { buildPrintSheet, labCellText, paginatePrintSheet, printLabs } from './print';
import type { LabItem } from './lab';

const it0 = (o: Partial<LabItem>): LabItem => ({ code: 'GLU', value: '', unit: 'mmol/L', ref: '', flag: '', error: false, known: true, ...o });

describe('бланк анализов: шкала и метка', () => {
  it('средний отрезок = референс; границы на 1/3 и 2/3; за шкалой прижимается к краю', () => {
    expect(markerPos(3.3, 3.3, 6.1)).toBeCloseTo(1 / 3);
    expect(markerPos(6.1, 3.3, 6.1)).toBeCloseTo(2 / 3);
    expect(markerPos(4.7, 3.3, 6.1)).toBeCloseTo(0.5);
    expect(markerPos(7.5, 3.3, 6.1)).toBeCloseTo(2 / 3 + (1.4 / 2.8) / 3);
    expect(markerPos(100, 3.3, 6.1)).toBe(1);
    expect(markerPos(-50, 3.3, 6.1)).toBe(0);
    expect(markerPos(5, 5, 5)).toBeNull();
  });
  it('разбор референса с бланка', () => {
    expect(parseRef('3.3-6.1')).toEqual({ lo: 3.3, hi: 6.1, text: '3,3–6,1' });
    expect(parseRef('(6.0~17.0)')).toMatchObject({ lo: 6, hi: 17 });
    expect(parseRef('< 10')).toMatchObject({ lo: null, hi: 10 });
    expect(parseRef('abc')).toBeNull(); expect(parseRef('')).toBeNull(); expect(parseRef('9-3')).toBeNull();
  });
});

describe('бланк анализов: ВЫШЕ / НИЖЕ / норма', () => {
  it('в норме: без слова и стрелки, метка внутри среднего отрезка', () => {
    const r = labRow(it0({ value: '5.2', ref: '3.3-6.1' }), 'easyra', 'dog');
    expect(r).toMatchObject({ status: 'normal', word: '', arrow: '', value: '5,2', refText: '3,3–6,1', refSource: 'blank' });
    expect(r.pos!).toBeGreaterThan(1 / 3); expect(r.pos!).toBeLessThan(2 / 3);
  });
  it('на границе — в норме', () => { expect(labRow(it0({ value: '6.1', ref: '3.3-6.1' }), 'easyra', 'dog').status).toBe('normal'); });
  it('выше: ВЫШЕ и ↑, метка в правом отрезке', () => {
    const r = labRow(it0({ value: '12.7', ref: '3.3-6.1', flag: 'H' }), 'easyra', 'dog');
    expect(r).toMatchObject({ status: 'high', word: 'ВЫШЕ', arrow: '↑' }); expect(r.pos!).toBeGreaterThan(2 / 3);
  });
  it('ниже: НИЖЕ и ↓, метка в левом отрезке', () => {
    const r = labRow(it0({ code: 'K', value: '2.1', ref: '3.5-5.8', unit: 'mmol/L' }), 'easyra', 'cat');
    expect(r).toMatchObject({ status: 'low', word: 'НИЖЕ', arrow: '↓', value: '2,1' }); expect(r.pos!).toBeLessThan(1 / 3);
  });
  it('отклонение считается по референсу, а не по метке прибора', () => {
    expect(labRow(it0({ value: '5', ref: '3.3-6.1', flag: 'H' }), 'easyra', 'dog').status).toBe('normal');
  });
});

describe('бланк анализов: нет нормы', () => {
  it('без референса на бланке и без таблицы клиники шкалы нет, текст «нет нормы»', () => {
    const r = labRow(it0({ value: '5.2' }), 'easyra', 'dog');
    expect(r).toMatchObject({ status: 'noref', pos: null, refText: '', word: '' });
    expect(NO_REF_TEXT).toBe('нет нормы');
  });
  it('метка H/L, напечатанная прибором, сохраняется, но шкалу не рисуем', () => {
    expect(labRow(it0({ value: '20', flag: 'H' }), 'easyra', 'dog')).toMatchObject({ status: 'high', word: 'ВЫШЕ', pos: null });
  });
  it('поставляемая таблица норм клиники пустая — своих норм нет', () => {
    for (const a of Object.values(CLINIC_LAB_NORMS.analyzers)) for (const s of Object.values(a ?? {})) expect(Object.keys(s ?? {})).toHaveLength(0);
  });
  it('утверждённая таблица клиники используется по анализатору и виду, если на бланке референса нет', () => {
    const t: LabNormsTable = { version: 1, source: 'тест', approvedOn: '2026-12-15', approvedBy: 'АХ', analyzers: { easyra: { cat: { GLU: { min: '4', max: '8' } } } } };
    expect(labRow(it0({ value: '9' }), 'easyra', 'cat', t)).toMatchObject({ status: 'high', refSource: 'clinic', refText: '4–8' });
    expect(labRow(it0({ value: '9' }), 'easyra', 'dog', t).status).toBe('noref');
    expect(labRow(it0({ value: '9' }), 'hema', 'cat', t).status).toBe('noref');
    expect(labRow(it0({ value: '9', ref: '3.3-6.1' }), 'easyra', 'cat', t).refSource).toBe('blank');
  });
});

describe('бланк анализов: ошибка прибора и старые записи', () => {
  it('«-E-» → серая строка без значения и шкалы', () => {
    const r = labRow(it0({ value: '', error: true, ref: '3.3-6.1' }), 'easyra', 'dog');
    expect(r).toMatchObject({ status: 'error', value: '', pos: null, word: '' });
    expect(ERROR_TEXT).toBe('нет результата · ошибка прибора');
  });
  it('старая запись без полей ref/flag/error/unit открывается', () => {
    const m = buildLabBlank({ analyzer: 'hema', takenAt: '', items: [{ code: 'WBC', value: '12.1' } as LabItem] }, { patientName: 'Барс', species: 'собака', fallbackTime: '2026-12-15T09:40' });
    expect(m.sections).toHaveLength(1);
    expect(m.sections[0]).toMatchObject({ title: 'ОАК' });
    expect(m.sections[0].rows[0]).toMatchObject({ code: 'WBC', value: '12,1', status: 'noref', unit: '' });
    expect(m.takenAt).toBe('15.12.2026 09:40');
  });
  it('панель без items не падает', () => {
    expect(buildLabBlank({ analyzer: 'easyra' } as never, {}).sections).toEqual([]);
  });
  it('разделы: электролиты отдельно, ОАК для гематологии', () => {
    expect(sectionOf('Na', 'easyra')).toBe('Электролиты'); expect(sectionOf('ALT', 'easyra')).toBe('Биохимия'); expect(sectionOf('HGB', 'other')).toBe('ОАК');
  });
});

describe('бланк анализов в PDF', () => {
  it('панели из строки «Анализы» попадают в печатный лист отдельным блоком, без владельца', () => {
    const day = { id: 'd', patientId: 'p', date: '2026-12-15', hospitalDay: '1', doctor: '', problems: '', status: '', attention: '', severity: '', normGroup: '', chronic: '', allergies: '',
      catheter: { type: '', size: '', placedOn: '' }, rowFreq: {}, infusion: { solution: '', rate: '', additives: '' }, diet: { diet: '', dailyVolume: '', feedings: '', portion: '', percentRer: '', water: '' }, createdAt: '', updatedAt: '', deviceId: 'x' } as never;
    const patient = { id: 'p', code: 'К-1', name: 'Мурка', species: 'кошка', ownerName: 'Иванов', createdAt: '', updatedAt: '', deviceId: 'x' } as never;
    const events = [{ id: 'e', patientDayId: 'd', kind: 'lab', rowId: 'labs', slot: 1, time: '2026-12-15T13:10:00', value: 'easy RA: GLU 12,7 H', status: 'done', authorInitials: 'АК', createdAt: '2026-12-15T13:11:00Z', deviceId: 'x',
      labs: [{ analyzer: 'easyra', takenAt: '2026-12-15T13:05', items: [it0({ value: '12.7', ref: '3.3-6.1', flag: 'H' })] }] }] as never[];
    expect(printLabs(events, patient, '2026-12-15')).toHaveLength(1);
    const model = buildPrintSheet({ day, patient, rxs: [], events, infEvents: [], outcome: null, now: new Date('2026-12-15T14:00:00'), generatedAt: new Date('2026-12-15T14:00:00'), defaultWindow: null });
    const blocks = paginatePrintSheet(model).flatMap(p => p.blocks).filter(b => b.t === 'labs');
    expect(blocks).toHaveLength(1);
    expect(JSON.stringify(blocks)).not.toContain('Иванов');
  });
});

describe('правки бланка 15.12', () => {
  it('клетка «Анализы»: «✓ N» по числу панелей, без панелей — текст как введён', () => {
    expect(labCellText({ value: 'easy RA + гематология', labs: [{ analyzer: 'easyra', takenAt: '', items: [] }, { analyzer: 'hema', takenAt: '', items: [] }] })).toBe('✓ 2');
    expect(labCellText({ value: 'газы взяты' })).toBe('газы взяты');
    expect(labCellText({ value: 'x', labs: [] })).toBe('x');
  });
  it('раздел ОАК — кириллицей, с названием прибора', () => {
    const m = buildLabBlank({ analyzer: 'hema', takenAt: '', items: [it0({ code: 'WBC', value: '11', unit: '10^9/L' })] }, {});
    expect(m.sections[0].title).toBe('\u041e\u0410\u041a');
    expect(/[A-Za-z]/.test(m.sections[0].title)).toBe(false);
    expect(m.sections[0].device).toBe('гематологический анализатор');
  });
  it('единицы с надстрочными цифрами только при показе', () => {
    expect(formatLabUnit('10^9/L')).toBe('10⁹/L');
    expect(formatLabUnit('10^12/L')).toBe('10¹²/L');
    expect(formatLabUnit('x10^-3')).toBe('x10⁻³');
    expect(formatLabUnit('mmol/L')).toBe('mmol/L');
    const item = it0({ code: 'RBC', value: '7', unit: '10^12/L' });
    expect(labRow(item, 'hema', 'cat').unit).toBe('10¹²/L');
    expect(item.unit).toBe('10^12/L');
  });
});
