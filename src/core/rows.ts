// Строки мониторинга — как на бумажном листе. Нормы и пороги не задаются: их впишет клиника.
export type RowKind = 'num' | 'bp' | 'text' | 'pm';
export interface MonRow { id: string; label: string; unit?: string; kind: RowKind; decimal?: boolean }
export const MON_ROWS: readonly MonRow[] = [
  { id: 'temp', label: 'Температура', unit: '°C', kind: 'num', decimal: true },
  { id: 'pulse', label: 'Пульс', unit: 'уд/мин', kind: 'num' },
  { id: 'bp', label: 'Давление / МАД', unit: 'мм рт. ст.', kind: 'bp' },
  { id: 'rr', label: 'ЧДД', unit: 'в мин', kind: 'num' },
  { id: 'mucosa', label: 'Слизистые / СНК', kind: 'text' },
  { id: 'stool', label: 'Стул', kind: 'pm' },
  { id: 'urine', label: 'Мочеиспускание', kind: 'pm' },
  { id: 'vomit', label: 'Рвота', kind: 'pm' },
  { id: 'mental', label: 'Сознание / боль', kind: 'text' },
  { id: 'appetite', label: 'Аппетит', kind: 'pm' },
  { id: 'weight', label: 'Вес', unit: 'кг', kind: 'num', decimal: true },
  { id: 'catheter', label: 'Катетер', kind: 'pm' },
  { id: 'qsofa', label: 'qSOFA', kind: 'num' },
];
export const MON_ROW_BY_ID: Record<string, MonRow> = Object.fromEntries(MON_ROWS.map(r => [r.id, r]));
export const STATUSES = ['ИТ', 'КТ', 'ИНФ', 'ГОСП', 'ПЕРЕД'] as const;
export const SPECIES = ['собака', 'кошка', 'другое'] as const;
