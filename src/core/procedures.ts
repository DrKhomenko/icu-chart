import { blockedForBilling } from './futureTime';
// Манипуляции (дренажи, небулайзер, промывание носа, обработка ран, уход за мочевым, клизма, фото владельцам).
// Хранятся в prescriptions с entryKind: 'proc' — переиспользуют расписание, перенос курса «до отмены», просрочку и синхронизацию,
// но исключаются из списания препаратов, справочника и автоподсчёта шприцев.
import type { MarkEvent, Prescription } from '../db/db';

export interface ProcedurePreset {
  label: string;
  trackVolume: boolean;
}

export const PROCEDURE_PRESETS: readonly ProcedurePreset[] = [
  { label: 'Отбор из дренажа', trackVolume: true },
  { label: 'Обработка ран / швов / дренажа', trackVolume: false },
  { label: 'Небулайзер / ингаляция', trackVolume: false },
  { label: 'Промывание / санация носа', trackVolume: false },
  { label: 'Уход за мочевым', trackVolume: false },
  { label: 'Клизма', trackVolume: false },
  { label: 'Фото / видео владельцам', trackVolume: false },
  { label: 'УЗИ', trackVolume: false },
  { label: 'ЭхоКГ', trackVolume: false },
];

export function isProcedure(rx: Pick<Prescription, 'entryKind'> | null | undefined): boolean {
  return rx?.entryKind === 'proc';
}

export function formatProcMl(ml: number): string {
  const r = Math.round(ml * 10) / 10;
  return `${String(r).replace('.', ',')} мл`;
}

/** Извлекает объём в мл из значения отметки («18 мл», «18,5 мл · серозн.», «18»). */
export function parseProcVolumeMl(value: unknown): number | null {
  if (typeof value !== 'string' && typeof value !== 'number') return null;
  const s = String(value).trim();
  if (!s) return null;
  const m = /(?:^|\s)(\d+(?:[.,]\d+)?)\s*мл(?![а-яёa-z/])/i.exec(s) ?? /^(\d+(?:[.,]\d+)?)$/.exec(s);
  if (!m) return null;
  const n = Number(m[1].replace(',', '.'));
  return Number.isFinite(n) && n >= 0 ? n : null;
}

/** Собирает строку значения отметки манипуляции: «18 мл · серозн.», «18 мл», «серозн.» или «✓». */
export function formatProcMarkValue(mlRaw: string, noteRaw: string): string {
  const cleanMl = mlRaw.trim().replace(',', '.');
  const n = cleanMl && /^\d+(?:\.\d+)?$/.test(cleanMl) ? Number(cleanMl) : null;
  const mlPart = n != null && Number.isFinite(n) ? formatProcMl(n) : '';
  const note = noteRaw.trim();
  if (mlPart && note) return `${mlPart} · ${note}`;
  if (mlPart) return mlPart;
  if (note) return note;
  return '✓';
}

/** Сумма мл по последним неотменённым отметкам done для данной манипуляции. */
export function procTotalMl(rxId: string, events: readonly MarkEvent[]): number {
  const latest = new Map<number, MarkEvent>();
  for (const e of events) {
    if (e.kind !== 'rx' || e.rowId !== rxId) continue;
    const prev = latest.get(e.slot);
    if (!prev || e.createdAt.localeCompare(prev.createdAt) >= 0) latest.set(e.slot, e);
  }
  let sum = 0;
  for (const e of latest.values()) {
    if (e.status !== 'done' || blockedForBilling(e, events)) continue;
    const ml = parseProcVolumeMl(e.value);
    if (ml != null) sum += ml;
  }
  return Math.round(sum * 10) / 10;
}

/** Сумма мл из списка строк выполненных отметок (для выписки смены E-note). */
export function sumProcDoneStringsMl(done: readonly string[]): number {
  let sum = 0;
  for (const s of done) {
    const ml = parseProcVolumeMl(s);
    if (ml != null) sum += ml;
  }
  return Math.round(sum * 10) / 10;
}
