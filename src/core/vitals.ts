/** МАД = round((САД + 2×ДАД) / 3). null, если чисел нет. */
export function calcMap(sys: number | string | null | undefined, dia: number | string | null | undefined): number | null {
  const s = Number(String(sys ?? '').replace(',', '.')), d = Number(String(dia ?? '').replace(',', '.'));
  if (sys === '' || dia === '' || sys == null || dia == null || !isFinite(s) || !isFinite(d) || s <= 0 || d <= 0) return null;
  return Math.round((s + 2 * d) / 3);
}
export interface BpValue { sys: string; dia: string; map: string; mapManual: boolean }
/** Собрать значение давления: МАД считается сам, пока его не ввели вручную. */
export function makeBp(sys: string, dia: string, mapInput: string): BpValue {
  const manual = mapInput.trim() !== '';
  const auto = calcMap(sys, dia);
  return { sys, dia, map: manual ? mapInput.trim() : auto == null ? '' : String(auto), mapManual: manual };
}
