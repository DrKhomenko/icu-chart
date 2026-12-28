// Оповещения «проверь и прими»: изменения назначений и инфузий на текущем листе после последнего «Принял».
// «Принял» хранится событием kind:'change_ack' в таблице events — синхронизируется без изменений сервера.
import type { EditLog, InfEvent, MarkEvent, PatientDay, Prescription } from '../db/db';
import { hhmm } from './day';

export const CHANGE_ACK = 'change_ack';
export interface ChangeAlert { id: string; at: string; by: string; deviceId: string; text: string; group: 'ИПС' | 'назначения' }

const RX_FIELDS = new Set(['doseMgKg', 'doseMg', 'tabQty', 'doseUnit', 'frequency', 'freqKind', 'concentration', 'concUnit']);
const ms = (s: string | null | undefined) => (s ? Date.parse(s) : NaN);
const rate = (e: { rate: string; rateUnit: string }) => [e.rate.trim().replace('.', ','), e.rateUnit.trim()].filter(Boolean).join(' ');
const tail = (by: string, at: string) => [by.trim(), hhmm(at)].filter(Boolean).join(' · ');

export function changeAlerts(day: PatientDay, rxs: readonly Prescription[], edits: readonly EditLog[], infEvents: readonly InfEvent[], events: readonly MarkEvent[], now: Date = new Date()): ChangeAlert[] {
  const ackMs = Math.max(-Infinity, ...events.filter(e => e.patientDayId === day.id && e.kind === CHANGE_ACK).map(e => ms(e.createdAt)));
  // Первые минуты листа — оформление поступления (и перенос курсов): не изменение.
  const born = ms(day.createdAt) + 2 * 60000;
  const fresh = (at: string) => { const t = ms(at); return t > ackMs && t > born && now.getTime() - t < 24 * 3600000; };
  const out: ChangeAlert[] = [];

  const dayRxs = rxs.filter(r => r.patientDayId === day.id);
  const rxById = new Map(rxs.map(r => [r.id, r]));
  const dayEdits = edits.filter(e => e.patientDayId === day.id && e.entity === 'назначение');
  for (const r of dayRxs) {
    if (!fresh(r.createdAt)) continue;
    const log = dayEdits.find(e => e.entityId === r.id && e.field === 'создано');
    if (log?.newValue.includes('перенос курса')) continue;
    const dose = [r.doseMgKg.trim(), r.doseMgKg.trim() ? (r.doseUnit ?? '') : '', r.tabQty?.trim() ? `${r.tabQty.trim()} таб` : ''].filter(Boolean).join(' ');
    out.push({ id: 'rx+' + r.id, at: r.createdAt, by: log?.authorInitials || r.prescribedBy, deviceId: r.deviceId, group: 'назначения', text: ['Назначено: ' + r.drug, dose, tail(log?.authorInitials || r.prescribedBy, r.createdAt)].filter(Boolean).join(' · ') });
  }
  for (const r of dayRxs) {
    if (!r.cancelledAt || !fresh(r.cancelledAt)) continue;
    const dev = dayEdits.find(x => x.entityId === r.id && x.field === 'cancelledAt' && x.newValue)?.deviceId ?? '';
    out.push({ id: 'rx-' + r.id, at: r.cancelledAt, by: r.cancelledBy ?? '', deviceId: dev, group: 'назначения', text: ['Отменено: ' + r.drug, tail(r.cancelledBy ?? '', r.cancelledAt)].filter(Boolean).join(' · ') });
  }
  // Правки дозы/кратности/концентрации: одна строка на назначение (последняя правка), само назначение уже показано как новое — пропускаем.
  const edited = new Map<string, EditLog>();
  for (const e of dayEdits) {
    if (!RX_FIELDS.has(e.field) || !fresh(e.at)) continue;
    const prev = edited.get(e.entityId);
    if (!prev || e.at > prev.at) edited.set(e.entityId, e);
  }
  for (const [id, e] of edited) {
    const r = rxById.get(id);
    if (!r || fresh(r.createdAt)) continue;
    const change = e.oldValue || e.newValue ? ` (${e.oldValue || '—'} → ${e.newValue || '—'})` : '';
    out.push({ id: 'rx~' + e.id, at: e.at, by: e.authorInitials, deviceId: e.deviceId, group: 'назначения', text: [`Изменено: ${r.drug}${change}`, tail(e.authorInitials, e.at)].filter(Boolean).join(' · ') });
  }

  const infs = infEvents.filter(e => e.patientId === day.patientId && !e.voidedAt)
    .slice().sort((a, b) => a.time.localeCompare(b.time) || a.createdAt.localeCompare(b.createdAt));
  for (const e of infs) {
    if (e.patientDayId !== day.id || !fresh(e.createdAt)) continue;
    const name = 'ИПС ' + (e.solution.trim() || '—');
    let what = '';
    if (e.kind === 'start') what = ['старт', rate(e)].filter(Boolean).join(' ');
    else if (e.kind === 'stop') what = 'стоп';
    else if (e.kind === 'change') {
      const i = infs.indexOf(e);
      const prev = infs.slice(0, i).reverse().find(p => p.infusionId === e.infusionId && p.kind !== 'pause' && p.kind !== 'stop');
      const before = prev ? rate(prev) : '';
      what = before && before !== rate(e) ? `${before} → ${rate(e)}` : rate(e);
      if (prev && prev.solution.trim() !== e.solution.trim()) what = `${prev.solution} → ${e.solution}: ${what}`;
    } else continue;
    out.push({ id: 'inf' + e.id, at: e.createdAt, by: e.authorInitials, deviceId: e.deviceId, group: 'ИПС', text: [`${name}: ${what}`, tail(e.authorInitials, e.createdAt)].filter(Boolean).join(' · ') });
  }
  return out.sort((a, b) => b.at.localeCompare(a.at));
}

/** Подпись янтарной плашки на карточке: одно изменение — с типом и временем, несколько — со счётчиком. */
export function changeBadge(alerts: readonly ChangeAlert[]): string {
  if (!alerts.length) return '';
  if (alerts.length > 1) return `Изменено (${alerts.length})`;
  return `Изменено · ${alerts[0].group} · ${hhmm(alerts[0].at)}`;
}
