import { describe, expect, it } from 'vitest';
import { BACKUP_FORMAT, SCHEMA_VERSION, backupDue, backupFileName, bannerVisible, buildBackup, parseBackup, planImport } from './backup';

const t = (y: number, mo: number, d: number, h: number, mi = 0) => new Date(Date.UTC(y, mo - 1, d, h, mi) - 3 * 3600000);

describe('файл резервной копии', () => {
  it('содержит версию схемы, дату, счётчики; фото только по галочке', () => {
    const tables = { patients: [{ id: 'p1' }], days: [{ id: 'd1' }, { id: 'd2' }], photos: [{ id: 'f1' }] };
    const a = buildBackup(tables, { exportedAt: '2026-11-27T06:00:00.000Z', deviceId: 'dev', includePhotos: false });
    expect(a).toMatchObject({ format: BACKUP_FORMAT, schemaVersion: SCHEMA_VERSION, exportedAt: '2026-11-27T06:00:00.000Z', includesPhotos: false });
    expect(a.counts.days).toBe(2);
    expect(a.tables.photos).toBeUndefined();
    for (const k of ['patients', 'days', 'prescriptions', 'events', 'infEvents', 'outcomes', 'edits', 'normSets', 'refSets']) expect(a.tables).toHaveProperty(k);
    const b = buildBackup(tables, { exportedAt: 'x', deviceId: 'dev', includePhotos: true });
    expect(b.tables.photos).toHaveLength(1);
    expect(backupFileName(t(2026, 11, 27, 9, 5))).toBe('icu-backup-2026-11-27-0905.json');
    expect(backupFileName(t(2026, 11, 27, 9, 5), true)).toBe('icu-backup-2026-11-27-0905-photos.json');
  });
  it('читает свой файл и отвергает чужой, битый и из более новой схемы', () => {
    const f = buildBackup({ patients: [{ id: 'p1' }, { id: '' }, { x: 1 } as never] }, { exportedAt: 'x', deviceId: 'd', includePhotos: false });
    const ok = parseBackup(JSON.stringify(f));
    expect(ok.ok).toBe(true);
    if (ok.ok) { expect(ok.file.tables.patients).toHaveLength(1); expect(ok.warnings[0]).toMatch(/2 записей без id/); }
    expect(parseBackup('не json')).toMatchObject({ ok: false });
    expect(parseBackup('{"format":"other"}')).toMatchObject({ ok: false });
    expect(parseBackup(JSON.stringify({ ...f, schemaVersion: SCHEMA_VERSION + 1 }))).toMatchObject({ ok: false, error: expect.stringMatching(/более новой/) });
    expect(parseBackup(JSON.stringify({ ...f, tables: { patients: {} } }))).toMatchObject({ ok: false });
    expect(parseBackup('null')).toMatchObject({ ok: false });
  });
  it('предпросмотр: добавляются только отсутствующие id, повторы в файле не удваиваются', () => {
    const f = buildBackup({ patients: [{ id: 'a' }, { id: 'b' }, { id: 'b' }], events: [{ id: 'e1' }] }, { exportedAt: 'x', deviceId: 'd', includePhotos: false });
    const plan = planImport(f, { patients: new Set(['a']), events: new Set() });
    expect(plan.rows.find(r => r.table === 'patients')).toMatchObject({ total: 3, add: 1, have: 2 });
    expect(plan.toAdd.patients!.map(r => r.id)).toEqual(['b']);
    expect(plan.totalAdd).toBe(2);
  });
});

describe('плашка резервной копии', () => {
  it('нужна: копии не было; прошло больше 12 часов; началась новая смена (12:00)', () => {
    expect(backupDue(null, t(2026, 11, 27, 9))).toBe(true);
    expect(backupDue(t(2026, 11, 27, 13), t(2026, 11, 27, 22))).toBe(false);          // 9 ч, та же смена
    expect(backupDue(t(2026, 11, 27, 12, 5), t(2026, 11, 28, 0, 6))).toBe(true);      // 12 ч 1 мин
    expect(backupDue(t(2026, 11, 27, 11, 0), t(2026, 11, 27, 12, 0))).toBe(true);     // 1 ч, но пробило 12:00
    expect(backupDue(t(2026, 11, 27, 11, 58), t(2026, 11, 27, 11, 59))).toBe(false);
    expect(backupDue(t(2026, 11, 27, 23, 0), t(2026, 11, 28, 9, 0))).toBe(false);     // 10 ч, до 12:00 следующей смены
    expect(backupDue(t(2026, 11, 27, 23, 0), t(2026, 11, 28, 12, 0))).toBe(true);
  });
  it('скрытие действует до следующей смены; без пациентов плашки нет', () => {
    const now = t(2026, 11, 27, 9);
    expect(bannerVisible({ last: null, now, dismissedShift: null, hasData: true })).toBe(true);
    expect(bannerVisible({ last: null, now, dismissedShift: '2026-11-26', hasData: true })).toBe(false); // 09:00 — ещё смена 26.11
    expect(bannerVisible({ last: null, now: t(2026, 11, 27, 12, 1), dismissedShift: '2026-11-26', hasData: true })).toBe(true);
    expect(bannerVisible({ last: null, now, dismissedShift: null, hasData: false })).toBe(false);
    expect(bannerVisible({ last: t(2026, 11, 27, 8), now, dismissedShift: null, hasData: true })).toBe(false);
  });
});
