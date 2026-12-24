import { describe, expect, it } from 'vitest';
import { approved } from './approved';
import { isOffFormularyName, labeledDrugName, OFF_FORMULARY_LABEL } from './formulary';
import { drugMatches, matchedSynonym } from './drugAdded';
import { rxParts } from './lists';
import { doseVolume } from './volume';

describe('метка «вне справочника» и синонимы в ОРИТ v2', () => {
  it('в утверждённом v2 137 препаратов: цефтриаксон, маропитант и синонимы в списке, вымышленный — вне', () => {
    expect(approved.drugs).toHaveLength(137);
    expect(isOffFormularyName('НеизвестныйПрепарат')).toBe(true);
    expect(isOffFormularyName('Цефтриаксон')).toBe(false);
    expect(isOffFormularyName('Маропитант')).toBe(false);
    expect(isOffFormularyName('Серения')).toBe(false);
    expect(isOffFormularyName('Церения')).toBe(false);
    expect(isOffFormularyName('Церукал')).toBe(false);
    expect(isOffFormularyName('Золетил')).toBe(false);
    expect(labeledDrugName('НеизвестныйПрепарат')).toBe(`НеизвестныйПрепарат (${OFF_FORMULARY_LABEL})`);
    expect(labeledDrugName('Маропитант')).toBe('Маропитант');
  });

  it('пустой каталог устройства сверяет с утверждённым списком; непустой — с ним', () => {
    expect(isOffFormularyName('НеизвестныйПрепарат', [])).toBe(true);
    expect(isOffFormularyName('НеизвестныйПрепарат', [{ name: 'НеизвестныйПрепарат' }])).toBe(false);
    expect(isOffFormularyName('Маропитант', [{ name: 'НеизвестныйПрепарат' }])).toBe(true);
  });

  it('поиск находит препарат по торговому синониму и возвращает совпавший синоним', () => {
    const maropitant = approved.drugs.find(d => d.name === 'Маропитант')!;
    expect(drugMatches(maropitant, 'серен')).toBe(true);
    expect(matchedSynonym(maropitant, 'серен')).toMatch(/Серения|Церения/i);
    expect(matchedSynonym(maropitant, 'мароп')).toBeNull();
  });

  it('фиксированный объём (мл) и таблетки (мг/таб) отображаются без «нет дозы» и без двойного «мг»', () => {
    const fixed = rxParts({ doseMgKg: '5', concentration: '', concUnit: 'мл', route: 'внутрь', frequency: 'TID' });
    expect(fixed[0]).toEqual({ kind: 'text', text: '5 мл' });
    expect(doseVolume({ dose: '5', doseUnit: 'мг/кг', weightKg: null, concentration: '', concUnit: 'мл' })).toEqual({
      ok: true, ml: 5, per: 'dose', text: '5 мл',
    });

    const tab = rxParts({ doseMgKg: '', doseMg: '50 мг', tabQty: '½ таб', concentration: '100', concUnit: 'мг/таб', route: 'внутрь', frequency: 'BID' });
    expect(tab[0]).toEqual({ kind: 'text', text: '½ таб · 50 мг' });
  });
});

describe('короткое имя сверяется с формой и дозировкой', () => {
  it('«Урсофальк» 250 мг/таб остаётся вне справочника, совпадающая дозировка — нет', () => {
    expect(isOffFormularyName('Урсофальк', [], { concentration: '250', concUnit: 'мг/таб' })).toBe(true);
    expect(isOffFormularyName('Урсофальк', [], { concentration: '250мг', concUnit: 'мг/таб' })).toBe(true);
    expect(isOffFormularyName('Урсофальк', [], { concentration: '60', concUnit: 'мг/таб' })).toBe(true);
    expect(isOffFormularyName('Марфлоксин', [], { concentration: '20', concUnit: 'мг/таб' })).toBe(false);
    expect(isOffFormularyName('Марфлоксин', [], { concentration: '100', concUnit: 'мг/мл' })).toBe(true);
    expect(isOffFormularyName('Витамин Е', [], { concentration: '100', concUnit: 'мг/мл' })).toBe(false);
    expect(isOffFormularyName('Витамин Е')).toBe(false);
  });
});

describe('пустая дозировка справочника и мг/мкг', () => {
  it('«Преднизалон» 5 мг/таб совпадает с «Преднизолон» без дозировки; 0,1 мг = 100 мкг', () => {
    expect(isOffFormularyName('Преднизалон', [], { concentration: '5', concUnit: 'мг/таб' })).toBe(false);
    expect(isOffFormularyName('L-Тироксин-100', [], { concentration: '0,1', concUnit: 'мг/таб' })).toBe(false);
    expect(isOffFormularyName('L-тироксин', [], { concentration: '100', concUnit: 'мг/таб' })).toBe(true);
    expect(isOffFormularyName('Урсофальк', [], { concentration: '250', concUnit: 'мг/таб' })).toBe(true);
  });
});
