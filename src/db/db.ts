import Dexie, { type Table } from 'dexie';
import type { MonValue } from '../core/carry';
import type { MarkStatus } from '../core/state';
import { DEFAULT_FREQS, type Freq, type FreqKind } from '../core/freq';
import { diffDrugs, diffFreqs, diffRoutes, mergeNorms, type Drug, type ParsedRef } from '../core/reference';
import { diffNorms, emptyNorms, type Flag, type NormSet, type NormsData } from '../core/norms';

export interface Patient { id: string; code: string; name: string; species: string; createdAt: string; deviceId: string }
export interface Catheter { type: string; size: string; placedOn: string }
export interface RowFreq { everyH: number | null; fromHour: number | null }
export interface Infusion { solution: string; rate: string; additives: string }
export interface Diet { diet: string; dailyVolume: string; feedings: string; portion: string; percentRer: string; water: string }
export interface PatientDay {
  id: string; patientId: string; date: string; hospitalDay: string; doctor: string; problems: string;
  status: string; attention: string; severity?: '' | 'red' | 'yellow' | 'green'; normGroup?: '' | 'dog' | 'cat' | 'puppy' | 'kitten'; catheter: Catheter; rowFreq: Record<string, RowFreq>;
  infusion: Infusion; diet: Diet; createdAt: string; deviceId: string;
}
export interface Prescription {
  id: string; patientDayId: string; drug: string; concentration: string; concUnit: string; doseMgKg: string;
  route: string; frequency: string; freqKind?: FreqKind; slots: number[]; windowMin: number | null; prescribedBy: string;
  createdAt: string; deviceId: string; cancelledAt: string | null; cancelledBy: string | null;
}
export type EventKind = 'rx' | 'mon' | 'weight' | 'lab';
/** Отметка — только добавление, ничего не перезаписывается (готово к синхронизации нескольких устройств). */
export interface MarkEvent {
  id: string; patientDayId: string; kind: EventKind; rowId: string; slot: number; time: string;
  value: MonValue | null; status: MarkStatus; reason?: string; carried?: boolean;
  /** Выход за норму, посчитанный в момент записи, и версия норм, по которой считали. Не пересчитывается. */
  flags?: Record<string, Flag>; normsVersionId?: string;
  authorInitials: string; createdAt: string; deviceId: string;
}
export interface EditLog { id: string; entity: string; entityId: string; patientDayId: string; field: string; oldValue: string; newValue: string; authorInitials: string; at: string; deviceId: string }

/** Справочник препаратов / путей: каждая правка — новая версия целиком. */
export interface RefSet { id: string; kind: 'drugs' | 'routes' | 'freqs'; version: number; createdAt: string; authorInitials: string; deviceId: string; items: Drug[] | string[] | Freq[] }

class IcuDb extends Dexie {
  patients!: Table<Patient, string>;
  days!: Table<PatientDay, string>;
  prescriptions!: Table<Prescription, string>;
  events!: Table<MarkEvent, string>;
  edits!: Table<EditLog, string>;
  normSets!: Table<NormSet, string>;
  refSets!: Table<RefSet, string>;
  constructor() {
    super('icu-chart');
    this.version(1).stores({
      patients: 'id, code',
      days: 'id, patientId, date',
      prescriptions: 'id, patientDayId',
      events: 'id, patientDayId, [patientDayId+kind], createdAt',
      edits: 'id, patientDayId, entityId, at',
    });
    this.version(2).stores({ normSets: 'id, version' });
    this.version(3).stores({ refSets: 'id, kind, version' });
  }
}
export const db = new IcuDb();

export const uuid = () => (globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(16).slice(2)}`);
export const nowIso = () => new Date().toISOString();
export function deviceId(): string {
  try { let d = localStorage.getItem('icu.deviceId'); if (!d) { d = uuid(); localStorage.setItem('icu.deviceId', d); } return d; } catch { return 'test-device'; }
}

export const emptyDay = (patientId: string, date: string): PatientDay => ({
  id: uuid(), patientId, date, hospitalDay: '1', doctor: '', problems: '', status: '', attention: '', severity: '', normGroup: '',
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

export async function latestNorms(): Promise<NormSet | undefined> { return db.normSets.orderBy('version').last(); }
/** Любая правка норм — новая версия целиком (старые версии не меняются); изменения идут в журнал. null — менять нечего. */
export async function saveNorms(data: NormsData, authorInitials: string): Promise<NormSet | null> {
  const prev = await latestNorms();
  const changes = diffNorms(prev?.data ?? emptyNorms(), data);
  if (!changes.length) return null;
  const set: NormSet = { id: uuid(), version: (prev?.version ?? 0) + 1, createdAt: nowIso(), authorInitials, deviceId: deviceId(), data: JSON.parse(JSON.stringify(data)) };
  await db.transaction('rw', db.normSets, db.edits, async () => {
    await db.normSets.add(set);
    await db.edits.bulkAdd(changes.map(c => ({ id: uuid(), entity: 'нормы', entityId: set.id, patientDayId: '', field: c.field, oldValue: c.oldValue, newValue: c.newValue, authorInitials, at: set.createdAt, deviceId: set.deviceId })));
  });
  return set;
}

export async function latestRef<K extends 'drugs' | 'routes' | 'freqs'>(kind: K): Promise<(K extends 'drugs' ? Drug[] : K extends 'freqs' ? Freq[] : string[]) | null> {
  const all = await db.refSets.where('kind').equals(kind).sortBy('version');
  const last = all[all.length - 1];
  return last ? (last.items as never) : null;
}
export async function currentReference(): Promise<{ norms: NormsData; drugs: Drug[]; routes: string[]; frequencies: Freq[]; normsVersion: number | null }> {
  const n = await latestNorms();
  return { norms: n?.data ?? emptyNorms(), drugs: (await latestRef('drugs')) ?? [], routes: (await latestRef('routes')) ?? [], frequencies: (await latestRef('freqs')) ?? DEFAULT_FREQS.map(x => ({ ...x, fixedHours: [...x.fixedHours] })), normsVersion: n?.version ?? null };
}
/** Применить разобранный файл: нормы — новая версия норм, списки — новые версии; всё пишется в журнал правок. */
export async function applyReference(imp: ParsedRef, authorInitials: string): Promise<{ normsVersion: number | null; changes: number }> {
  const cur = await currentReference();
  let changes = 0, normsVersion: number | null = null;
  if (imp.norms) { const set = await saveNorms(mergeNorms(cur.norms, imp.norms), authorInitials); if (set) { normsVersion = set.version; changes += diffNorms(cur.norms, set.data).length; } }
  const at = nowIso();
  const addList = async (kind: 'drugs' | 'routes' | 'freqs', items: Drug[] | string[] | Freq[], log: { field: string; o: string; n: string }[]) => {
    if (!log.length) return;
    const prev = await db.refSets.where('kind').equals(kind).sortBy('version');
    const set: RefSet = { id: uuid(), kind, version: (prev[prev.length - 1]?.version ?? 0) + 1, createdAt: at, authorInitials, deviceId: deviceId(), items: JSON.parse(JSON.stringify(items)) };
    await db.transaction('rw', db.refSets, db.edits, async () => {
      await db.refSets.add(set);
      await db.edits.bulkAdd(log.map(l => ({ id: uuid(), entity: kind === 'drugs' ? 'препараты' : kind === 'freqs' ? 'кратности' : 'пути введения', entityId: set.id, patientDayId: '', field: l.field, oldValue: l.o, newValue: l.n, authorInitials, at, deviceId: set.deviceId })));
    });
    changes += log.length;
  };
  if (imp.drugs) {
    const d = diffDrugs(cur.drugs, imp.drugs);
    await addList('drugs', imp.drugs, [...d.added.map(x => ({ field: x, o: '', n: 'добавлен' })), ...d.removed.map(x => ({ field: x, o: 'был', n: 'удалён' })), ...d.changed.map(x => ({ field: x, o: 'изменён', n: 'изменён' }))]);
  }
  if (imp.routes) {
    const d = diffRoutes(cur.routes, imp.routes);
    await addList('routes', imp.routes, [...d.added.map(x => ({ field: x, o: '', n: 'добавлен' })), ...d.removed.map(x => ({ field: x, o: 'был', n: 'удалён' }))]);
  }
  if (imp.frequencies) {
    const d = diffFreqs(cur.frequencies, imp.frequencies);
    await addList('freqs', imp.frequencies, [...d.added.map(x => ({ field: x, o: '', n: 'добавлена' })), ...d.removed.map(x => ({ field: x, o: 'была', n: 'удалена' })), ...d.changed.map(x => ({ field: x, o: 'изменена', n: 'изменена' }))]);
  }
  return { normsVersion, changes };
}
