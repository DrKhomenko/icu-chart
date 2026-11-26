// Тяжесть пациента на сутки: врач ставит вручную. Автоматических критериев нет.
export type Severity = '' | 'red' | 'yellow' | 'green';
export const SEVERITIES: readonly { id: Exclude<Severity, ''>; label: string }[] = [
  { id: 'red', label: 'Красный' }, { id: 'yellow', label: 'Жёлтый' }, { id: 'green', label: 'Зелёный' },
];
export function isSeverity(v: unknown): v is Severity { return v === '' || v === 'red' || v === 'yellow' || v === 'green'; }
/** Не задано или неизвестное значение — нейтрально. */
export function severityOf(day: { severity?: string } | null | undefined): Severity { return isSeverity(day?.severity) ? (day!.severity as Severity) : ''; }
export function severityLabel(s: Severity): string { return SEVERITIES.find(x => x.id === s)?.label ?? 'Не задан'; }
