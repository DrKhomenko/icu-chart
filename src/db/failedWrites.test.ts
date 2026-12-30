import { readFileSync } from 'node:fs';
const css = readFileSync('src/ui/styles.css', 'utf8');
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { addEvent, archiveDuplicatePatient, archiveDuplicateDay, createPatientDay, db, DraftConflictError, getCurrentInitials, retryFailedWrite, setCurrentInitials, setInitialsList, updateWithLog } from './db';
import { discardFailedWrite, dismissLostNotice, FAILED_PREFIX, getFailedWrites, takeLostMemoryNotice, reloadFailedWritesForTest, setWriteContext } from './failedWrites';
import { countPending } from '../sync/engine';
import { getStorageDetail, restoreStorageDetail, setStorageDetail } from '../sync/bus';
import { checkStorageSpace } from '../ui/SyncSection';
import { draftDayState, FailedWritesPanel, SheetWriteError } from '../ui/FailedWrites';

class MemStorage {
  data = new Map<string, string>();
  full = false;
  get length() { return this.data.size; }
  key(i: number) { return [...this.data.keys()][i] ?? null; }
  getItem(k: string) { return this.data.get(k) ?? null; }
  setItem(k: string, v: string) { if (this.full) throw new DOMException('Quota exceeded', 'QuotaExceededError'); this.data.set(k, String(v)); }
  removeItem(k: string) { this.data.delete(k); }
  clear() { this.data.clear(); }
}

let ss: MemStorage, ls: MemStorage, dayId: string;
let full = false;
const spies: { mockRestore(): void }[] = [];

beforeEach(async () => {
  ss = new MemStorage(); ls = new MemStorage(); full = false;
  vi.stubGlobal('sessionStorage', ss);
  vi.stubGlobal('localStorage', ls);
  setStorageDetail(null);
  reloadFailedWritesForTest();
  await Promise.all(db.tables.map(t => t.clear()));
  dayId = (await createPatientDay({ code: 'Т-1', name: 'ТестКошка', species: 'кошка' }, '2026-11-25', {})).id;
  setWriteContext({ root: null, button: null, title: 'Температура · 15:00', scope: dayId, action: 'Сохранить' });
  const g = globalThis as any;
  const proto = g.IDBObjectStore?.prototype ?? Object.getPrototypeOf(db.backendDB().transaction('events').objectStore('events'));
  for (const m of ['add', 'put', 'delete']) {
    const orig = proto[m];
    spies.push(vi.spyOn(proto, m).mockImplementation(function (this: unknown, ...args: unknown[]) {
      if (full) throw new DOMException('Quota exceeded', 'QuotaExceededError');
      return orig.apply(this, args);
    }));
  }
});

afterEach(async () => {
  full = false;
  spies.splice(0).forEach(s => s.mockRestore());
  for (const d of getFailedWrites()) { ss.removeItem(FAILED_PREFIX + d.id); ls.removeItem(FAILED_PREFIX + d.id); }
  reloadFailedWritesForTest();
  setStorageDetail(null);
  vi.unstubAllGlobals();
});

const write = (value = '39.1', slot = 3) => addEvent({
  patientDayId: dayId, kind: 'mon', rowId: 'temp', slot, time: '2026-11-25T12:00:00Z',
  value, status: 'done', authorInitials: 'ТТ',
});

it('неудачная запись не попадает в неотправленные и сохраняется в localStorage', async () => {
  const before = await countPending();
  full = true;
  await expect(write()).rejects.toBeTruthy();
  expect(getStorageDetail()).toBeTruthy();
  expect(await countPending()).toBe(before);
  expect(getFailedWrites()).toHaveLength(1);
  const d = getFailedWrites()[0];
  expect(d.persisted).toBe('local');
  expect(ls.getItem(FAILED_PREFIX + d.id)).toContain('39.1');
  expect(await db.events.count()).toBe(0);

  const panel = renderToStaticMarkup(createElement(FailedWritesPanel));
  expect(panel).toContain('Не сохранено: 1');
  expect(panel).toContain('39.1');
  expect(panel).toContain('Сохранить снова');
});

it('после перезагрузки черновик восстанавливается и удаляется только после успешной записи', async () => {
  full = true;
  await expect(write()).rejects.toBeTruthy();
  const id = getFailedWrites()[0].id;
  reloadFailedWritesForTest();
  expect(getFailedWrites().map(d => d.id)).toEqual([id]);

  await expect(retryFailedWrite(id)).rejects.toBeTruthy();
  expect(getFailedWrites()).toHaveLength(1);
  expect(ls.getItem(FAILED_PREFIX + id)).toBeTruthy();
  expect(await db.events.count()).toBe(0);

  full = false;
  await retryFailedWrite(id);
  expect((await db.events.toArray()).map(e => e.value)).toEqual(['39.1']);
  expect(getFailedWrites()).toHaveLength(0);
  expect(ss.getItem(FAILED_PREFIX + id)).toBeNull();
  expect(ls.getItem(FAILED_PREFIX + id)).toBeNull();
});

it('использует sessionStorage, а затем память и предупреждает в окне ввода', async () => {
  full = true;
  ls.full = true;
  await expect(write()).rejects.toBeTruthy();
  let d = getFailedWrites()[0];
  expect(d.persisted).toBe('session');
  expect(ss.getItem(FAILED_PREFIX + d.id)).toContain('39.1');

  ss.full = true;
  await expect(write('39.2')).rejects.toBeTruthy();
  expect(getFailedWrites()).toHaveLength(2);
  d = getFailedWrites().find(x => x.persisted === 'memory')!;
  expect(d.persisted).toBe('memory');

  // Повтор в том же окне: для отрисовки создаём запись, связанную с окном.
  const root = {} as HTMLElement;
  setWriteContext({ root, button: null, title: 'Температура · 16:00', scope: dayId, action: 'Сохранить' });
  await expect(write('38.9', 4)).rejects.toBeTruthy();
  const html = renderToStaticMarkup(createElement(SheetWriteError, { rootRef: { current: root as HTMLDivElement }, title: 'Температура · 16:00' }));
  expect(html).toContain('Не сохранено');
  expect(html).toContain('Повторить сохранение');
  expect(html).toContain('значение не сохранено — не закрывайте и не перезагружайте');

  full = false;
  await write('38.9', 4);
  expect(getFailedWrites().map(x => x.title)).toEqual(['Температура · 15:00', 'Температура · 15:00']);
});

it('транзакция из нескольких таблиц восстанавливается целиком', async () => {
  const day = (await db.days.get(dayId))!;
  full = true;
  await expect(updateWithLog(db.days, 'сутки', dayId, day, { doctor: 'ИП' }, 'ТТ')).rejects.toBeTruthy();
  expect(getFailedWrites()).toHaveLength(1);
  full = false;
  await retryFailedWrite(getFailedWrites()[0].id);
  expect((await db.days.get(dayId))?.doctor).toBe('ИП');
  expect(await db.edits.where('patientDayId').equals(dayId).count()).toBe(1);
  expect(getFailedWrites()).toHaveLength(0);
});

it('не перезаписывает более новую запись в той же клетке', async () => {
  full = true;
  await expect(write('39.1')).rejects.toBeTruthy();
  const id = getFailedWrites()[0].id;
  full = false;
  setWriteContext(null);
  await write('38.0');
  reloadFailedWritesForTest();
  if (getFailedWrites().length) {
    await expect(retryFailedWrite(id)).rejects.toThrow();
    expect(getFailedWrites()).toHaveLength(1);
  }
  expect((await db.events.toArray()).map(e => e.value)).toContain('38.0');
});

it('предупреждение видно при запуске только по оценке места или после прошлой ошибки IndexedDB', async () => {
  const estimate = vi.fn(async () => ({ usage: 100, quota: 10_000_000 }));
  vi.stubGlobal('navigator', { storage: { estimate } });
  await checkStorageSpace();
  expect(getStorageDetail()).toBeNull();
  estimate.mockResolvedValue({ usage: 9_990_000, quota: 10_000_000 });
  await checkStorageSpace();
  expect(getStorageDetail()).toContain('QuotaExceededError');

  setStorageDetail(null);
  full = true;
  await expect(write()).rejects.toBeTruthy();
  expect(ls.getItem('icu.diskFull')).toBeTruthy();
  setStorageDetail(null);
  ls.setItem('icu.diskFull', 'QuotaExceededError');
  restoreStorageDetail();
  expect(getStorageDetail()).toBe('QuotaExceededError');
});

it('переполненный localStorage не сбрасывает выбранного сотрудника', () => {
  ls.full = true;
  expect(() => { setInitialsList(['ТТ']); setCurrentInitials('ТТ'); }).not.toThrow();
  expect(getCurrentInitials()).toBe('ТТ');
  expect(getStorageDetail()).toBeTruthy();
});

it('сохраняет признак переполнения, если localStorage освободился после первой ошибки', () => {
  ls.full = true; ss.full = true;
  setStorageDetail('QuotaExceededError');
  ls.full = false;
  setStorageDetail('QuotaExceededError');
  expect(ls.getItem('icu.diskFull')).toBe('QuotaExceededError');
});

it('хранит черновик в localStorage и восстанавливает его после закрытия вкладки', async () => {
  full = true;
  await expect(write('39.1')).rejects.toBeTruthy();
  const d = getFailedWrites()[0];
  expect(d.persisted).toBe('local');
  expect(ls.getItem(FAILED_PREFIX + d.id)).toContain('39.1');
  expect(ss.getItem(FAILED_PREFIX + d.id)).toBeNull();

  ls.full = true; ss.full = true;
  await retryFailedWrite(d.id).catch(() => {});
  expect(ls.getItem(FAILED_PREFIX + d.id)).toContain('39.1');

  ss.clear();
  reloadFailedWritesForTest();
  expect(getFailedWrites().map(x => x.id)).toEqual([d.id]);
});

it('записывает пациента и дату черновика и восстанавливает значение в исходные сутки', async () => {
  full = true;
  await expect(write('39.1')).rejects.toBeTruthy();
  const d = getFailedWrites()[0];
  expect((d as any).targets).toEqual([expect.objectContaining({ patient: expect.stringContaining('ТестКошка'), dayId, date: '2026-11-25' })]);
  full = false;
  setWriteContext(null);
  const other = await createPatientDay({ code: 'Т-2', name: 'ТестПёс', species: 'собака' }, '2026-11-27', {});
  ss.setItem('icu.open', other.id);
  reloadFailedWritesForTest();
  const html = renderToStaticMarkup(createElement(FailedWritesPanel, { currentDayId: other.id } as any));
  expect(html).toContain('ТестКошка');
  expect(html).toContain('25.11.26');
  expect(html).toContain('Другие пациенты');

  await retryFailedWrite(d.id);
  const saved = await db.events.toArray();
  expect(saved).toHaveLength(1);
  expect(saved[0]).toMatchObject({ patientDayId: dayId, rowId: 'temp', slot: 3, value: '39.1' });
  expect(getStorageDetail()).toBeNull();
  restoreStorageDetail();
  expect(getStorageDetail()).toBeNull();
});

it('при восстановлении в заполненную клетку спрашивает, какое значение оставить', async () => {
  setWriteContext(null);
  await write('38.0');
  setWriteContext({ root: null, button: null, title: 'Температура · 15:00', scope: dayId, action: 'Сохранить' });
  full = true;
  await expect(write('39.1')).rejects.toBeTruthy();
  const id = getFailedWrites()[0].id;
  full = false;

  await expect(retryFailedWrite(id)).rejects.toThrow(/клетк/i);
  expect((await db.events.toArray()).map(e => e.value)).toEqual(['38.0']);
  expect(getFailedWrites()).toHaveLength(1);

  let conflict: any;
  try { await retryFailedWrite(id); } catch (e) { conflict = e; }
  await (retryFailedWrite as any)(id, { choice: 'draft', signature: conflict.signature });
  const events = await db.events.toArray();
  expect(events.map(e => e.value)).toContain('39.1');
  expect(getFailedWrites()).toHaveLength(0);
});

it('ручной ввод в клетку с черновиком спрашивает перед удалением черновика', async () => {
  full = true;
  await expect(write('37.1')).rejects.toBeTruthy();
  full = false;
  const confirm = vi.fn(() => false);
  vi.stubGlobal('window', { confirm });
  await expect(write('37.9')).rejects.toThrow(/черновик/i);
  expect(confirm).toHaveBeenCalledTimes(1);
  expect(getFailedWrites()).toHaveLength(1);
  expect(await db.events.count()).toBe(0);

  confirm.mockReturnValue(true);
  await write('37.9');
  expect((await db.events.toArray()).map(e => e.value)).toEqual(['37.9']);
  expect(getFailedWrites()).toHaveLength(0);
  expect(getStorageDetail()).toBeNull();
});

it('при конфликте врач может оставить значение карты; закрытые сутки не изменяются', async () => {
  full = true;
  await expect(write('39.1')).rejects.toBeTruthy();
  const id = getFailedWrites()[0].id;
  full = false;
  setWriteContext(null);
  await write('38.0');
  reloadFailedWritesForTest();

  let conflict: DraftConflictError | undefined;
  try { await retryFailedWrite(id); } catch (e) { conflict = e as DraftConflictError; }
  expect(conflict).toBeInstanceOf(DraftConflictError);
  expect(conflict!.conflicts[0]).toMatchObject({ current: '38.0', draft: '39.1' });

  await db.days.update(dayId, { date: '2026-11-27' });
  await expect(retryFailedWrite(id, { choice: 'draft', signature: conflict!.signature })).rejects.toThrow('Дата или пациент');
  expect(getFailedWrites()).toHaveLength(1);
  await db.days.update(dayId, { date: '2026-11-25' });

  await retryFailedWrite(id, { choice: 'current', signature: conflict!.signature });
  expect((await db.events.toArray()).map(e => e.value)).toEqual(['38.0']);
  expect(getFailedWrites()).toHaveLength(0);
});

it('после запуска один раз сообщает о потерянном значении только из памяти', async () => {
  full = true; ls.full = true; ss.full = true;
  await expect(write()).rejects.toBeTruthy();
  expect(getFailedWrites()[0].persisted).toBe('memory');
  // Маленький признак мог сохраниться, даже если для всего черновика места не было.
  ss.full = false;
  ss.setItem('icu.memoryDraftLost', '1');
  reloadFailedWritesForTest();
  vi.stubGlobal('window', { addEventListener() {}, history: { state: null, replaceState() {} }, name: '' });
  expect(takeLostMemoryNotice()).toBe(true);
  dismissLostNotice();
  expect(takeLostMemoryNotice()).toBe(false);
  expect(ss.getItem('icu.memoryDraftLost')).toBeNull();
});

it.each([false, true])('янтарный текст имеет контраст не ниже 4.5:1 (тёмная тема: %s)', dark => {
  const mix = 'color:color-mix(in srgb,var(--amber) 55%,var(--txt))';
  const selectors = ['.pill.amber', '.err', '.vwhy', '.vcheck', '.plan-wait', '.field.photo-check label::after', '.field.photo-check.low label::after', '.kv.att b', '.shift-plan .err', '.dayitem-dup.on'];
  for (const sel of selectors) {
    const start = css.indexOf('\n' + sel + '{');
    const inline = css.indexOf('}' + sel + '{');
    const pos = start >= 0 ? start + 1 : inline >= 0 ? inline + 1 : css.indexOf(sel + '{');
    expect(pos, sel).toBeGreaterThanOrEqual(0);
    expect(css.slice(pos, css.indexOf('}', pos)), sel).toContain(mix);
  }
  const rgb = (hex: string) => [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16));
  const amber = rgb(dark ? '#ffb340' : '#c98a00');
  const txt = rgb(dark ? '#f2f2f7' : '#1d1d1f');
  const fg = amber.map((v, i) => v * .55 + txt[i] * .45);
  const lum = (c: number[]) => c.map(v => { const x = v / 255; return x <= .04045 ? x / 12.92 : ((x + .055) / 1.055) ** 2.4; })
    .reduce((a, v, i) => a + v * [.2126, .7152, .0722][i], 0);
  const backgrounds = dark ? ['#000000', '#111113', '#1c1c1e'] : ['#f5f5f7', '#ffffff', '#f2f2f7'];
  for (const bg of backgrounds) {
    const base = rgb(bg);
    const tinted = base.map((v, i) => v * .91 + amber[i] * .09);
    for (const b of [base, tinted]) {
      const [hi, lo] = [lum(fg), lum(b)].sort((x, y) => y - x);
      expect((hi + .05) / (lo + .05)).toBeGreaterThanOrEqual(4.5);
    }
  }
});

it('не записывает черновик в скрытую карту и переносит его в выбранную активную карту', async () => {
  full = true;
  await expect(write('39.1')).rejects.toBeTruthy();
  const id = getFailedWrites()[0].id;
  full = false;
  setWriteContext(null);
  const original = (await db.days.get(dayId))!;
  const active = await createPatientDay({ code: 'Т-1', name: 'ТестКошка', species: 'кошка' }, '2026-11-25', {});
  const otherDay = { ...active, id: 'active-later', date: '2026-11-26' };
  await db.days.add(otherDay);
  await archiveDuplicatePatient(original.patientId, 'ТТ');

  let hidden: any;
  try { await retryFailedWrite(id); } catch (e) { hidden = e; }
  expect(hidden).toBeInstanceOf(Error);
  expect(hidden.message).toMatch(/скрыта как дубль/);
  expect(hidden.candidates).toEqual([expect.objectContaining({ patientId: active.patientId })]);
  expect(await db.events.count()).toBe(0);
  expect(getFailedWrites()).toHaveLength(1);

  // В активной карте появилась запись: перенос тоже должен спросить о конфликте.
  await db.events.add({ id: 'active-temp', patientDayId: active.id, kind: 'mon', rowId: 'temp', slot: 3, time: '2026-11-25T12:00:00Z', value: '38.0', status: 'done', authorInitials: 'ТТ', createdAt: '2026-11-25T12:00:00Z', deviceId: 'test' } as any);
  let conflict: any;
  try { await retryFailedWrite(id, undefined, active.patientId); } catch (e) { conflict = e; }
  expect(conflict).toBeInstanceOf(DraftConflictError);
  expect(getFailedWrites()).toHaveLength(1);

  await retryFailedWrite(id, { choice: 'draft', signature: conflict.signature }, active.patientId);
  const events = await db.events.toArray();
  expect(events.find(e => e.value === '39.1')).toMatchObject({ patientDayId: active.id, rowId: 'temp', slot: 3 });
  expect(events.filter(e => e.patientDayId === dayId)).toHaveLength(0);
  expect(getFailedWrites()).toHaveLength(0);
});

it('предлагает активные сутки, если скрыт только лист-дубль', async () => {
  const original = (await db.days.get(dayId))!;
  full = true;
  await expect(updateWithLog(db.days, 'сутки', dayId, original, { doctor: 'ИП' }, 'ТТ')).rejects.toBeTruthy();
  full = false;
  setWriteContext(null);
  await db.days.add({ ...original, id: 'active-day', doctor: 'СМ', problems: 'другая проблема' });
  await archiveDuplicateDay(dayId, 'ТТ');
  await expect(retryFailedWrite(getFailedWrites()[0].id)).rejects.toThrow(/скрыта как дубль/);

  const id = getFailedWrites()[0].id;
  let conflict: any;
  try { await retryFailedWrite(id, undefined, original.patientId); } catch (e) { conflict = e; }
  if (conflict instanceof DraftConflictError) {
    await retryFailedWrite(id, { choice: 'draft', signature: conflict.signature }, original.patientId);
  } else if (conflict) throw conflict;
  expect(await db.days.get('active-day')).toMatchObject({ doctor: 'ИП', problems: 'другая проблема', patientId: original.patientId });
  expect((await db.days.get(dayId))?.doctor).toBe('');
  expect((await db.days.get(dayId))?.archivedAt).toBeTruthy();
});

it('убирает предупреждение о месте после удаления последнего черновика', async () => {
  full = true;
  await expect(write('39.1', 3)).rejects.toBeTruthy();
  await expect(write('39.2', 4)).rejects.toBeTruthy();
  const [a, b] = getFailedWrites();
  discardFailedWrite(a.id);
  expect(getStorageDetail()).toBeTruthy();
  discardFailedWrite(b.id);
  expect(getStorageDetail()).toBeNull();
  restoreStorageDetail();
  expect(getStorageDetail()).toBeNull();
});

it('убирает предупреждение, если врач оставил значение карты для последнего черновика', async () => {
  setWriteContext(null);
  await write('38.0');
  setWriteContext({ root: null, button: null, title: 'Температура · 15:00', scope: dayId, action: 'Сохранить' });
  full = true;
  await expect(write('39.1')).rejects.toBeTruthy();
  full = false;
  const id = getFailedWrites()[0].id;
  let conflict: any;
  try { await retryFailedWrite(id); } catch (e) { conflict = e; }
  await retryFailedWrite(id, { choice: 'current', signature: conflict.signature });
  expect(getStorageDetail()).toBeNull();
});

it('подписывает закрытые и скрытые сутки по их состоянию', () => {
  expect(draftDayState({ id: 'd' }, 'd')).toBe(' (открытый лист)');
  expect(draftDayState({ id: 'd', closedAt: '2026-11-25T15:00:00Z' }, 'd')).toBe(' (закрытые сутки)');
  expect(draftDayState({ id: 'd', archivedAt: '2026-11-25T15:00:00Z' }, 'd')).toBe(' (скрыта как дубль)');
  expect(draftDayState(undefined, 'd')).toBe('');
});
