// Строки мониторинга — как на бумажном листе. Нормы и пороги не задаются: их впишет клиника.
export type RowKind = 'num' | 'bp' | 'text' | 'pm';
export interface MonRow { id: string; label: string; short: string; unit?: string; kind: RowKind; decimal?: boolean }
export const MON_ROWS: readonly MonRow[] = [
  { id: 'temp', short: 'Темп.', label: 'Температура', unit: '°C', kind: 'num', decimal: true },
  { id: 'pulse', short: 'Пульс', label: 'Пульс', unit: 'уд/мин', kind: 'num' },
  { id: 'bp', short: 'АД', label: 'Давление / МАД', unit: 'мм рт. ст.', kind: 'bp' },
  { id: 'rr', short: 'ЧДД', label: 'ЧДД', unit: 'в мин', kind: 'num' },
  { id: 'mucosa', short: 'Слиз./СНК', label: 'Слизистые / СНК', kind: 'text' },
  { id: 'stool', short: 'Стул', label: 'Стул', kind: 'pm' },
  { id: 'urine', short: 'Моча', label: 'Мочеиспускание', kind: 'pm' },
  { id: 'vomit', short: 'Рвота', label: 'Рвота', kind: 'pm' },
  { id: 'mental', short: 'Сознание', label: 'Сознание / боль', kind: 'text' },
  { id: 'appetite', short: 'Аппетит', label: 'Аппетит', kind: 'pm' },
  { id: 'weight', short: 'Вес', label: 'Вес', unit: 'кг', kind: 'num', decimal: true },
  { id: 'glucose', short: 'Глюкоза', label: 'Глюкоза', unit: 'ммоль/л', kind: 'num', decimal: true },
  { id: 'catheter', short: 'Катетер', label: 'Катетер', kind: 'pm' },
  { id: 'qsofa', short: 'qSOFA', label: 'qSOFA', kind: 'num' },
];
export const MON_ROW_BY_ID: Record<string, MonRow> = Object.fromEntries(MON_ROWS.map(r => [r.id, r]));
export const STATUSES = ['ИТ', 'КТ', 'ИНФ', 'ГОСП', 'ПЕРЕД'] as const;
export const SPECIES = ['собака', 'кошка', 'другое'] as const;
