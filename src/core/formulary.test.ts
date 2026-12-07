import { describe, expect, it } from 'vitest';
import { approved } from './approved';
import { isOffFormularyName, labeledDrugName, OFF_FORMULARY_LABEL } from './formulary';

describe('метка «вне справочника» в ОРИТ', () => {
  it('цефтриаксон не в утверждённом списке, маропитант и золетил — в списке', () => {
    expect(approved.drugs).toHaveLength(57);
    expect(isOffFormularyName('Цефтриаксон')).toBe(true);
    expect(isOffFormularyName('Маропитант')).toBe(false);
    expect(isOffFormularyName('Золетил')).toBe(false);
    expect(isOffFormularyName('Дексдомитор')).toBe(false);
    expect(labeledDrugName('Цефтриаксон')).toBe(`Цефтриаксон (${OFF_FORMULARY_LABEL})`);
    expect(labeledDrugName('Маропитант')).toBe('Маропитант');
  });
  it('пустой каталог устройства сверяет с утверждённым списком; непустой — с ним', () => {
    expect(isOffFormularyName('Цефтриаксон', [])).toBe(true);
    expect(isOffFormularyName('Цефтриаксон', [{ name: 'Цефтриаксон' }])).toBe(false);
    expect(isOffFormularyName('Маропитант', [{ name: 'Цефтриаксон' }])).toBe(true);
  });
  it('пустое имя не помечается', () => {
    expect(isOffFormularyName('')).toBe(false);
  });
});
