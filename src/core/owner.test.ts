import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import { createPatientDay, db, updateWithLog } from '../db/db';
import { applyImport, exportBackup, previewImport } from '../db/backup';
import { IcuDb, installStampHooks } from '../db/db';
import { syncOnce } from '../sync/engine';
import { compareVersions, type RemoteRow } from '../sync/core';
import type { SyncClient } from '../sync/client';
import { buildPrintSheet, modelOwnerKeys } from './print';
import { patientSnapshot } from '../db/anesthesia';
import { anesthesiaBase, startUrl } from './anesLink';

const DATE = '2026-12-09';
const NOW = new Date(Date.UTC(2026, 11, 9, 15, 0) - 3 * 3600000);

/** Сервер в памяти с теми же правилами, что у icu-sync: хранится весь объект data, принимается только более новая версия. */
function fakeServer() {
  const rows = new Map<string, RemoteRow & { server_updated_at: string }>(); let tick = 0;
  const client: SyncClient = {
    async push(batch) {
      for (const r of batch) {
        const k = `${r.tbl}:${r.id}`, cur = rows.get(k);
        if (cur && compareVersions({ ms: Date.parse(cur.updated_at), dev: cur.device_id }, { ms: Date.parse(r.updated_at), dev: r.device_id }) >= 0) continue;
        rows.set(k, { ...r, data: JSON.parse(JSON.stringify(r.data)), server_updated_at: new Date(Date.UTC(2026, 11, 9) + (++tick) * 1000).toISOString() });
      }
      return [];
    },
    async pull({ limit }) { return [...rows.values()].slice(0, limit); },
  };
  return { rows, client };
}

beforeEach(async () => { await Promise.all(db.tables.map(t => t.clear())); });

describe('поле «Владелец» у пациента ОРИТ', () => {
  it('необязательно: без владельца поле не создаётся, с владельцем — сохраняется', async () => {
    const a = await createPatientDay({ code: 'К-1', name: 'Честер', species: 'кошка' }, DATE, {});
    expect('ownerName' in (await db.patients.get(a.patientId))!).toBe(false);
    const b = await createPatientDay({ code: 'К-2', name: 'Мурка', species: 'кошка', ownerName: 'Иванова М.' }, DATE, {});
    expect((await db.patients.get(b.patientId))!.ownerName).toBe('Иванова М.');
  });

  it('правка владельца в шапке пишется в журнал правок; старая запись без поля правится без ошибок', async () => {
    const d = await createPatientDay({ code: '', name: 'Бакс', species: 'собака' }, DATE, {});
    const p = (await db.patients.get(d.patientId))!;
    await updateWithLog(db.patients, 'пациент', d.id, p, { name: p.name, ownerName: 'Петров' }, 'АК');
    expect((await db.patients.get(d.patientId))!.ownerName).toBe('Петров');
    const logs = await db.edits.where('patientDayId').equals(d.id).toArray();
    expect(logs.map(l => [l.field, l.oldValue, l.newValue])).toEqual([['ownerName', '', 'Петров']]);
  });

  it('PDF: владелец в модели листа, если записан; без владельца — пусто', async () => {
    const d = await createPatientDay({ code: 'С-1', name: 'Бакс', species: 'собака', ownerName: 'Петров П.' }, DATE, {});
    const patient = (await db.patients.get(d.patientId))!;
    const m = buildPrintSheet({ day: d, patient, rxs: [], events: [], infEvents: [], outcome: null, now: NOW, generatedAt: NOW, defaultWindow: null });
    expect(m.ownerName).toBe('Петров П.');
    const m2 = buildPrintSheet({ day: d, patient: { ...patient, ownerName: undefined }, rxs: [], events: [], infEvents: [], outcome: null, now: NOW, generatedAt: NOW, defaultWindow: null });
    expect(m2.ownerName).toBe('');
    expect(modelOwnerKeys(m)).toEqual([]);   // контактов (телефон, адрес) по-прежнему нет
  });

  it('снимок для наркозной карты и ссылка: владелец передаётся параметром own; без владельца параметра нет', async () => {
    const d = await createPatientDay({ code: 'К-2', name: 'Мурка', species: 'кошка', ownerName: 'Иванова М.' }, DATE, {});
    const p = (await db.patients.get(d.patientId))!;
    const snap = patientSnapshot(p, d, []);
    expect(snap.owner).toBe('Иванова М.');
    const base = anesthesiaBase('https://icu.152-234-212-35.sslip.io/icu-chart/');
    const u = startUrl(base, { linkId: 'L1', patientId: d.patientId, dayId: d.id, dayDate: DATE, patient: snap });
    expect(new URLSearchParams(u.split('?')[1]).get('own')).toBe('Иванова М.');
    const u2 = startUrl(base, { linkId: 'L1', patientId: d.patientId, dayId: d.id, dayDate: DATE, patient: patientSnapshot({ ...p, ownerName: '' }, d, []) });
    expect(new URLSearchParams(u2.split('?')[1]).has('own')).toBe(false);
  });
});

describe('«Владелец» и синхронизация / резервная копия', () => {
  const B = new IcuDb('icu-owner-b'); installStampHooks(B);
  beforeEach(async () => { await Promise.all(B.tables.map(t => t.clear())); });

  it('владелец уходит на сервер и появляется на втором устройстве; старый пациент без поля приходит без ошибок', async () => {
    const s = fakeServer();
    const a = await createPatientDay({ code: 'К-2', name: 'Мурка', species: 'кошка', ownerName: 'Иванова М.' }, DATE, {});
    await createPatientDay({ code: 'К-1', name: 'Честер', species: 'кошка' }, DATE, {});
    await syncOnce(s.client, null, db);
    const r = await syncOnce(s.client, null, B);
    expect(r.failed ?? []).toEqual([]);
    expect((await B.patients.get(a.patientId))!.ownerName).toBe('Иванова М.');
    const all = await B.patients.toArray();
    expect(all.length).toBe(2);
    expect(all.filter(p => p.ownerName === undefined).length).toBe(1);
  });

  it('резервная копия: владелец сохраняется в файле и восстанавливается; старая копия без поля читается', async () => {
    const a = await createPatientDay({ code: 'К-2', name: 'Мурка', species: 'кошка', ownerName: 'Иванова М.' }, DATE, {});
    const snap = await exportBackup(false);
    expect(snap.text).toContain('Иванова М.');
    await db.patients.clear(); await db.days.clear();
    const pv = await previewImport(snap.text);
    expect(pv.ok).toBe(true); if (!pv.ok) return;
    await applyImport(pv.file, 'АК');
    expect((await db.patients.get(a.patientId))!.ownerName).toBe('Иванова М.');
    // «старая» копия: пациенты без ownerName
    await db.patients.clear(); await db.days.clear();
    const old = JSON.parse(snap.text);
    for (const p of old.tables.patients) delete p.ownerName;
    const pv2 = await previewImport(JSON.stringify(old));
    expect(pv2.ok).toBe(true); if (!pv2.ok) return;
    await applyImport(pv2.file, 'АК');
    const p = (await db.patients.get(a.patientId))!;
    expect(p.name).toBe('Мурка'); expect(p.ownerName).toBeUndefined();
  });
});
