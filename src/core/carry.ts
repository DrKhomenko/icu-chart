// Быстрый ввод часа: прошлое значение показывается серым и переносится при «Далее», если поле не трогали.
export type MonValue = string | { sys: string; dia: string; map: string; mapManual: boolean };
export interface MonEventLike { rowId: string; slot: number; value: MonValue | null; status: string; createdAt: string }

export function isEmptyValue(v: MonValue | null | undefined): boolean {
  if (v == null) return true;
  if (typeof v === 'string') return v.trim() === '';
  if (typeof v !== 'object' || !('sys' in v)) return false;
  return v.sys.trim() === '' && v.dia.trim() === '' && v.map.trim() === '';
}

/** Последнее значение строки в клетке до slot (не включая). */
export function previousValues(events: MonEventLike[], slot: number): Record<string, MonValue> {
  const best: Record<string, MonEventLike> = {};
  for (const e of events) {
    if (e.slot >= slot) continue;
    const b = best[e.rowId];
    if (!b || e.slot > b.slot || (e.slot === b.slot && e.createdAt > b.createdAt)) best[e.rowId] = e;
  }
  const out: Record<string, MonValue> = {};
  for (const [k, e] of Object.entries(best)) if (e.status !== 'void' && !isEmptyValue(e.value)) out[k] = e.value!;
  return out;
}

export interface CarryResult { rowId: string; value: MonValue; carried: boolean }
/** Стул не переносится с прошлой переоценки: балл выбирают заново. */
const NO_CARRY = new Set(['stool']);
/** Что сохранить по «Далее». cleared — поля, где пользователь явно убрал серое значение. */
export function applyCarryForward(rowIds: string[], entered: Record<string, MonValue | undefined>, prev: Record<string, MonValue>, cleared: Set<string> = new Set()): CarryResult[] {
  const out: CarryResult[] = [];
  for (const id of rowIds) {
    const v = entered[id];
    if (!isEmptyValue(v)) out.push({ rowId: id, value: v!, carried: false });
    else if (!NO_CARRY.has(id) && !cleared.has(id) && prev[id] !== undefined) out.push({ rowId: id, value: prev[id], carried: true });
  }
  return out;
}
