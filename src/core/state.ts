// Состояние кружка в клетке. Окно выполнения задаёт клиника; пусто — весь час клетки.
export type CellState = 'none' | 'planned' | 'due' | 'overdue' | 'done' | 'skipped';
export type MarkStatus = 'done' | 'skipped' | 'void';
export interface MarkLike { status: MarkStatus; createdAt: string }

export const STATE_LABEL: Record<CellState, string> = {
  none: '', planned: 'запланировано', due: 'пора', overdue: 'просрочено', done: 'сделано', skipped: 'пропущено',
};

/** Последняя отметка по времени записи; «void» отменяет предыдущую. */
export function latestMark<T extends MarkLike>(marks: T[]): T | null {
  let best: T | null = null;
  for (const m of marks) if (!best || m.createdAt > best.createdAt) best = m;
  return best && best.status !== 'void' ? best : null;
}

export function windowOf(slotStart: Date, windowMin: number | null | undefined): { start: Date; end: Date } {
  if (windowMin && windowMin > 0) {
    return { start: new Date(slotStart.getTime() - windowMin * 60000), end: new Date(slotStart.getTime() + windowMin * 60000) };
  }
  return { start: slotStart, end: new Date(slotStart.getTime() + 3600000) };
}

export function cellState(a: { planned: boolean; slotStart: Date; windowMin?: number | null; now: Date; marks: MarkLike[] }): CellState {
  const m = latestMark(a.marks);
  if (m) return m.status === 'skipped' ? 'skipped' : 'done';
  if (!a.planned) return 'none';
  const w = windowOf(a.slotStart, a.windowMin);
  if (a.now < w.start) return 'planned';
  if (a.now < w.end) return 'due';
  return 'overdue';
}
