import { describe, expect, it } from 'vitest';
import { doseUnitOf, doseVolume, formatMl, givenVolume, rxVolume } from './volume';

describe('объём введения', () => {
  it('мг/кг и мг/мл: доза × вес / концентрация', () => {
    const v = doseVolume({ dose: '0,2', doseUnit: 'мг/кг', weightKg: 12.5, concentration: '10', concUnit: 'мг/мл' });
    expect(v).toEqual({ ok: true, ml: 0.25, per: 'dose', text: '0,25 мл' });
  });

  it('мкг/кг и мг/мл переводит микрограммы', () => {
    const v = doseVolume({ dose: '5', doseUnit: 'мкг/кг', weightKg: 10, concentration: '0,5', concUnit: 'мг/мл' });
    expect(v?.ok && v.ml).toBe(0.1);
    expect(v?.ok && v.text).toBe('0,1 мл');
  });

  it('мл/кг не требует концентрации', () => {
    const v = doseVolume({ dose: '2', doseUnit: 'мл/кг', weightKg: 4, concentration: '', concUnit: '' });
    expect(v).toMatchObject({ ok: true, ml: 8, text: '8 мл' });
  });

  it('CRI мкг/кг/мин даёт мл/ч', () => {
    const v = doseVolume({ dose: '10', doseUnit: 'мкг/кг/мин', weightKg: 10, concentration: '10', concUnit: 'мг/мл' });
    expect(v).toMatchObject({ ok: true, ml: 0.6, per: 'hour', text: '0,6 мл/ч' });
  });

  it('Ед/кг и Ед/мл', () => {
    const v = doseVolume({ dose: '0,5', doseUnit: 'Ед/кг', weightKg: 8, concentration: '100', concUnit: 'Ед/мл' });
    expect(v).toMatchObject({ ok: true, ml: 0.04, text: '0,04 мл' });
  });

  it('без веса, без концентрации, % и чужие единицы — не выдумывает мл', () => {
    expect(doseVolume({ dose: '1', doseUnit: 'мг/кг', weightKg: null, concentration: '10', concUnit: 'мг/мл' })).toMatchObject({ ok: false });
    expect(doseVolume({ dose: '1', doseUnit: 'мг/кг', weightKg: 10, concentration: '', concUnit: 'мг/мл' })?.ok).toBe(false);
    expect(doseVolume({ dose: '1', doseUnit: 'мг/кг', weightKg: 10, concentration: '6', concUnit: '%' })).toMatchObject({ ok: false, reason: expect.stringMatching(/%/) });
    expect(doseVolume({ dose: '1', doseUnit: 'мг/кг', weightKg: 10, concentration: '100', concUnit: 'Ед/мл' })?.ok).toBe(false);
    expect(doseVolume({ dose: '', doseUnit: 'мг/кг', weightKg: 10, concentration: '10', concUnit: 'мг/мл' })).toBeNull();
    expect(doseVolume({ dose: '1', doseUnit: 'мг/кг', weightKg: 10, concentration: '50', concUnit: 'мг/таб' })).toBeNull();
  });

  it('единица берётся из справочника: CRI отдельно, болюс по умолчанию мг/кг', () => {
    expect(doseUnitOf({ freqKind: 'timed' }, { bolusUnit: 'мкг/кг' })).toBe('мкг/кг');
    expect(doseUnitOf({ frequency: 'SID' }, null)).toBe('мг/кг');
    expect(doseUnitOf({ freqKind: 'cri' }, { criUnit: 'мкг/кг/мин' })).toBe('мкг/кг/мин');
    expect(doseUnitOf({ frequency: 'CRI' }, {})).toBe('');
  });

  it('назначение: тот же расчёт, таблетки пропускает', () => {
    const rx = { doseMgKg: '2', concentration: '10', concUnit: 'мг/мл', freqKind: 'timed' as const, frequency: 'BID' };
    expect(rxVolume(rx, 5, { bolusUnit: 'мг/кг' })).toMatchObject({ ok: true, text: '1 мл' });
    expect(rxVolume({ ...rx, concUnit: 'мг/таб' }, 5, null)).toBeNull();
  });

  it('фактическая доза в мг переводится в мл, в мл остаётся как есть', () => {
    expect(givenVolume('20', 'мг', '10', 'мг/мл')).toMatchObject({ ok: true, ml: 2, text: '2 мл' });
    expect(givenVolume('50', 'мкг', '10', 'мг/мл')).toMatchObject({ ok: true, ml: 0.005, text: '0,005 мл' });
    expect(givenVolume('0,24', 'мл', '10', 'мг/мл')).toMatchObject({ ok: true, text: '0,24 мл' });
    expect(givenVolume('½', 'таб', '50', 'мг/таб')).toBeNull();
  });

  it('формат без хвостовых нулей', () => {
    expect(formatMl(2)).toBe('2');
    expect(formatMl(2.5)).toBe('2,5');
    expect(formatMl(10.04)).toBe('10,04');
  });
});
