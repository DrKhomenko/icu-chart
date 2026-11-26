// Тяжесть пациента на сутки: врач ставит вручную. Автоматических критериев нет; выход за нормы её не меняет.
export type Severity = '' | 'red' | 'yellow' | 'green';
export const SEVERITIES: readonly { id: Exclude<Severity, ''>; label: string }[] = [
  { id: 'red', label: 'Критический' }, { id: 'yellow', label: 'Нестабильный' }, { id: 'green', label: 'Стабильный' },
];
export function isSeverity(v: unknown): v is Severity { return v === '' || v === 'red' || v === 'yellow' || v === 'green'; }
/** Не задано или неизвестное значение — нейтрально. */
export function severityOf(day: { severity?: string } | null | undefined): Severity { return isSeverity(day?.severity) ? (day!.severity as Severity) : ''; }
export function severityLabel(s: Severity): string { return SEVERITIES.find(x => x.id === s)?.label ?? 'Не задана'; }

/** Порядок в списке: критический, нестабильный, стабильный, затем не задана. */
export function severityRank(s: Severity): number { return s === 'red' ? 0 : s === 'yellow' ? 1 : s === 'green' ? 2 : 3; }
export function comparePatients(a: { severity: Severity; overdue: number; name: string }, b: { severity: Severity; overdue: number; name: string }): number {
  const r = severityRank(a.severity) - severityRank(b.severity);
  if (r) return r;
  if (b.overdue !== a.overdue) return b.overdue - a.overdue;
  return a.name.localeCompare(b.name, 'ru');
}
