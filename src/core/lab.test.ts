import { describe, expect, it } from 'vitest';
import { extractStamp, labSummary, parseLabLine, parseLabText } from './lab';

describe('easy RA (экран биохимии)', () => {
  const text = [
    'Тест  Рез-тат  Ед  Метки  Время завершения',
    'CREA -E- mg/dL SE 02.05.2025 5:01-5:03',
    'BUN -E- mg/dL SE 02.05.2025 5:01-5:03',
    'ALT 62.6 U/L 02.05.2025 5:01-5:03',
    'ALB 3.9 g/dL 02.05.2025 5:02-5:03',
  ].join('\n');
  it('ошибка анализатора — без числа', () => {
    const r = parseLabText(text);
    expect(r.analyzer).toBe('easyra');
    const crea = r.items[0];
    expect(crea).toMatchObject({ code: 'CREA', value: '', error: true, unit: 'mg/dL', flag: 'SE' });
    expect(r.items.map(i => i.code)).toEqual(['CREA', 'BUN', 'ALT', 'ALB']);
  });
  it('значения и единицы как напечатано, время из строки', () => {
    const r = parseLabText(text);
    expect(r.items[2]).toMatchObject({ code: 'ALT', value: '62.6', unit: 'U/L', flag: '', error: false, ref: '' });
    expect(r.items[3]).toMatchObject({ code: 'ALB', value: '3.9', unit: 'g/dL' });
    expect(r.takenAt).toBe('2025-05-02T05:01');
    expect(r.unparsed).toEqual([]);
  });
  it('--- и метка LL', () => {
    const p = parseLabLine('TBIL --- mg/dL LL 02.05.2025 5:04')!;
    expect(p.item).toMatchObject({ code: 'TBIL', error: true, value: '', flag: 'LL', unit: 'mg/dL' });
    expect(p.stamp).toBe('2025-05-02T05:04');
    expect(parseLabLine('BUN 25.8 mg/dL')!.item).toMatchObject({ value: '25.8', unit: 'mg/dL', flag: '' });
  });
});

describe('гематолог: экран', () => {
  const text = [
    'Цельная кровь 07.12.2026 10:53',
    'WBC 10.06 10^9/L',
    'LYM# 2.92 10^9/L',
    'MID% 14.1 % H',
    'GRA% 56.9 % L',
    'RBC 7.25 10^12/L',
    'HGB 155 g/L',
    'MCHC 306 g/L',
    'RDW-CV 14.88 %',
    'P-LCR 16.5 %',
  ].join('\n');
  it('флаги, единицы, время', () => {
    const r = parseLabText(text);
    expect(r.analyzer).toBe('hema');
    expect(r.takenAt).toBe('2026-12-07T10:53');
    const by = Object.fromEntries(r.items.map(i => [i.code, i]));
    expect(by['MID%']).toMatchObject({ value: '14.1', unit: '%', flag: 'H' });
    expect(by['GRA%']).toMatchObject({ value: '56.9', flag: 'L' });
    expect(by['WBC']).toMatchObject({ value: '10.06', unit: '10^9/L', flag: '' });
    expect(by['RDW-CV']).toMatchObject({ value: '14.88', unit: '%' });
    expect(by['P-LCR'].value).toBe('16.5');
    expect(r.items).toHaveLength(9);
  });
  it('регистр и # приводятся к известному коду', () => {
    expect(parseLabLine('Lym# 2.92')!.item.code).toBe('LYM#');
    expect(parseLabLine('rdw-sd 42.5 fL')!.item).toMatchObject({ code: 'RDW-SD', unit: 'fL', known: true });
  });
});

describe('гематолог: чек', () => {
  it('референс и заключение H/L', () => {
    const r = parseLabText([
      '07.12.2026 09:35', 'WBC 11.11 (6-17)', 'MCHC 298 L (300-380)', 'RDW-CV 15.84 H', 'HCT 56.8 H (35-55)', 'PLT 358',
    ].join('\n'));
    expect(r.takenAt).toBe('2026-12-07T09:35');
    const by = Object.fromEntries(r.items.map(i => [i.code, i]));
    expect(by['WBC']).toMatchObject({ value: '11.11', ref: '6-17', flag: '' });
    expect(by['MCHC']).toMatchObject({ value: '298', ref: '300-380', flag: 'L' });
    expect(by['RDW-CV']).toMatchObject({ value: '15.84', flag: 'H', ref: '' });
    expect(by['HCT']).toMatchObject({ flag: 'H', ref: '35-55' });
    expect(r.analyzer).toBe('hema');
  });
  it('референс 6.0-17.0 и запятая сохраняются как напечатано', () => {
    expect(parseLabLine('WBC 11,11 6.0-17.0')!.item).toMatchObject({ value: '11,11', ref: '6.0-17.0' });
  });
});

describe('Dri-Chem', () => {
  it('код с суффиксом, метка перед «=», единица и референс', () => {
    const r = parseLabText([
      'FUJI DRI-CHEM FDC4000V', '2026/12/07 12:20', 'TCHO-PS H = 314 mg/dl (120-310)', 'ALP-PS = 47 U/l (23-212)',
      'W090 ош. связи, пров. кабель связи',
    ].join('\n'));
    expect(r.analyzer).toBe('drichem');
    expect(r.items).toHaveLength(2);
    expect(r.items[0]).toMatchObject({ code: 'TCHO-PS', value: '314', unit: 'mg/dl', ref: '120-310', flag: 'H', known: true });
    expect(r.items[1]).toMatchObject({ code: 'ALP-PS', value: '47', unit: 'U/l', ref: '23-212', flag: '' });
    expect(r.takenAt).toBe('2026-12-07T12:20');
    expect(r.unparsed).toContain('W090 ош. связи, пров. кабель связи');
  });
});

describe('общее', () => {
  it('неизвестный код показывается как есть', () => {
    const p = parseLabLine('XYZ9 12.5 mg/dL')!;
    expect(p.item).toMatchObject({ code: 'XYZ9', value: '12.5', known: false });
  });
  it('строка без числа не показатель, строка с цифрами попадает в unparsed', () => {
    const r = parseLabText('Patient ID 77x\nrandom words\n07.12.2026 10:53');
    expect(r.items).toEqual([]);
    expect(r.unparsed).toEqual(['Patient ID 77x']);
  });
  it('время без даты не принимается за время забора', () => {
    expect(extractStamp('Time 10:53').iso).toBeNull();
    expect(parseLabLine('Time 10:53')).toBeNull();
  });
  it('сводка для клетки листа: как на бланке', () => {
    const r = parseLabText('CREA -E- mg/dL SE\nALT 62.6 U/L\nWBC 10.06 10^9/L H');
    const s = labSummary({ analyzer: r.analyzer, takenAt: '', items: r.items });
    expect(s).toContain('CREA ошибка');
    expect(s).toContain('ALT 62.6 U/L');
    expect(s).toContain('WBC 10.06 10^9/L H');
  });
});

import { labItemProblem, mergeLabCell, stampToIso, blankItem } from './lab';
describe('запись в клетку', () => {
  const panel = { analyzer: 'hema' as const, takenAt: '2026-12-07T10:53', items: [{ ...blankItem(), code: 'WBC', value: '10.06', unit: '10^9/L' }] };
  it('дописывает к прежнему тексту и панелям', () => {
    const a = mergeLabCell(undefined, panel);
    expect(a.value).toBe('Гематолог: WBC 10.06 10^9/L');
    const b = mergeLabCell({ value: a.value, labs: a.labs }, { ...panel, analyzer: 'easyra' });
    expect(b.labs).toHaveLength(2);
    expect(b.value.startsWith('Гематолог: WBC 10.06 10^9/L | easy RA:')).toBe(true);
    expect(mergeLabCell({ value: 'ОАК взят' }, panel).value).toBe('ОАК взят | Гематолог: WBC 10.06 10^9/L');
  });
  it('проверка строки на экране проверки', () => {
    expect(labItemProblem({ ...blankItem(), code: 'ALT', value: '62.6' })).toBe('');
    expect(labItemProblem({ ...blankItem(), code: 'ALT', value: '62,6' })).toBe('');
    expect(labItemProblem({ ...blankItem(), code: 'ALT', value: '' })).toBe('нет значения');
    expect(labItemProblem({ ...blankItem(), code: 'ALT', value: '6x' })).toBe('значение должно быть числом');
    expect(labItemProblem({ ...blankItem(), code: 'CREA', error: true })).toBe('');
    expect(labItemProblem({ ...blankItem(), value: '1' })).toBe('нет кода');
  });
  it('время забора', () => {
    expect(stampToIso('2026-12-07T10:53')).toBe(new Date('2026-12-07T10:53:00+03:00').toISOString());
    expect(stampToIso('')).toBeNull();
  });
});
