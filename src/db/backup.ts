import type { Table } from 'dexie';
import { db, deviceId, markRaw, nowIso, uuid } from './db';
import { notifyLocalChange } from '../sync/bus';
import { BACKUP_TABLES, backupFileName, buildBackup, parseBackup, planImport, shiftKey, type BackupFile, type BackupTable, type ImportPlan, type Rec } from '../core/backup';

const LAST = 'icu.lastBackupAt', DISMISS = 'icu.backupDismissed';
const mem: Record<string, string> = {};
const get = (k: string): string | null => { try { return localStorage.getItem(k) ?? mem[k] ?? null; } catch { return mem[k] ?? null; } };
const set = (k: string, v: string) => { mem[k] = v; try { localStorage.setItem(k, v); } catch { /* нет хранилища */ } };
export function getLastBackupAt(): Date | null { const v = get(LAST); const t = v ? Date.parse(v) : NaN; return Number.isFinite(t) ? new Date(t) : null; }
export function setLastBackupAt(d: Date) { set(LAST, d.toISOString()); }
export const getDismissedShift = (): string | null => get(DISMISS);
export function dismissBackupBanner(now = new Date()) { set(DISMISS, shiftKey(now)); }

const tbl = (t: BackupTable) => (db as unknown as Record<string, Table<Rec, string>>)[t];

/** Собрать файл резервной копии из базы и отметить, что копия сделана. */
export async function exportBackup(includePhotos: boolean, now = new Date()): Promise<{ text: string; name: string; file: BackupFile }> {
  const tables: Partial<Record<BackupTable, Rec[]>> = {};
  for (const t of BACKUP_TABLES) tables[t] = await tbl(t).toArray();
  if (includePhotos) tables.photos = await tbl('photos').toArray();
  const file = buildBackup(tables, { exportedAt: now.toISOString(), deviceId: deviceId(), includePhotos });
  return { text: JSON.stringify(file), name: backupFileName(now, includePhotos), file };
}
export function downloadText(name: string, text: string) {
  const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
  const a = document.createElement('a'); a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}
/** Скачать копию одним нажатием и запомнить время. */
export async function downloadBackup(includePhotos = false): Promise<{ name: string; counts: BackupFile['counts'] }> {
  const { text, name, file } = await exportBackup(includePhotos);
  downloadText(name, text);
  setLastBackupAt(new Date());
  return { name, counts: file.counts };
}

export async function previewImport(text: string): Promise<{ ok: true; file: BackupFile; plan: ImportPlan; warnings: string[] } | { ok: false; error: string }> {
  const r = parseBackup(text);
  if (!r.ok) return r;
  const existing: Partial<Record<BackupTable, Set<string>>> = {};
  for (const t of [...BACKUP_TABLES, 'photos'] as BackupTable[]) if (r.file.tables[t]) existing[t] = new Set((await tbl(t).toCollection().primaryKeys()) as string[]);
  return { ok: true, file: r.file, plan: planImport(r.file, existing), warnings: r.warnings };
}
/** Добавить недостающие записи по id. Существующие не перезаписываются; одна запись о восстановлении — в журнал правок. */
export async function applyImport(file: BackupFile, by: string): Promise<{ added: number }> {
  const plan = await previewImport(JSON.stringify(file));
  if (!plan.ok) throw new Error(plan.error);
  const names = plan.plan.rows.map(r => r.table);
  const scope: Table<any, string>[] = [...names.map(tbl), db.edits];
  await db.transaction('rw', scope, async () => {
    markRaw();
    for (const t of names) { const rows = plan.plan.toAdd[t] ?? []; if (rows.length) await tbl(t).bulkAdd(rows); }
    if (plan.plan.totalAdd) {
      const at = nowIso();
      await db.edits.add({ id: uuid(), entity: 'база', entityId: '', patientDayId: '', field: 'восстановление из файла', oldValue: '', newValue: `добавлено записей: ${plan.plan.totalAdd}; файл от ${file.exportedAt}`, authorInitials: by, at, deviceId: deviceId(), updatedAt: at } as never);
    }
  });
  // Транзакция с markRaw не шлёт сигнал сама: восстановленные записи должны попасть в очередь отправки.
  if (plan.plan.totalAdd) notifyLocalChange();
  return { added: plan.plan.totalAdd };
}
