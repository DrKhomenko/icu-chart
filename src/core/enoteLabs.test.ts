import { describe, expect, it } from 'vitest';
import { buildEnoteLabsPayload, collectDayLabs, labKindHint } from './enoteLabs';
import type { LabPanel } from './lab';
import type { MarkEvent } from '../db/db';

const makeEv = (slot: number, createdAt: string, status: 'done' | 'void', labs?: LabPanel[]): MarkEvent => ({
  id: `ev-${slot}-${createdAt}`,
  patientDayId: 'day-1',
  kind: 'lab',
  rowId: 'labs',
  slot,
  time: createdAt,
  value: 'labs',
  status,
  authorInitials: 'АХ', deviceId: 'test-dev',
  createdAt,
  labs,
});

const oakPanel: LabPanel = {
  analyzer: 'hema',
  takenAt: '2026-12-28T14:20',
  items: [
    { code: 'WBC', value: '12.4', unit: '10^9/L', ref: '6-17', flag: 'H', error: false, known: true },
    { code: 'PLT', value: '', unit: '10^9/L', ref: '', flag: '', error: true, known: true },
  ],
};

const biochemPanel: LabPanel = {
  analyzer: 'drichem',
  takenAt: '2026-12-28T14:35',
  items: [
    { code: 'BUN-PS', value: '24.5', unit: 'mg/dL', ref: '9.2-29.2', flag: '', error: false, known: true },
    { code: 'TBIL-PS', value: '<0.2', unit: 'mg/dL', ref: '0.1-0.5', flag: '', error: false, known: true },
  ],
};

describe('enoteLabs', () => {
  it('collectDayLabs keeps latest non-void event per slot and drops voided slots', () => {
    const events: MarkEvent[] = [
      makeEv(2, '2026-12-28T14:20:00Z', 'done', [oakPanel]),
      makeEv(2, '2026-12-28T14:35:00Z', 'done', [oakPanel, biochemPanel]),
      makeEv(5, '2026-12-28T17:00:00Z', 'done', [biochemPanel]),
      makeEv(5, '2026-12-28T17:05:00Z', 'void'),
    ];
    const res = collectDayLabs(events);
    expect(res).toHaveLength(2);
    expect(res[0].label).toBe('Гематолог · 14:20');
    expect(res[1].label).toBe('Dri-Chem · 14:35');
  });

  it('buildEnoteLabsPayload preserves error items and < / > values without silent stripping', () => {
    const p1 = buildEnoteLabsPayload(oakPanel, { name: 'Тест-Пёс', code: '0001', owner: 'Иванов', date: '2026-12-28' });
    expect(p1.kindHint).toBe('oak');
    expect(p1.dateRu).toBe('28.12.2026');
    expect(p1.items).toHaveLength(2);
    expect(p1.items[1]).toMatchObject({ code: 'PLT', value: '', error: true });
    expect(p1.text).toContain('PLT: ошибка анализатора');

    const p2 = buildEnoteLabsPayload(biochemPanel, { name: 'Тест-Пёс', date: '2026-12-28' });
    expect(p2.kindHint).toBe('biochem');
    expect(p2.items[0]).toMatchObject({ code: 'BUN-PS', value: '24.5', unit: 'mg/dL', error: false });
    expect(p2.items[1]).toMatchObject({ code: 'TBIL-PS', value: '<0.2', error: false });
  });

  it('labKindHint detects ionized calcium panel', () => {
    const ionCa: LabPanel = {
      analyzer: 'other',
      takenAt: '2026-12-28T15:00',
      items: [{ code: 'iCa', value: '1.25', unit: 'mmol/L', ref: '', flag: '', error: false, known: false }],
    };
    expect(labKindHint(ionCa)).toBe('ionca');
  });
});
