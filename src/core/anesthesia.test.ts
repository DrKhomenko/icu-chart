import { clinicClock } from './day';
import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import { applyReturn, cancelAnesthesia, fixAnesthesia, patientSnapshot, planAnesthesia, restoreAnesthesia } from '../db/anesthesia';
import { addEvent, createPatientDay, db, type MarkEvent } from '../db/db';
import { activeAnes, anesForDay, buildAnesthesias, liveAnes, segmentOnDay, validateAnesFix, type AnesMeta } from './anesthesia';
import { anesthesiaBase, caseUrlPdf, openCaseUrl, parseReturn, startUrl } from './anesLink';
import { anesPrintRows, buildPrintSheet, paginatePrintSheet } from './print';
import { syncOnce } from '../sync/engine';
import { compareVersions, type RemoteRow } from '../sync/core';
import type { SyncClient } from '../sync/client';

const DATE = '2026-12-08'; // сутки 08.12 12:00 → 09.12 11:00
const at = (h: number, m = 0, d = 8) => new Date(Date.UTC(2026, 11, d, h, m) - 3 * 3600000);
let seq = 0;
const ev = (linkId: string, meta: AnesMeta, o: Partial<MarkEvent> = {}): MarkEvent => ({
  id: `a${++seq}`, patientDayId: 'd1', kind: 'anesthesia', rowId: linkId, slot: 0, time: at(13).toISOString(), value: null, status: 'done',
  authorInitials: 'АК', createdAt: new Date(Date.UTC(2026, 11, 8, 13, 0, seq) - 3 * 3600000).toISOString(), deviceId: 'dev', anesthesia: meta, ...o,
});
const plan = (id = 'L1', o: Partial<MarkEvent> = {}) => ev(id, { v: 1, op: 'plan', patient: { name: 'Мурка', species: 'кошка', weightKg: '4.2' }, patientId: 'p1', dayDate: DATE, src: 'icu' }, o);
const sync = (id: string, startAt: string | null | undefined, endAt: string | null | undefined, extra: Partial<AnesMeta> = {}) =>
  ev(id, { v: 1, op: 'sync', caseId: 'C1', caseNumber: '2026-1208-1305', ...(startAt !== undefined ? { startAt } : {}), ...(endAt !== undefined ? { endAt } : {}), ...extra, src: 'anesthesia' });

describe('анестезия в ОРИТ: цепочка событий', () => {
  it('план без времени → «карта открыта»; начало → «идёт»; конец → «закончена»', () => {
    const p = plan();
    expect(buildAnesthesias([p])[0]).toMatchObject({ state: 'planned', startAt: null, endAt: null });
    const run = buildAnesthesias([p, sync('L1', at(14, 5).toISOString(), undefined, { procedure: 'Овариогистерэктомия' })])[0];
    expect(run).toMatchObject({ state: 'running', caseId: 'C1', caseNumber: '2026-1208-1305', procedure: 'Овариогистерэктомия' });
    expect(run.startAt!.getTime()).toBe(at(14, 5).getTime());
    const done = buildAnesthesias([p, sync('L1', at(14, 5).toISOString(), undefined), sync('L1', at(14, 5).toISOString(), at(15, 40).toISOString())])[0];
    expect(done.state).toBe('ended'); expect(done.endAt!.getTime()).toBe(at(15, 40).getTime());
  });
  it('поле null очищает (врач убрал время в наркозной карте); отсутствие поля — не меняет', () => {
    const p = plan();
    const a = sync('L1', at(14).toISOString(), at(15).toISOString());
    const clearEnd = sync('L1', undefined, null);
    const v = buildAnesthesias([p, a, clearEnd])[0];
    expect(v.state).toBe('running'); expect(v.startAt!.getTime()).toBe(at(14).getTime());
  });
  it('правка в ОРИТ (fix), убрать и вернуть — последнее по времени записи побеждает; убранное не попадает в живые', () => {
    const p = plan(), s = sync('L1', at(14).toISOString(), at(15).toISOString());
    const fix = ev('L1', { v: 1, op: 'fix', startAt: at(14, 10).toISOString(), endAt: at(15, 20).toISOString(), src: 'icu' }, { reason: 'опечатка' });
    expect(buildAnesthesias([p, s, fix])[0].startAt!.getTime()).toBe(at(14, 10).getTime());
    const cx = ev('L1', { v: 1, op: 'cancel', src: 'icu' }, { reason: 'не тот пациент' });
    expect(liveAnes([p, s, fix, cx])).toHaveLength(0);
    const all = buildAnesthesias([p, s, fix, cx])[0];
    expect(all).toMatchObject({ state: 'cancelled', cancelReason: 'не тот пациент', cancelBy: 'АК' });
    expect(liveAnes([p, s, fix, cx, ev('L1', { v: 1, op: 'restore', src: 'icu' })])).toHaveLength(1);
    expect(all.steps.map(x => x.op)).toEqual(['plan', 'sync', 'fix', 'cancel']);
  });
  it('события без anesthesia или чужого вида игнорируются; кнопка видит незавершённую', () => {
    const junk = { ...plan(), anesthesia: undefined } as MarkEvent;
    expect(buildAnesthesias([junk, { ...plan('X'), kind: 'order' } as MarkEvent])).toEqual([]);
    expect(activeAnes(buildAnesthesias([plan(), sync('L1', at(14).toISOString(), undefined)]))?.id).toBe('L1');
    expect(activeAnes(buildAnesthesias([plan(), sync('L1', at(14).toISOString(), at(15).toISOString())]))).toBeUndefined();
  });
});

describe('анестезия на сетке суток', () => {
  const run = (start: Date, end: Date | null, planAt = at(13)) => buildAnesthesias([plan('L1', { time: planAt.toISOString() }), sync('L1', start.toISOString(), end ? end.toISOString() : undefined)])[0];
  it('закрытая: от начала до конца, внутри суток', () => {
    const s = segmentOnDay(run(at(14, 30), at(16, 15)), DATE, at(20))!;
    expect(s).toMatchObject({ cutL: false, cutR: false, open: false, planned: false, invalid: false });
    expect((s.toMs - s.fromMs) / 60000).toBe(105);
  });
  it('идущая: открыта до «сейчас», помечена open; до начала не рисуется иначе как метка плана', () => {
    const s = segmentOnDay(run(at(14, 30), null), DATE, at(15, 45))!;
    expect(s.open).toBe(true); expect(s.toMs).toBe(at(15, 45).getTime());
    const pl = segmentOnDay(buildAnesthesias([plan()])[0], DATE, at(15))!;
    expect(pl.planned).toBe(true); expect(pl.fromMs).toBe(at(13).getTime());
  });
  it('через 12:00: обрезается на обоих листах и видна на обоих', () => {
    const v = run(new Date(Date.UTC(2026, 11, 9, 11, 30) - 3 * 3600000), new Date(Date.UTC(2026, 11, 9, 12, 45) - 3 * 3600000), new Date(Date.UTC(2026, 11, 9, 11, 0) - 3 * 3600000));
    const first = segmentOnDay(v, DATE, at(20, 0, 9))!, second = segmentOnDay(v, '2026-12-09', at(20, 0, 9))!;
    expect(first).toMatchObject({ cutL: false, cutR: true }); expect(first.toMs).toBe(new Date(Date.UTC(2026, 11, 9, 12, 0) - 3 * 3600000).getTime());
    expect(second).toMatchObject({ cutL: true, cutR: false }); expect(second.fromMs).toBe(new Date(Date.UTC(2026, 11, 9, 12, 0) - 3 * 3600000).getTime());
    const evs = [plan('L1', { time: new Date(Date.UTC(2026, 11, 9, 11) - 3 * 3600000).toISOString() }), sync('L1', new Date(Date.UTC(2026, 11, 9, 11, 30) - 3 * 3600000).toISOString(), new Date(Date.UTC(2026, 11, 9, 12, 45) - 3 * 3600000).toISOString())];
    expect(anesForDay(evs, new Set(['d1']), DATE, at(20, 0, 9))).toHaveLength(1);
    expect(anesForDay(evs, new Set(['d1']), '2026-12-10', at(20, 0, 10))).toHaveLength(0);
  });
  it('конец раньше начала — invalid, полоса не рисуется; убранная — null', () => {
    expect(segmentOnDay(run(at(16), at(15)), DATE, at(20))!.invalid).toBe(true);
    const cx = buildAnesthesias([plan(), sync('L1', at(14).toISOString(), at(15).toISOString()), ev('L1', { v: 1, op: 'cancel' })])[0];
    expect(segmentOnDay(cx, DATE, at(20))).toBeNull();
  });
});

describe('ссылки и возврат', () => {
  it('ссылка в наркозную карту: данные в #-части, пустые поля не передаются, владельца нет', () => {
    const base = anesthesiaBase('https://drkhomenko.github.io/icu-chart/');
    expect(base).toBe('https://drkhomenko.github.io/anesthesia-chart/');
    const u = startUrl(base, { linkId: 'L1', patientId: 'p1', dayId: 'd1', dayDate: DATE, patient: { name: 'Мурка', species: 'кошка', weightKg: '4.2', age: '3 г.', code: '', allergies: '' } });
    expect(u.startsWith(`${base}#/icu?`)).toBe(true);
    const p = new URLSearchParams(u.split('?')[1]);
    expect(Object.fromEntries(p)).toEqual({ v: '1', link: 'L1', pid: 'p1', day: 'd1', date: DATE, name: 'Мурка', sp: 'кошка', w: '4.2', age: '3 г.' });
    expect(openCaseUrl(base, 'C1')).toBe(`${base}#/case/C1/header`); expect(caseUrlPdf(base, 'C1')).toBe(`${base}#/case/C1/print`);
  });
  it('разбор возврата: нужные поля и время; битое — null', () => {
    const q = (o: Record<string, string>) => `#/anesthesia?${new URLSearchParams({ v: '1', link: 'L1', day: 'd1', ...o })}`;
    expect(parseReturn(q({ case: 'C1', num: '7', start: at(14).toISOString(), proc: 'Кастрация' }))).toEqual({ link: 'L1', day: 'd1', caseId: 'C1', caseNumber: '7', startAt: at(14).toISOString(), endAt: null, procedure: 'Кастрация' });
    expect(parseReturn(q({}))).toBeNull();
    expect(parseReturn(q({ start: 'вчера' }))).toBeNull();
    expect(parseReturn(q({ start: at(15).toISOString(), end: at(14).toISOString() }))).toBeNull();
    expect(parseReturn('#/anesthesia?v=2&link=L&day=d&start=2026-12-08T10:00:00Z')).toBeNull();
    expect(parseReturn('#/other')).toBeNull();
  });
  it('проверка правки времени', () => {
    expect(validateAnesFix({ by: '', start: '14:00', end: '', reason: 'x' })).toMatch(/инициалы/);
    expect(validateAnesFix({ by: 'АК', start: '', end: '', reason: 'x' })).toMatch(/начала/);
    expect(validateAnesFix({ by: 'АК', start: '25:00', end: '', reason: 'x' })).toMatch(/ЧЧ:ММ/);
    expect(validateAnesFix({ by: 'АК', start: '14:00', end: '15:61', reason: 'x' })).toMatch(/конца/);
    expect(validateAnesFix({ by: 'АК', start: '14:00', end: '', reason: ' ' })).toMatch(/причину/);
    expect(validateAnesFix({ by: 'АК', start: '14:00', end: '15:00', reason: 'опечатка' })).toBe('');
  });
});

describe('запись в базу: запрос, правка, убрать, возврат', () => {
  beforeEach(async () => { await Promise.all(db.tables.map(t => t.clear())); });
  const mk = async () => {
    const d = await createPatientDay({ code: 'K-17', name: 'Мурка', species: 'кошка', ageYears: '3', ageAsOf: DATE }, DATE, { allergies: '' });
    await db.patients.update(d.patientId, {});
    return d;
  };
  it('снимок пациента: вес — последний не отменённый, без пустых полей; ничего не выдумывает', async () => {
    const d = await mk();
    const p = (await db.patients.get(d.patientId))!;
    expect(patientSnapshot(p, d, [])).toEqual({ name: 'Мурка', species: 'кошка', code: 'K-17', age: '≈ 3 г.' });
    const w = (v: string, t: number, status: MarkEvent['status'] = 'done'): MarkEvent => ({ id: `w${t}`, patientDayId: d.id, kind: 'weight', rowId: 'weight', slot: 0, time: at(13).toISOString(), value: v, status, authorInitials: 'АК', createdAt: new Date(Date.UTC(2026, 11, 8, 13, t) - 3 * 3600000).toISOString(), deviceId: 'x' });
    expect(patientSnapshot(p, { ...d, allergies: 'пенициллин' }, [w('4,0', 1), w('4,2', 2), w('9', 3, 'void')])).toMatchObject({ weightKg: '4.2', allergies: 'пенициллин' });
    // в снимке нет ни одного поля владельца
    expect(Object.keys(patientSnapshot(p, { ...d, allergies: 'а' }, [w('4', 1)])).sort()).toEqual(['age', 'allergies', 'code', 'name', 'species', 'weightKg']);
  });
  it('«Анестезия»: событие plan + запись в журнале правок; без инициалов — ошибка и ничего не записано', async () => {
    const d = await mk(); const p = (await db.patients.get(d.patientId))!;
    await expect(planAnesthesia(d, p, [], ' ')).rejects.toThrow(/инициалы/);
    expect(await db.events.count()).toBe(0);
    const { ev: e, linkId } = await planAnesthesia(d, p, [], 'АК', at(13, 7));
    expect(e).toMatchObject({ kind: 'anesthesia', rowId: linkId, patientDayId: d.id, authorInitials: 'АК' });
    expect(e.anesthesia).toMatchObject({ v: 1, op: 'plan', patientId: d.patientId, dayDate: DATE, patient: { name: 'Мурка', species: 'кошка' } });
    const edits = await db.edits.toArray();
    expect(edits).toHaveLength(1); expect(edits[0]).toMatchObject({ entity: 'анестезия', entityId: linkId, newValue: expect.stringContaining('13:07') });
  });
  it('исправить время / убрать / вернуть: события и журнал правок с причиной; ошибки не пишут ничего', async () => {
    const d = await mk(); const p = (await db.patients.get(d.patientId))!;
    const { linkId } = await planAnesthesia(d, p, [], 'АК', at(13));
    await applyReturn({ link: linkId, day: d.id, caseId: 'C1', caseNumber: '7', startAt: at(14).toISOString(), endAt: at(15).toISOString(), procedure: 'Кастрация' }, 'АК');
    let v = buildAnesthesias(await db.events.toArray())[0];
    expect(v).toMatchObject({ state: 'ended', procedure: 'Кастрация', caseId: 'C1' });
    const n0 = await db.events.count();
    await expect(fixAnesthesia(v, { start: '14:10', end: '15:00', reason: '', by: 'АК' })).rejects.toThrow(/причину/);
    await expect(cancelAnesthesia(v, { reason: ' ', by: 'АК' })).rejects.toThrow(/причину/);
    expect(await db.events.count()).toBe(n0);
    await fixAnesthesia(v, { start: '14:10', end: '15:20', reason: 'опечатка', by: 'АК' });
    v = buildAnesthesias(await db.events.toArray())[0];
    expect(hm(v.startAt!)).toBe('14:10'); expect(hm(v.endAt!)).toBe('15:20');
    await cancelAnesthesia(v, { reason: 'не тот пациент', by: 'АК' });
    expect(liveAnes(await db.events.toArray())).toHaveLength(0);
    await restoreAnesthesia(buildAnesthesias(await db.events.toArray())[0], { by: 'АК' });
    expect(liveAnes(await db.events.toArray())).toHaveLength(1);
    const edits = (await db.edits.toArray()).filter(e => e.entity === 'анестезия').map(e => `${e.field}:${e.oldValue}→${e.newValue}${e.reason ? ' ' + e.reason : ''}`);
    expect(edits.some(x => x.startsWith('время анестезии:14:00–15:00→14:10–15:20 опечатка'))).toBe(true);
    expect(edits.some(x => x.includes('убрана') && x.includes('не тот пациент'))).toBe(true);
    expect(edits.some(x => x.includes('убрана→возвращена'))).toBe(true);
    // события не стираются: все шаги в цепочке
    expect(buildAnesthesias(await db.events.toArray())[0].steps.map(s => s.op)).toEqual(['plan', 'sync', 'fix', 'cancel', 'restore']);
  });
  it('конец «меньше» начала при правке уходит на следующие сутки-день, а не молча в прошлое', async () => {
    const d = await mk(); const p = (await db.patients.get(d.patientId))!;
    const { linkId } = await planAnesthesia(d, p, [], 'АК', at(22));
    await applyReturn({ link: linkId, day: d.id, caseId: 'C1', caseNumber: '', startAt: at(23, 30).toISOString(), endAt: null, procedure: '' }, 'АК');
    const v = buildAnesthesias(await db.events.toArray())[0];
    await fixAnesthesia(v, { start: '23:30', end: '00:40', reason: 'конец после полуночи', by: 'АК' });
    const w = buildAnesthesias(await db.events.toArray())[0];
    expect(w.endAt!.getTime() - w.startAt!.getTime()).toBe(70 * 60000);
  });
  it('возврат по ссылке: без листа на устройстве — ошибка, без инициалов — ошибка, ничего не записано', async () => {
    await expect(applyReturn({ link: 'L', day: 'нет', caseId: '', caseNumber: '', startAt: at(14).toISOString(), endAt: null, procedure: '' }, 'АК')).rejects.toThrow(/не найден/);
    const d = await mk();
    await expect(applyReturn({ link: 'L', day: d.id, caseId: '', caseNumber: '', startAt: at(14).toISOString(), endAt: null, procedure: '' }, '')).rejects.toThrow(/инициалы/);
    expect(await db.events.count()).toBe(0);
  });
  it('лист закрыт исходом — новые отметки анестезии не добавляются', async () => {
    const d = await mk(); await db.days.update(d.id, { closedAt: at(18).toISOString() });
    const p = (await db.patients.get(d.patientId))!;
    await expect(planAnesthesia((await db.days.get(d.id))!, p, [], 'АК')).rejects.toThrow(/закрыта/);
  });
});
const hm = (d: Date) => `${String(clinicClock(d).getHours()).padStart(2, '0')}:${String(clinicClock(d).getMinutes()).padStart(2, '0')}`;

describe('синхронизация: событие анестезии между устройствами', () => {
  beforeEach(async () => { await Promise.all(db.tables.map(t => t.clear())); });
  function fakeServer() {
    const rows = new Map<string, RemoteRow & { server_updated_at: string }>(); let tick = 0;
    const client: SyncClient = {
      async push(batch) {
        const rejected: string[] = [];
        for (const r of batch) {
          const k = `${r.tbl}:${r.id}`, cur = rows.get(k);
          if (cur && compareVersions({ ms: Date.parse(cur.updated_at), dev: cur.device_id }, { ms: Date.parse(r.updated_at), dev: r.device_id }) >= 0) continue;
          rows.set(k, { ...r, server_updated_at: new Date(Date.UTC(2026, 11, 8) + (++tick) * 1000).toISOString() });
        }
        return rejected;
      },
      async pull({ since, limit, afterId }) {
        const all = [...rows.values()].sort((a, b) => a.server_updated_at.localeCompare(b.server_updated_at) || a.id.localeCompare(b.id));
        return all.filter(r => !since || (afterId ? (r.server_updated_at > since || (r.server_updated_at === since && r.id > afterId)) : Date.parse(r.server_updated_at) > Date.parse(since))).slice(0, limit);
      },
    };
    return { rows, client };
  }
  it('plan уходит на сервер как строка events с тем же содержимым; строка от наркозной карты (формат контракта) приходит и рисует полосу', async () => {
    const srv = fakeServer();
    const d = await createPatientDay({ code: '', name: 'Мурка', species: 'кошка' }, DATE, {});
    const p = (await db.patients.get(d.patientId))!;
    const { linkId } = await planAnesthesia(d, p, [], 'АК', at(13));
    await syncOnce(srv.client, null);
    const sent = [...srv.rows.values()].filter(r => r.tbl === 'events' && (r.data as { kind?: string }).kind === 'anesthesia');
    expect(sent).toHaveLength(1);
    expect(sent[0].data).toMatchObject({ kind: 'anesthesia', rowId: linkId, patientDayId: d.id, anesthesia: { op: 'plan', patientId: d.patientId } });
    // Наркозная карта (другое устройство) кладёт на сервер событие sync — ровно такого вида строку
    const now = new Date().toISOString();
    srv.rows.set('events:an:L:x', { tbl: 'events', id: 'an:L:x', updated_at: now, device_id: 'anesthesia-dev', server_updated_at: new Date(Date.now() + 5000).toISOString(),
      data: { id: 'an:L:x', patientDayId: d.id, kind: 'anesthesia', rowId: linkId, slot: 1, time: at(14).toISOString(), value: null, status: 'done', authorInitials: 'карта', createdAt: now, deviceId: 'anesthesia-dev', updatedAt: now,
        anesthesia: { v: 1, op: 'sync', caseId: 'C9', caseNumber: '9', procedure: 'Кастрация', startAt: at(14).toISOString(), endAt: null, src: 'anesthesia' } } });
    const r = await syncOnce(srv.client, null);
    expect(r.failed).toEqual([]);
    const v = buildAnesthesias(await db.events.toArray());
    expect(v).toHaveLength(1);
    expect(v[0]).toMatchObject({ id: linkId, state: 'running', caseId: 'C9', procedure: 'Кастрация' });
    expect(segmentOnDay(v[0], DATE, at(16))!.open).toBe(true);
  });
  it('повторная отправка той же строки (то же id) не создаёт дубль', async () => {
    const srv = fakeServer();
    const row: RemoteRow = { tbl: 'events', id: 'an:L:s', updated_at: '2026-12-08T11:00:00.000Z', device_id: 'a', data: { id: 'an:L:s' } };
    await srv.client.push([row]); await srv.client.push([row]);
    expect([...srv.rows.keys()]).toEqual(['events:an:L:s']);
  });
});

describe('PDF листа ОРИТ: строка анестезии', () => {
  it('заливка по часам, время начала и конца в крайних клетках; «идёт» у незакрытой; метка «карта открыта» не печатается', () => {
    const evs = [plan(), sync('L1', at(14, 30).toISOString(), at(16, 15).toISOString(), { procedure: 'Кастрация' })];
    const rows = anesPrintRows(DATE, evs, at(20));
    expect(rows).toHaveLength(1);
    const kinds = rows[0].cells.map(c => c.kind);
    expect(kinds.slice(0, 2)).toEqual(['empty', 'empty']); // 12, 13
    expect(kinds.slice(2, 5)).toEqual(['anes', 'anes', 'anes']); // 14, 15, 16
    expect(kinds[5]).toBe('empty');
    expect(rows[0].cells[2].text).toBe('14:30'); expect(rows[0].cells[4].text).toBe('16:15'); expect(rows[0].cells[3].text).toBe('');
    expect(rows[0].label).toBe('Анестезия'); expect(rows[0].sub).toBe('Кастрация');
    const running = anesPrintRows(DATE, [plan(), sync('L1', at(14).toISOString(), undefined)], at(15, 20));
    expect(running[0].cells[3].text).toBe('идёт');
    expect(anesPrintRows(DATE, [plan()], at(15))).toHaveLength(0);
    // обрезка через сутки: стрелки вместо времени
    const cross = anesPrintRows(DATE, [plan('L1', { time: new Date(Date.UTC(2026, 11, 9, 11) - 3 * 3600000).toISOString() }), sync('L1', new Date(Date.UTC(2026, 11, 9, 11, 30) - 3 * 3600000).toISOString(), new Date(Date.UTC(2026, 11, 9, 12, 45) - 3 * 3600000).toISOString())], at(20, 0, 9));
    expect(cross[0].cells[23]).toMatchObject({ text: '11:30', sub: '▸' }); expect(cross[0].cells[22].kind).toBe('empty');
  });
  it('в модель листа строка попадает первой, остальные строки не меняются; без анестезии — как раньше', async () => {
    await Promise.all(db.tables.map(t => t.clear()));
    const d = await createPatientDay({ code: '', name: 'Мурка', species: 'кошка' }, DATE, {});
    const input = { day: d, patient: await db.patients.get(d.patientId), rxs: [], infEvents: [], outcome: null, now: at(20), generatedAt: at(20), defaultWindow: null };
    const none = buildPrintSheet({ ...input, events: [] });
    expect(none.gridRows.some(r => r.kind === 'anes')).toBe(false);
    const events = [{ ...plan(), patientDayId: d.id }, { ...sync('L1', at(14).toISOString(), at(15).toISOString()), patientDayId: d.id }];
    const m = buildPrintSheet({ ...input, events });
    expect(m.gridRows[0].kind).toBe('anes');
    expect(m.gridRows.slice(1).map(r => r.id)).toEqual(none.gridRows.map(r => r.id));
    const pages = paginatePrintSheet(m);
    expect(pages.flatMap(p => p.rows).some(r => r.kind === 'anes')).toBe(true);
  });
});
void addEvent;
