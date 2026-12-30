// Резервная копия базы модуля одним JSON-файлом и восстановление «только добавить недостающее». Без базы и без сети — чистая логика.
import { clinicClock, dayKeyFor } from './day';

export const BACKUP_FORMAT = 'icu-backup';
/** Версия схемы базы (Dexie), с которой сделан файл. Файл из более новой схемы не принимаем. */
export const SCHEMA_VERSION = 6;
export const BACKUP_TABLES = ['patients', 'days', 'prescriptions', 'events', 'infEvents', 'outcomes', 'edits', 'normSets', 'refSets'] as const;
export type BackupTable = typeof BACKUP_TABLES[number] | 'photos';
export const TABLE_LABELS: Record<BackupTable, string> = {
  patients: 'Пациенты', days: 'Сутки (листы)', prescriptions: 'Назначения', events: 'Отметки', infEvents: 'Записи инфузий', outcomes: 'Исходы',
  edits: 'Журнал правок', normSets: 'Нормы (версии)', refSets: 'Справочники (версии)', photos: 'Фото',
};
export type Rec = { id: string; [k: string]: unknown };
export interface BackupFile {
  format: typeof BACKUP_FORMAT; schemaVersion: number; app: 'icu-chart'; exportedAt: string; deviceId: string; includesPhotos: boolean;
  counts: Partial<Record<BackupTable, number>>; tables: Partial<Record<BackupTable, Rec[]>>;
}

export function buildBackup(tables: Partial<Record<BackupTable, Rec[]>>, o: { exportedAt: string; deviceId: string; includePhotos: boolean }): BackupFile {
  const out: Partial<Record<BackupTable, Rec[]>> = {}; const counts: Partial<Record<BackupTable, number>> = {};
  const names: BackupTable[] = o.includePhotos ? [...BACKUP_TABLES, 'photos'] : [...BACKUP_TABLES];
  for (const t of names) { out[t] = tables[t] ?? []; counts[t] = out[t]!.length; }
  return { format: BACKUP_FORMAT, schemaVersion: SCHEMA_VERSION, app: 'icu-chart', exportedAt: o.exportedAt, deviceId: o.deviceId, includesPhotos: o.includePhotos, counts, tables: out };
}
const p2 = (n: number) => String(n).padStart(2, '0');
export function backupFileName(d: Date, withPhotos = false): string {
  return `icu-backup-${clinicClock(d).getFullYear()}-${p2(clinicClock(d).getMonth() + 1)}-${p2(clinicClock(d).getDate())}-${p2(clinicClock(d).getHours())}${p2(clinicClock(d).getMinutes())}${withPhotos ? '-photos' : ''}.json`;
}

export type ParseResult = { ok: true; file: BackupFile; warnings: string[] } | { ok: false; error: string };
export function parseBackup(text: string): ParseResult {
  let raw: unknown;
  try { raw = JSON.parse(text); } catch { return { ok: false, error: 'Это не файл резервной копии: не читается как JSON.' }; }
  const o = raw as Partial<BackupFile> | null;
  if (!o || typeof o !== 'object' || o.format !== BACKUP_FORMAT) return { ok: false, error: 'Это не файл резервной копии ОРИТ (нет метки формата icu-backup).' };
  if (typeof o.schemaVersion !== 'number' || !Number.isFinite(o.schemaVersion) || o.schemaVersion < 1) return { ok: false, error: 'В файле нет версии схемы.' };
  if (o.schemaVersion > SCHEMA_VERSION) return { ok: false, error: `Файл сделан более новой версией модуля (схема ${o.schemaVersion}, эта версия понимает до ${SCHEMA_VERSION}). Обновите модуль и повторите.` };
  if (!o.tables || typeof o.tables !== 'object') return { ok: false, error: 'В файле нет таблиц.' };
  const warnings: string[] = []; const tables: Partial<Record<BackupTable, Rec[]>> = {}; const counts: Partial<Record<BackupTable, number>> = {};
  for (const t of [...BACKUP_TABLES, 'photos'] as BackupTable[]) {
    const v = (o.tables as Record<string, unknown>)[t];
    if (v === undefined) continue;
    if (!Array.isArray(v)) return { ok: false, error: `Таблица «${TABLE_LABELS[t]}» в файле повреждена.` };
    const good = v.filter((r): r is Rec => !!r && typeof r === 'object' && typeof (r as Rec).id === 'string' && (r as Rec).id !== '');
    if (good.length !== v.length) warnings.push(`«${TABLE_LABELS[t]}»: ${v.length - good.length} записей без id пропущено.`);
    tables[t] = good; counts[t] = good.length;
  }
  return { ok: true, warnings, file: { format: BACKUP_FORMAT, schemaVersion: o.schemaVersion, app: 'icu-chart', exportedAt: String(o.exportedAt ?? ''), deviceId: String(o.deviceId ?? ''), includesPhotos: !!tables.photos, counts, tables } };
}

export interface TablePlan { table: BackupTable; total: number; add: number; have: number }
export interface ImportPlan { rows: TablePlan[]; toAdd: Partial<Record<BackupTable, Rec[]>>; totalAdd: number }
/** Что будет добавлено: только записи, id которых в базе нет. Существующие не меняются. */
export function planImport(file: BackupFile, existing: Partial<Record<BackupTable, ReadonlySet<string>>>): ImportPlan {
  const rows: TablePlan[] = []; const toAdd: Partial<Record<BackupTable, Rec[]>> = {}; let totalAdd = 0;
  for (const t of [...BACKUP_TABLES, 'photos'] as BackupTable[]) {
    const list = file.tables[t]; if (!list) continue;
    const have = existing[t] ?? new Set<string>(); const seen = new Set<string>();
    const add = list.filter(r => { if (have.has(r.id) || seen.has(r.id)) return false; seen.add(r.id); return true; });
    toAdd[t] = add; totalAdd += add.length;
    rows.push({ table: t, total: list.length, add: add.length, have: list.length - add.length });
  }
  return { rows, toAdd, totalAdd };
}

// ── Плашка «Сделать резервную копию» ──
export const BACKUP_MAX_AGE_MS = 12 * 3600_000;
/** Нужна ли копия: на этом устройстве копии ещё не было, или с последней прошло больше 12 часов, или началась новая смена (граница 12:00, как у суток листа). */
export function backupDue(last: Date | null, now: Date): boolean {
  if (!last) return true;
  if (now.getTime() - last.getTime() > BACKUP_MAX_AGE_MS) return true;
  return dayKeyFor(now) !== dayKeyFor(last);
}
/** Плашка видна, если копия нужна, в базе есть пациенты и плашку не скрыли в этой смене. */
export function bannerVisible(o: { last: Date | null; now: Date; dismissedShift: string | null; hasData: boolean }): boolean {
  if (!o.hasData) return false;
  if (o.dismissedShift === dayKeyFor(o.now)) return false;
  return backupDue(o.last, o.now);
}
export const shiftKey = (d: Date) => dayKeyFor(d);
