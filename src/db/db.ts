import Dexie, { type Table } from 'dexie';
import type { MonValue } from '../core/carry';
import type { MarkStatus } from '../core/state';

export interface Patient { id: string; code: string; name: string; species: string; createdAt: string; deviceId: string }
export interface Catheter { type: string; size: string; placedOn: string }
export interface RowFreq { everyH: number | null; fromHour: number | null }
export interface Infusion { solution: string; rate: string; additives: string }
export interface Diet { diet: string; dailyVolume: string; feedings: string; portion: string; percentRer: string; water: string }
export interface PatientDay {
  id: string; patientId: string; date: string; hospitalDay: string; doctor: string; problems: string;
  status: string; attention: string; severity?: '' | 'red' | 'yellow' | 'green'; catheter: Catheter; rowFreq: Record<string, RowFreq>;
  infusion: Infusion; diet: Diet; createdAt: string; deviceId: string;
}
export interface Prescription {
  id: string; patientDayId: string; drug: string; concentration: string; concUnit: string; doseMgKg: string;
  route: string; frequency: string; slots: number[]; windowMin: number | null; prescribedBy: string;
  createdAt: string; deviceId: string; cancelledAt: string | null; cancelledBy: string | null;
}
export type EventKind = 'rx' | 'mon' | 'weight' | 'lab';
/** Отметка — только добавление, ничего не перезаписывается (готово к синхронизации нескольких устройств). */
export interface MarkEvent {
  id: string; patientDayId: string; kind: EventKind; rowId: string; slot: number; time: string;
  value: MonValue | null; status: MarkStatus; reason?: string; carried?: boolean;
  authorInitials: string; createdAt: string; deviceId: string;
}
export interface EditLog { id: string; entity: string; entityId: string; patientDayId: string; field: string; oldValue: string; newValue: string; authorInitials: string; at: string; deviceId: string }

class IcuDb extends Dexie {
  patients!: Table<Patient, string>;
  days!: Table<PatientDay, string>;
  prescriptions!: Table<Prescription, string>;
  events!: Table<MarkEvent, string>;
  edits!: Table<EditLog, string>;
  constructor() {
    super('icu-chart');
    this.version(1).stores({
      patients: 'id, code',
      days: 'id, patientId, date',
      prescriptions: 'id, patientDayId',
      events: 'id, patientDayId, [patientDayId+kind], createdAt',
      edits: 'id, patientDayId, entityId, at',
    });
  }
}
export const db = new IcuDb();

export const uuid = () => (globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(16).slice(2)}`);
export const nowIso = () => new Date().toISOString();
export function deviceId(): string {
  try { let d = localStorage.getItem('icu.deviceId'); if (!d) { d = uuid(); localStorage.setItem('icu.deviceId', d); } return d; } catch { return 'test-device'; }
}

export const emptyDay = (patientId: string, date: string): PatientDay => ({
  id: uuid(), patientId, date, hospitalDay: '1', doctor: '', problems: '', status: '', attention: '', severity: '',
  catheter: { type: '', size: '', placedOn: '' }, rowFreq: {},
  infusion: { solution: '', rate: '', additives: '' },
  diet: { diet: '', dailyVolume: '', feedings: '', portion: '', percentRer: '', water: '' },
  createdAt: nowIso(), deviceId: deviceId(),
});

export async function createPatientDay(p: { code: string; name: string; species: string }, date: string, header: Partial<PatientDay>): Promise<PatientDay> {
  const patient: Patient = { id: uuid(), code: p.code, name: p.name, species: p.species, createdAt: nowIso(), deviceId: deviceId() };
  const day = { ...emptyDay(patient.id, date), ...header };
  await db.transaction('rw', db.patients, db.days, async () => { await db.patients.add(patient); await db.days.add(day); });
  return day;
}

/** Следующие сутки: шапка копируется, день стационара +1. Перенос назначений — этап 4. */
export async function createNextDay(prev: PatientDay, date: string): Promise<PatientDay> {
  const n = Number(prev.hospitalDay);
  const day: PatientDay = { ...prev, id: uuid(), date, hospitalDay: isFinite(n) && prev.hospitalDay ? String(n + 1) : '', severity: '', createdAt: nowIso(), deviceId: deviceId() };
  await db.days.add(day);
  return day;
}

export async function addEvent(e: Omit<MarkEvent, 'id' | 'createdAt' | 'deviceId'>): Promise<MarkEvent> {
  const ev: MarkEvent = { ...e, id: uuid(), createdAt: nowIso(), deviceId: deviceId() };
  await db.events.add(ev);
  return ev;
}

const str = (v: unknown) => v == null ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v);
/** Изменить поля записи и записать каждое изменение в журнал правок. */
export async function updateWithLog<T extends { id: string }>(table: Table<T, string>, entity: string, patientDayId: string, rec: T, patch: Partial<T>, authorInitials: string): Promise<number> {
  const logs: EditLog[] = [];
  for (const [k, v] of Object.entries(patch)) {
    const old = (rec as Record<string, unknown>)[k];
    if (str(old) === str(v)) continue;
    logs.push({ id: uuid(), entity, entityId: rec.id, patientDayId, field: k, oldValue: str(old), newValue: str(v), authorInitials, at: nowIso(), deviceId: deviceId() });
  }
  if (!logs.length) return 0;
  await db.transaction('rw', table, db.edits, async () => {
    await table.update(rec.id, patch as never);
    await db.edits.bulkAdd(logs);
  });
  return logs.length;
}

// Инициалы ассистента хранятся только на этом устройстве.
export function getInitialsList(): string[] { try { return JSON.parse(localStorage.getItem('icu.initials') || '[]'); } catch { return []; } }
export function setInitialsList(l: string[]) { localStorage.setItem('icu.initials', JSON.stringify(l)); }
export function getCurrentInitials(): string { try { return localStorage.getItem('icu.me') || ''; } catch { return ''; } }
export function setCurrentInitials(s: string) { localStorage.setItem('icu.me', s); }
/** Окно выполнения по умолчанию, мин. Пусто — весь час клетки. */
export function getDefaultWindow(): number | null { try { const v = localStorage.getItem('icu.windowMin'); return v ? Number(v) || null : null; } catch { return null; } }
export function setDefaultWindow(v: number | null) { if (v) localStorage.setItem('icu.windowMin', String(v)); else localStorage.removeItem('icu.windowMin'); }
