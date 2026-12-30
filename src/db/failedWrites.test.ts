import 'fake-indexeddb/auto';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { addEvent, createPatientDay, db, getCurrentInitials, retryFailedWrite, setCurrentInitials, setInitialsList, updateWithLog } from './db';
import { FAILED_PREFIX, getFailedWrites, reloadFailedWritesForTest, setWriteContext } from './failedWrites';
import { countPending } from '../sync/engine';
import { getStorageDetail, restoreStorageDetail, setStorageDetail } from '../sync/bus';
import { checkStorageSpace } from '../ui/SyncSection';
import { FailedWritesPanel, SheetWriteError } from '../ui/FailedWrites';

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

it('неудачная запись не попадает в неотправленные и сохраняется в sessionStorage', async () => {
  const before = await countPending();
  full = true;
  await expect(write()).rejects.toBeTruthy();
  expect(getStorageDetail()).toBeTruthy();
  expect(await countPending()).toBe(before);
  expect(getFailedWrites()).toHaveLength(1);
  const d = getFailedWrites()[0];
  expect(d.persisted).toBe('session');
  expect(ss.getItem(FAILED_PREFIX + d.id)).toContain('39.1');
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
  expect(ss.getItem(FAILED_PREFIX + id)).toBeTruthy();
  expect(await db.events.count()).toBe(0);

  full = false;
  await retryFailedWrite(id);
  expect((await db.events.toArray()).map(e => e.value)).toEqual(['39.1']);
  expect(getFailedWrites()).toHaveLength(0);
  expect(ss.getItem(FAILED_PREFIX + id)).toBeNull();
  expect(ls.getItem(FAILED_PREFIX + id)).toBeNull();
});

it('использует localStorage, а затем память и предупреждает в окне ввода', async () => {
  full = true;
  ss.full = true;
  await expect(write()).rejects.toBeTruthy();
  let d = getFailedWrites()[0];
  expect(d.persisted).toBe('local');
  expect(ls.getItem(FAILED_PREFIX + d.id)).toContain('39.1');

  ls.full = true;
  await expect(write('39.2')).rejects.toBeTruthy();
  expect(getFailedWrites()).toHaveLength(1);
  d = getFailedWrites()[0];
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
  expect(getFailedWrites().map(x => x.title)).toEqual(['Температура · 15:00']);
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
