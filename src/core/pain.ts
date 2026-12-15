// Боль одной записью: шкала из scales.json + итоговый балл. Своих шкал и баллов нет: диапазон берётся из справочника.
import type { MarkEvent } from '../db/db';
import { hhmm } from './day';
import { PAIN_SCALE_IDS, scaleById, type ScaleAssessment, type ScaleDef } from './scales';

/** Короткое имя для сетки и строк: CSU, FGS (как в названиях шкал справочника). */
export function painShort(scaleId: string): string {
  if (scaleId.startsWith('csu_')) return 'CSU';
  if (scaleId === 'feline_grimace_scale') return 'FGS';
  return scaleById(scaleId)?.name_ru ?? scaleId;
}
export function isPainScale(id: string | undefined): boolean { return !!id && (PAIN_SCALE_IDS as readonly string[]).includes(id); }

/** Балл: целое число в диапазоне шкалы из справочника. Ошибка — текстом, иначе null. */
export function painScoreError(scale: ScaleDef | undefined, raw: string): string | null {
  if (!scale) return 'Выберите шкалу';
  const t = raw.trim().replace(',', '.');
  if (!t) return 'Введите балл';
  if (!/^\d+$/.test(t)) return 'Балл — целое число';
  const n = Number(t);
  if (n < scale.totalMin || n > scale.totalMax) return 'Балл ' + painShort(scale.id) + ': от ' + scale.totalMin + ' до ' + scale.totalMax;
  return null;
}
export function quickPainAssessment(scale: ScaleDef, total: number): ScaleAssessment {
  return { scaleId: scale.id, total, totalMax: scale.totalMax, answers: {}, quick: true };
}
/** «FGS 4/10». */
export function painScoreText(scaleId: string, total: number | null | undefined, totalMax: number | undefined): string {
  return painShort(scaleId) + ' ' + (total == null ? '—' : String(total)) + '/' + (totalMax ?? '?');
}
/** «FGS 4/10 · 14:05 · АК». */
export function painLine(e: Pick<MarkEvent, 'time' | 'authorInitials' | 'scale' | 'rowId'>): string {
  const s = e.scale;
  return [painScoreText(s?.scaleId ?? e.rowId, s?.total, s?.totalMax), hhmm(e.time), e.authorInitials].filter(Boolean).join(' · ');
}
/** Последняя действующая оценка боли в каждом часе (любая шкала боли; отмена — событие void позже). */
export function painBySlot(events: readonly MarkEvent[]): Map<number, MarkEvent> {
  const latest = new Map<string, MarkEvent>();
  for (const e of events) if (e.kind === 'scale' && isPainScale(e.rowId)) {
    const k = e.rowId + '|' + e.slot; const b = latest.get(k);
    if (!b || e.createdAt > b.createdAt) latest.set(k, e);
  }
  const out = new Map<number, MarkEvent>();
  for (const e of latest.values()) {
    if (e.status === 'void' || !e.scale || e.slot < 0) continue;
    const b = out.get(e.slot);
    if (!b || e.time > b.time) out.set(e.slot, e);
  }
  return out;
}
