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

describe('единица дозы по концентрации (Ед/мл, мкг/мл, мэкв/мл)', () => {
  const fragmin = { doseMgKg: '100', concentration: '12500', concUnit: 'Ед/мл', freqKind: 'timed' as const, frequency: 'BID' };
  it('Фрагмин вне справочника: Ед/мл → Ед/кг, 100 Ед/кг × 5 кг / 12500 Ед/мл = 0,04 мл', () => {
    expect(doseUnitOf(fragmin, null)).toBe('Ед/кг');
    expect(rxVolume(fragmin, 5, null)).toMatchObject({ ok: true, text: '0,04 мл' });
  });
  it('мкг/мл вне справочника: мкг/кг, без ошибки ×1000', () => {
    const m = { doseMgKg: '10', concentration: '100', concUnit: 'мкг/мл', freqKind: 'timed' as const, frequency: 'BID' };
    expect(doseUnitOf(m, null)).toBe('мкг/кг');
    expect(rxVolume(m, 5, null)).toMatchObject({ ok: true, text: '0,5 мл' });
  });
  it('мэкв/мл вне справочника → мэкв/кг', () => {
    const m = { doseMgKg: '2', concentration: '1', concUnit: 'мэкв/мл', frequency: 'SID' };
    expect(doseUnitOf(m, null)).toBe('мэкв/кг');
    expect(rxVolume(m, 5, null)).toMatchObject({ ok: true, text: '10 мл' });
  });
  it('явная единица дозы назначения главнее справочника и концентрации', () => {
    expect(doseVolume({ dose: '5', doseUnit: 'мкг/кг', weightKg: 4, concentration: '0,5', concUnit: 'мг/мл' })).toMatchObject({ ok: true, text: '0,04 мл' });
    const rx = { doseMgKg: '5', doseUnit: 'мкг/кг', concentration: '0,5', concUnit: 'мг/мл', frequency: 'SID' };
    expect(doseUnitOf(rx, { bolusUnit: 'мг/кг' })).toBe('мкг/кг');
    expect(rxVolume(rx, 4, { bolusUnit: 'мг/кг' })).toMatchObject({ ok: true, text: '0,04 мл' });
  });
  it('справочник мг/кг, а концентрация переключена на Ед/мл → Ед/кг', () => {
    expect(doseUnitOf(fragmin, { bolusUnit: 'мг/кг' })).toBe('Ед/кг');
  });
  it('гидрокарбонат: мэкв/кг при мг/мл остаётся из справочника', () => {
    expect(doseUnitOf({ concUnit: 'мг/мл', frequency: 'SID' }, { bolusUnit: 'мэкв/кг' })).toBe('мэкв/кг');
  });
  it('CRI: единица из концентрации в час; справочник сохраняется', () => {
    expect(doseUnitOf({ freqKind: 'cri', concUnit: 'Ед/мл' }, null)).toBe('Ед/кг/ч');
    expect(doseUnitOf({ freqKind: 'cri', concUnit: 'мкг/мл' }, null)).toBe('мкг/кг/ч');
    expect(doseUnitOf({ freqKind: 'cri', concUnit: 'мг/мл' }, { criUnit: 'мкг/кг/мин' })).toBe('мкг/кг/мин');
    expect(rxVolume({ doseMgKg: '2', concentration: '100', concUnit: 'Ед/мл', freqKind: 'cri' }, 5, null)).toMatchObject({ ok: true, text: '0,1 мл/ч' });
  });
  it('старые назначения без doseUnit и без концентрации — как раньше', () => {
    expect(doseUnitOf({ frequency: 'SID' }, null)).toBe('мг/кг');
    expect(doseUnitOf({ concUnit: 'мг/мл', frequency: 'SID' }, null)).toBe('мг/кг');
    expect(doseUnitOf({ frequency: 'CRI' }, {})).toBe('');
  });
});
