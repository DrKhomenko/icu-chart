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

/** Лист, с которого началось повторное поступление (readmittedAt). Прошлый исход остаётся в истории, но пациента больше не закрывает. */
export interface EpisodeDay { id: string; date?: string; createdAt: string; archivedAt?: string; readmittedAt?: string }
const readmits = <D extends EpisodeDay>(days: readonly D[]) =>
  days.filter(d => !d.archivedAt && d.readmittedAt).sort((a, b) => a.readmittedAt!.localeCompare(b.readmittedAt!));
/** Действующий исход текущего эпизода: последний неотменённый исход, записанный после последнего повторного поступления. */
export function currentOutcome<T extends { createdAt: string; voidedAt?: string }>(outcomes: readonly T[], days: readonly EpisodeDay[]): T | null {
  const start = readmits(days).at(-1);
  return activeOutcome(start ? outcomes.filter(o => o.createdAt >= start.readmittedAt!) : outcomes);
}
/** Лист относится к текущему эпизоду (создан не раньше последнего повторного поступления). */
export function inCurrentEpisode(day: EpisodeDay, days: readonly EpisodeDay[]): boolean {
  const start = readmits(days).at(-1);
  return !start || day.id === start.id || day.createdAt >= start.createdAt;
}
/** Исход эпизода, к которому относится лист: для прошлого листа — его собственный исход, даже если пациент уже поступил снова. */
export function outcomeForDay<T extends { createdAt: string; voidedAt?: string }>(day: EpisodeDay, days: readonly EpisodeDay[], outcomes: readonly T[]): T | null {
  const rs = readmits(days);
  const start = rs.filter(r => r.id === day.id || r.createdAt <= day.createdAt).at(-1);
  const next = rs.find(r => !start || r.readmittedAt! > start.readmittedAt!);
  return activeOutcome(outcomes.filter(o => (!start || o.createdAt >= start.readmittedAt!) && (!next || o.createdAt < next.readmittedAt!)));
}
/** На одну дату лист текущего эпизода раньше прошлого (после повторного поступления в те же сутки открывается новый лист). */
export function episodeFirst<D extends EpisodeDay>(sorted: readonly D[]): D[] {
  return [...sorted].sort((a, b) => a.date === b.date ? Number(inCurrentEpisode(b, sorted)) - Number(inCurrentEpisode(a, sorted)) : 0);
}
export const isLethalOutcome = (kind: string): boolean => kind === 'died' || kind === 'euthanized';
