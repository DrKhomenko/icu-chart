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
});
