const p2 = (n: number) => String(n).padStart(2, '0');
/** Date → значение для <input type="datetime-local"> в местном времени. */
export function toLocalInput(d: Date): string { return `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}T${p2(d.getHours())}:${p2(d.getMinutes())}`; }
/** Значение datetime-local → Date, null если не разобралось. */
export function fromLocalInput(s: string): Date | null {
  const m = (s ?? '').match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/); if (!m) return null;
  const d = new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], 0, 0);
  return isFinite(d.getTime()) ? d : null;
}
