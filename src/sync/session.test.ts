import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { db } from '../db/db';
import { getSyncSettings, updateSyncSettings } from '../db/syncSettings';
import { countPending } from './engine';
import { runSync, syncSignIn, syncSignOut, syncAuthForPush, startAutoSync } from './run';
import { icuClient } from './client';

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const patient = (id: string) => ({ id, code: '', name: 'Тест', species: 'кошка', createdAt: '2026-11-27T05:00:00.000Z', deviceId: 'devA' });

beforeEach(async () => {
  await syncSignOut();
  await Promise.all(db.tables.map(t => t.clear()));
  vi.stubGlobal('navigator', { onLine: true });
});
afterEach(async () => { vi.unstubAllGlobals(); vi.useRealTimers(); await syncSignOut(); });

async function setup(handler: (path: string, init?: RequestInit) => Response | Promise<Response> | undefined) {
  const calls: string[] = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    const p = new URL(String(url)).pathname;
    calls.push(p);
    const custom = await handler(p, init);
    if (custom) return custom;
    if (p === '/auth/login') return json(200, { access_token: 'acc1', refresh_token: 'ref1', expires_in: 3600 });
    if (p === '/auth/refresh') return json(200, { access_token: 'acc2', refresh_token: 'ref2', expires_in: 3600 });
    if (p === '/sync/push') return json(200, { accepted: 1, rejected: [] });
    if (p === '/sync/pull') return json(200, { rows: [] });
    return json(404, {});
  }));
  await syncSignIn('c@example.test', 'password', { url: 'http://localhost:8099' });
  calls.length = 0;
  return calls;
}

describe('сессия при смене сети', () => {
  it('401 на устаревший access-токен обновляет вход и повторяет запрос без повторного входа', async () => {
    const calls = await setup((p, init) => {
      if (p === '/sync/pull' && (init?.headers as Record<string, string>)?.Authorization === 'Bearer acc1')
        return json(401, { error_code: 'invalid_token', message: 'session expired: войдите заново' });
    });
    const r = await runSync();
    expect(r).not.toBeNull();
    expect(calls.filter(c => c === '/auth/refresh')).toHaveLength(1);
    expect(await getSyncSettings()).toMatchObject({ refreshToken: 'ref2', needsLogin: false });
  });

  it('сетевой сбой не сбрасывает токены и не заставляет обновлять действующий access-токен', async () => {
    let fail = true;
    const calls = await setup(p => { if (fail && p === '/sync/pull') throw new TypeError('Load failed'); });
    await db.patients.add(patient('p1'));
    expect(await runSync()).toBeNull();
    expect(await getSyncSettings()).toMatchObject({ refreshToken: 'ref1', needsLogin: false });
    fail = false;
    expect(await runSync()).not.toBeNull();
    expect(calls).not.toContain('/auth/refresh');
  });

  it.each([500, 503, 429])('HTTP %i при обновлении входа сохраняет сессию', async status => {
    await setup(p => p === '/auth/refresh' ? json(status, { message: 'refresh_token: session expired temporarily' }) : undefined);
    // Заставляем обновить access-токен.
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(Date.now() + 2 * 3600_000);
    expect(await runSync()).toBeNull();
    const s = await getSyncSettings();
    expect(s.refreshToken).toBe('ref1');
    expect(s.needsLogin).toBe(false);
    expect(s.lastError).not.toMatch(/войдите заново/i);
  });

  it('ответ Wi-Fi-портала с HTTP 200 не затирает токены и не помечает записи отправленными', async () => {
    let portal = true;
    await setup(p => portal && (p === '/sync/push' || p === '/auth/refresh') ? new Response('<html>portal</html>', { status: 200 }) : undefined);
    await db.patients.add(patient('p1'));
    expect(await runSync()).toBeNull();
    expect(await countPending()).toBe(1);
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(Date.now() + 2 * 3600_000);
    expect(await runSync()).toBeNull();
    expect((await getSyncSettings()).refreshToken).toBe('ref1');
    portal = false;
    expect(await runSync()).not.toBeNull();
    expect(await countPending()).toBe(0);
  });

  it('параллельное обновление входа синхронизацией и уведомлениями — один запрос', async () => {
    const calls = await setup(() => undefined);
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(Date.now() + 2 * 3600_000);
    await Promise.all([runSync(), syncAuthForPush(), syncAuthForPush()]);
    expect(calls.filter(c => c === '/auth/refresh')).toHaveLength(1);
    expect((await getSyncSettings()).refreshToken).toBe('ref2');
  });

  it('действительно отклонённый refresh-токен просит войти заново', async () => {
    await setup(p => p === '/auth/refresh' ? json(401, { error_code: 'refresh_token_not_found', message: 'Invalid Refresh Token: session expired' }) : undefined);
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(Date.now() + 2 * 3600_000);
    expect(await runSync()).toBeNull();
    expect(await getSyncSettings()).toMatchObject({ refreshToken: 'ref1', needsLogin: true });
  });

  it('зависший запрос прерывается по таймауту', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('fetch', vi.fn((_url: string, init?: RequestInit) => new Promise((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })));
    })));
    let error: unknown;
    const p = icuClient('http://localhost:8099', 't').pull({ since: null, limit: 1 }).catch(e => { error = e; });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(error).toBeTruthy();
    await p;
  });
});

describe('полная сверка и локальная запись', () => {
  it('полная сверка заново получает все записи, сохраняя локальные данные и вход', async () => {
    let full = false;
    const pulls: string[] = [];
    await setup(() => undefined);
    const base = globalThis.fetch;
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      const u = new URL(String(url));
      if (u.pathname === '/sync/pull') {
        pulls.push(u.search);
        if (full && !u.searchParams.get('since')) return json(200, { rows: [{
          tbl: 'patients', id: 'remote', data: patient('remote'), updated_at: '2026-11-27T05:00:00.000Z', device_id: 'devA', server_updated_at: '2026-11-27T05:00:01.000Z'
        }] });
      }
      return base(url, init);
    }));
    await runSync();
    await updateSyncSettings({ cursor: '2026-11-27T10:00:00.000Z', cursorId: 'z' });
    await db.patients.add(patient('local'));
    full = true;
    const r = await runSync({ manual: true, full: true });
    expect(r).not.toBeNull();
    expect(pulls[pulls.length - 1]).not.toContain('since=');
    expect((await db.patients.toArray()).map(p => p.id).sort()).toEqual(['local', 'remote']);
    expect(await getSyncSettings()).toMatchObject({ enabled: true, refreshToken: 'ref1', needsLogin: false });
  });

  it('локальная запись сохраняется в Dexie, не дожидаясь сети', async () => {
    await setup(() => undefined);
    let release!: () => void;
    const blocked = new Promise<void>(r => { release = r; });
    const base = globalThis.fetch;
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => { await blocked; return base(url, init); }));
    const sync = runSync();
    try {
      await db.patients.add(patient('offline'));
      expect(await db.patients.get('offline')).toBeTruthy();
      expect(await countPending()).toBe(1);
    } finally { release(); await sync; }
  });
});

describe('автосинхронизация и видимость вкладки', () => {
  it('останавливает опрос в скрытой вкладке, при возврате синхронизирует один раз, отправляет правки через 2,5 с', async () => {
    const calls = await setup(() => undefined);
    const doc = Object.assign(new EventTarget(), { hidden: false, visibilityState: 'visible' });
    const win = new EventTarget();
    vi.stubGlobal('document', doc);
    vi.stubGlobal('window', win);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
    const pulls = () => calls.filter(c => c === '/sync/pull').length;
    const settle = async () => { for (let i = 0; i < 20; i++) await new Promise(r => setImmediate(r)); };
    const stop = startAutoSync();
    try {
      await settle();
      expect(pulls()).toBe(1);
      await vi.advanceTimersByTimeAsync(59_000); await settle();
      expect(pulls()).toBe(1);
      await vi.advanceTimersByTimeAsync(1_000); await settle();
      expect(pulls()).toBe(2);

      const { notifyLocalChange } = await import('./bus');
      notifyLocalChange();
      await vi.advanceTimersByTimeAsync(2_499); await settle();
      expect(pulls()).toBe(2);
      await vi.advanceTimersByTimeAsync(1); await settle();
      expect(pulls()).toBe(3);

      doc.hidden = true; doc.visibilityState = 'hidden'; doc.dispatchEvent(new Event('visibilitychange'));
      expect(vi.getTimerCount()).toBe(0);
      await vi.advanceTimersByTimeAsync(180_000); await settle();
      expect(pulls()).toBe(3);

      doc.hidden = false; doc.visibilityState = 'visible'; doc.dispatchEvent(new Event('visibilitychange'));
      await settle();
      expect(pulls()).toBe(4);
      doc.hidden = true; doc.dispatchEvent(new Event('visibilitychange'));
      doc.hidden = false; doc.dispatchEvent(new Event('visibilitychange'));
      await settle();
      expect(pulls()).toBe(4);
    } finally { stop(); }
    expect(vi.getTimerCount()).toBe(0);
  });

  it('при ошибках увеличивает интервал опроса', async () => {
    let fail = true;
    const calls = await setup(p => fail && p === '/sync/pull' ? json(503, { message: 'down' }) : undefined);
    vi.stubGlobal('document', Object.assign(new EventTarget(), { hidden: false, visibilityState: 'visible' }));
    vi.stubGlobal('window', new EventTarget());
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
    const pulls = () => calls.filter(c => c === '/sync/pull').length;
    const settle = async () => { for (let i = 0; i < 20; i++) await new Promise(r => setImmediate(r)); };
    const stop = startAutoSync();
    try {
      await settle();
      expect(pulls()).toBe(1);
      await vi.advanceTimersByTimeAsync(60_000); await settle();
      expect(pulls()).toBe(1);
      fail = false;
      await vi.advanceTimersByTimeAsync(60_000); await settle();
      expect(pulls()).toBe(2);
      await vi.advanceTimersByTimeAsync(60_000); await settle();
      expect(pulls()).toBe(3);
    } finally { stop(); }
  });
});
