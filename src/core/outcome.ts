import { clockNowMs } from './clock';
// Исход пациента: выписан, переведён, умер, эвтаназия. После исхода карта закрыта для новых отметок.
export type OutcomeKind = 'discharged' | 'transferred' | 'died' | 'euthanized';
export const OUTCOMES: readonly { id: OutcomeKind; label: string }[] = [
  { id: 'discharged', label: 'Выписан' }, { id: 'transferred', label: 'Переведён' }, { id: 'died', label: 'Умер' }, { id: 'euthanized', label: 'Эвтаназия' },
];
export const outcomeLabel = (k: string): string => OUTCOMES.find(o => o.id === k)?.label ?? '';
export const CONSENT_TEXT = 'Согласие владельца получено';
export interface OutcomeInput { kind: OutcomeKind | ''; time: string; doctor: string; authorInitials: string; ownerConsent: boolean }
export function validateOutcome(i: OutcomeInput, nowMs = clockNowMs()): string | null {
  if (!i.kind) return 'Выберите исход';
  const t = new Date(i.time).getTime();
  if (!i.time || !isFinite(t)) return 'Укажите время исхода';
  if (t > nowMs + 5 * 60000) return 'Время исхода не может быть в будущем';
  if (!i.doctor.trim()) return 'Укажите врача';
  if (!i.authorInitials.trim()) return 'Выберите инициалы';
  if (i.kind === 'euthanized' && !i.ownerConsent) return `Для эвтаназии отметьте: «${CONSENT_TEXT}»`;
  return null;
}
/** Действующий исход — последний не отменённый. */
export function activeOutcome<T extends { createdAt: string; voidedAt?: string }>(list: readonly T[]): T | null {
  return [...list].filter(o => !o.voidedAt).sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0] ?? null;
}
