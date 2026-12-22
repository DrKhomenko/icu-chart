// Защита от дублей карт/суток и подсчёт клинических записей перед скрытием дубля.
import type { InfEvent, MarkEvent, Outcome, Patient, PatientDay, Photo, Prescription } from '../db/db';
import { activeOutcome } from './outcome';

export interface DuplicateCandidate {
  code?: string;
  name?: string;
  ownerName?: string;
  species?: string;
}

export interface RecordCollections {
  events: readonly MarkEvent[];
  prescriptions: readonly Prescription[];
  infEvents: readonly InfEvent[];
  photos: readonly Photo[];
}

export function normalizeCode(s?: string): string {
  return (s ?? '').trim().toLowerCase();
}

export function normalizeText(s?: string): string {
  return (s ?? '').trim().toLowerCase().replace(/ё/g, 'е').replace(/\s+/g, ' ');
}

export function isArchivedPatient(p?: Pick<Patient, 'archivedAt'> | null): boolean {
  return Boolean(p?.archivedAt);
}

export function isArchivedDay(d?: Pick<PatientDay, 'archivedAt'> | null): boolean {
  return Boolean(d?.archivedAt);
}

/** Детерминированный ID для новых суток: два устройства до синка сойдутся в один лист. */
export function deterministicDayId(patientId: string, date: string): string {
  return `day:${patientId}:${date}`;
}

/**
 * Ищет возможные дубли среди активных/запланированных (не архивных и не закрытых исходом) пациентов:
 * - совпадение по номеру карты code (если задан, trim/lowercase), ИЛИ
 * - совпадение по связке name + ownerName (trim, lowercase, ё→е), если оба заполнены,
 *   либо name + species, если ownerName пустой.
 */
export function findDuplicatePatients(
  patients: readonly Patient[],
  outcomes: readonly Outcome[],
  candidate: DuplicateCandidate,
): Patient[] {
  const candCode = normalizeCode(candidate.code);
  const candName = normalizeText(candidate.name);
  const candOwner = normalizeText(candidate.ownerName);
  const candSpecies = normalizeText(candidate.species);
  if (!candCode && !candName) return [];

  const byCode: Patient[] = [];
  const byName: Patient[] = [];
  const seen = new Set<string>();

  for (const p of patients) {
    if (p.archivedAt) continue;
    if (activeOutcome(outcomes.filter(o => o.patientId === p.id))) continue;

    const codeMatch = Boolean(candCode && normalizeCode(p.code) === candCode);
    const pName = normalizeText(p.name);
    const nameMatch = Boolean(
      candName && pName === candName && (
        candOwner
          ? normalizeText(p.ownerName) === candOwner
          : (!candSpecies || normalizeText(p.species) === candSpecies)
      ),
    );

    if (codeMatch && !seen.has(p.id)) {
      seen.add(p.id);
      byCode.push(p);
    } else if (nameMatch && !seen.has(p.id)) {
      seen.add(p.id);
      byName.push(p);
    }
  }
  return [...byCode, ...byName];
}

/** Число непустых клинических записей на конкретном листе суток. */
export function countDayRecords(dayId: string, data: RecordCollections): number {
  const ev = data.events.filter(e => e.patientDayId === dayId && e.status !== 'void').length;
  const rx = data.prescriptions.filter(r => r.patientDayId === dayId && !r.cancelledAt).length;
  const inf = data.infEvents.filter(e => e.patientDayId === dayId && !e.voidedAt).length;
  const ph = data.photos.filter(p => p.patientDayId === dayId && !p.voidedAt).length;
  return ev + rx + inf + ph;
}

/** Число непустых клинических записей по всей карте пациента (по всем его листам суток). */
export function countPatientRecords(patientId: string, dayIds: readonly string[], data: RecordCollections): number {
  const ids = new Set(dayIds);
  const ev = data.events.filter(e => ids.has(e.patientDayId) && e.status !== 'void').length;
  const rx = data.prescriptions.filter(r => ids.has(r.patientDayId) && !r.cancelledAt).length;
  const inf = data.infEvents.filter(e => (e.patientId === patientId || ids.has(e.patientDayId)) && !e.voidedAt).length;
  const ph = data.photos.filter(p => (p.patientId === patientId || ids.has(p.patientDayId)) && !p.voidedAt).length;
  return ev + rx + inf + ph;
}
