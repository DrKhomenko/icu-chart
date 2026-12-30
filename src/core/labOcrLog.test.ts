import { describe, expect, it } from 'vitest';
import { cleanOcrText, savedOcrValues, describeOcr, diffOcr, ocrCsv, type LabOcrLog } from './labOcrLog';
import { BIOCHEM_FIELDS, buildPanelFromFields, mapOcrToFields } from './labCatalog';
import { parseLabText } from './lab';
import { buildEnoteLabsPayload } from './enoteLabs';

describe('журнал распознавания анализов', () => {
  it('находит исправления, удаления и добавления врача и передаёт attemptId в E-note', () => {
    const text = ['ALT 62.6 U/L H', 'AST 30 U/L', 'CREA 1.1 mg/dL', '??? 12'].join(String.fromCharCode(10));
    const d = describeOcr(text, BIOCHEM_FIELDS);
    expect(d.recognized.map(v => v.code)).toEqual(['ALT', 'AST', 'CREA']);
    expect(d.unparsed).toContain('??? 12');
    const values = { ...mapOcrToFields(BIOCHEM_FIELDS, parseLabText(text)).values };
    values.ALT = { ...values.ALT, value: '26.6' };
    delete values.AST;
    values.GLU = { value: '5', unit: 'mmol/l', ref: '', flag: '', error: false };
    const panel = buildPanelFromFields({ kind: 'biochem', fields: BIOCHEM_FIELDS, values, takenAt: '2026-12-01T10:00', confirmedBy: 'ТТ' });
    const after = savedOcrValues(panel.items);
    expect(diffOcr(d.recognized, after)).toEqual([
      { type: 'changed', code: 'ALT', before: '62.6 U/L [H]', after: '26.6 U/L [H]' },
      { type: 'removed', code: 'AST', before: '30 U/L', after: '' },
      { type: 'added', code: 'GLU', before: '', after: '5 mmol/l' },
    ]);
    expect(diffOcr(after, after)).toEqual([]);
    const meta = { name: 'Тест', code: 'T-001', date: '2026-12-01' };
    expect(buildEnoteLabsPayload(panel, meta)).not.toHaveProperty('attemptId');
    expect(buildEnoteLabsPayload({ ...panel, attemptId: 'attempt-1' }, meta)).toMatchObject({ attemptId: 'attempt-1', code: 'T-001' });
  });

  it('скрывает персональные данные и сохраняет лабораторные строки', () => {
    const p = { name: 'Тестик', ownerName: 'Проверочный Иван', ownerPhone: '+7 900 111-22-33' };
    expect(cleanOcrText('Тестик 12', p)).not.toContain('Тестик');
    expect(cleanOcrText('Проверочный Иван 3', p)).toBe('[скрыто] 3');
    expect(cleanOcrText('владелец: Проверочный', p)).toBe('[данные пациента или владельца скрыты]');
    expect(cleanOcrText('+7 900 111-22-33', p)).toBe('[скрыто]');
    expect(cleanOcrText('Unknownname 5', p)).not.toContain('Unknownname');
    expect(cleanOcrText('ALT 62.6 U/L (10-80)', p)).toBe('ALT 62.6 U/L (10-80)');
    const log: LabOcrLog = {
      attemptId: 'a', at: '2026-12-01T10:00:00Z', initials: 'ТТ', patientDayId: 'd', code: 'T-001', kind: 'biochem', analyzer: 'easyra',
      recognized: [], recognizedCount: 0, unparsed: ['=1+1'], discarded: [], changes: [], status: 'cancelled',
    };
    expect(ocrCsv([log], a => a)).toContain("\"'=1+1\"");
  });
});
