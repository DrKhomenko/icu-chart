import { describe, expect, it } from 'vitest';
import { parseLabText } from './lab';
import { buildLabBlank } from './labBlank';
import { buildEnoteLabsPayload, labKindHint } from './enoteLabs';
import {
  BIOCHEM_FIELDS,
  FLUORO_FIELDS,
  LAB_KINDS,
  OAK_FIELDS,
  URINE_FIELDS,
  buildPanelFromFields,
  mapOcrToFields,
} from './labCatalog';

describe('labCatalog — E-note 1-в-1', () => {
  it('keeps exact 6-kind order: ОАК / БХ / ОАМ / ПЦР / Флуоро / Сторонняя', () => {
    expect(LAB_KINDS.map(k => k.short)).toEqual(['ОАК', 'БХ', 'ОАМ', 'ПЦР', 'Флуоро', 'Сторонняя']);
  });

  it('keeps total Ca and ionized iCa separated inside БХ', () => {
    const ca = BIOCHEM_FIELDS.find(f => f.code === 'CA');
    const ica = BIOCHEM_FIELDS.find(f => f.code === 'iCa');
    expect(ca?.group).toBe('Почки');
    expect(ca?.unit).toBe('mg/dl');
    expect(ica?.group).toBe('Электролиты');
    expect(ica?.unit).toBe('mmol/l');
  });

  it('parses Hemascreen fused % rows and flags OCR typos (MPU→MPV, HCI→HCT, LM%→LYM%) without inventing fields', () => {
    const raw = [
      'LM% 32% 12-45',
      'MID% 3.7% 2-9',
      'GRA% 64.3% 35-85',
      'HCI 26.2% 28-49',
      'MPU 7.6 fL 6.5-12.0',
      'P-LCR 17.3% 13-43',
      'JUNK 99.1 xyz',
    ].join('\n');
    const parsed = parseLabText(raw);
    const mapped = mapOcrToFields(OAK_FIELDS, parsed);

    expect(mapped.values['LYM%']?.value).toBe('32');
    expect(mapped.values['LYM%']?.unit).toBe('%');
    expect(mapped.values['LYM%']?.ocrFrom).toBe('LM%');

    expect(mapped.values['MID%']?.value).toBe('3.7');
    expect(mapped.values['MID%']?.unit).toBe('%');
    expect(mapped.values['GRA%']?.value).toBe('64.3');
    expect(mapped.values['P-LCR']?.value).toBe('17.3');

    expect(mapped.values['HCT']?.value).toBe('26.2');
    expect(mapped.values['HCT']?.ocrFrom).toBe('HCI');

    expect(mapped.values['MPV']?.value).toBe('7.6');
    expect(mapped.values['MPV']?.ocrFrom).toBe('MPU');

    expect(mapped.values['JUNK']).toBeUndefined();
    expect(mapped.unparsed.some(s => s.includes('JUNK'))).toBe(true);
  });

  it('renders ОАМ, Флуоро, and Сторонняя blanks and E-note payloads cleanly', () => {
    const urine = buildPanelFromFields({
      kind: 'urine',
      fields: URINE_FIELDS,
      values: { Цвет: { value: 'желтый' }, Прозрачность: { value: 'слабо мутная' }, 'Удельный вес': { value: '1.032' } },
      takenAt: '2026-12-28T10:30',
      confirmedBy: 'АХ',
    });
    expect(labKindHint(urine)).toBe('urine');
    const blank = buildLabBlank(urine, { patientName: 'Барсик', species: 'кошка' });
    expect(blank.sections[0]?.title).toBe('Общий анализ мочи');
    expect(blank.sections[0]?.rows).toHaveLength(3);

    const ext = buildPanelFromFields({
      kind: 'external',
      fields: [],
      values: {},
      takenAt: '2026-12-28T10:30',
      confirmedBy: 'АХ',
      title: 'Посев мочи + чувствительность',
      pending: true,
      note: 'Отправлено в Инвитро',
    });
    const payload = buildEnoteLabsPayload(ext, { name: 'Барсик', date: '2026-12-28' });
    expect(payload.kindHint).toBe('external');
    expect(payload.title).toBe('Посев мочи + чувствительность');
    expect(payload.text).toContain('ожидается результат');
    expect(payload.text).toContain('Отправлено в Инвитро');

    const fluoro = buildPanelFromFields({
      kind: 'fluoro',
      fields: FLUORO_FIELDS,
      values: { SAA: { value: '42.5' }, fPL: { value: '8.1' } },
      takenAt: '2026-12-28T10:30',
      confirmedBy: 'АХ',
    });
    expect(labKindHint(fluoro)).toBe('fluoro');
  });

  it('reads Hemascreen OCR lines with noise before the code, fused fL, and typos MCU/MPU/PLI/RDW-CU; RDW-SD never fills RDW (%)', () => {
    const raw = [
      'P LYM# 23.17 10^9/L 0.8-5.1 H',
      'd GRA# 4.34 10^9/L 4-12.6',
      ', T MID% 8.2% 2-9',
      ', RBC 2.68 10^12/L 5.5-8.5 L',
      'Hap HGB 57 g/L 110-190 L',
      '0bl PCT 0.239% 0.1-0.5',
      'Tbl P-LCR 12.8% 13-43 7',
      'MCU 76.8 fL 62-72',
      'MPU 7fL 7-12.9',
      'PLI 340 10^9/L 117-460',
      'RDW-CU 16.08 % 11-15.5',
      'RDW-SD 48.8 fL 35-56',
    ].join('\n');
    const parsed = parseLabText(raw);
    expect(parsed.unparsed).toEqual([]);
    expect(parsed.items.find(i => i.code === 'MPU')).toMatchObject({ value: '7', unit: 'fL', ref: '7-12.9' });
    expect(parsed.items.find(i => i.code === 'LYM#')).toMatchObject({ value: '23.17', unit: '10^9/L', ref: '0.8-5.1', flag: 'H' });
    expect(parsed.items.find(i => i.code === 'RBC')).toMatchObject({ value: '2.68', flag: 'L' });

    const m = mapOcrToFields(OAK_FIELDS, parsed);
    expect(m.values['LYM#']?.value).toBe('23.17');
    expect(m.values['SEG#']?.value).toBe('4.34');
    expect(m.values['MID%']?.value).toBe('8.2');
    expect(m.values['RBC']?.value).toBe('2.68');
    expect(m.values['HGB']?.value).toBe('57');
    expect(m.values['PCT']?.value).toBe('0.239');
    expect(m.values['P-LCR']?.value).toBe('12.8');
    expect(m.values['MCV']).toMatchObject({ value: '76.8', ocrFrom: 'MCU' });
    expect(m.values['MPV']).toMatchObject({ value: '7', unit: 'fL', ocrFrom: 'MPU' });
    expect(m.values['PLT']).toMatchObject({ value: '340', ocrFrom: 'PLI' });
    expect(m.values['RDW']).toMatchObject({ value: '16.08', unit: '%', ocrFrom: 'RDW-CU' });
    expect(m.values['RDW']?.value).not.toBe('48.8');
    expect(Object.values(m.values).some(v => v.value === '48.8')).toBe(false);
    // RDW-SD не теряется молча: остаётся в «Не разобрано».
    expect(m.unparsed.some(s => s.includes('RDW-SD') && s.includes('48.8'))).toBe(true);
  });

  it('does not strip a prefix that contains a known code or is long', () => {
    expect(parseLabText('WBC LYM# 2.9').items.map(i => i.code)).toEqual([]);
    expect(parseLabText('Комментарий врача HGB 57 g/L').items).toEqual([]);
  });
});
