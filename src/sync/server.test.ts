import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { db } from '../db/db';
import { getSyncSettings, updateSyncSettings } from '../db/syncSettings';
import { countPending } from './engine';
import { migrateSyncSettings, syncSignIn, syncSignOut } from './run';
import { icuClient, icuRefresh, icuSignIn } from './client';
import { DEFAULT_ICU_URL, SyncHttpError, describeSyncError, needsRelogin, serverKeyOf, validServerUrl } from './core';
import { syncStatus } from '../ui/SyncSection';

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const tokens = { access_token: 'acc', refresh_token: 'ref', expires_in: 3600 };
const mkPatient = (id: string) => ({ id, code: '', name: id, species: 'кошка', createdAt: '2026-11-27T05:00:00.000Z', deviceId: 'devA' });

beforeEach(async () => { await Promise.all(db.tables.map(t => t.clear())); });
afterEach(() => { vi.unstubAllGlobals(); });

describe('переезд на сервер клиники: настройки', () => {
  it('прежний вход (Supabase) снимается, показывается «Войдите на новый сервер клиники», данные не трогаются', async () => {
    await db.patients.add(mkPatient('p1'));
    await updateSyncSettings({ url: 'https://zaunkcdfafctqmyqmnhv.supabase.co', anonKey: 'k', email: 'z@x.ru', refreshToken: 'old', enabled: true, cursor: '2026-11-27T06:00:00.000Z', lastOkAt: '2026-11-27T06:00:00.000Z' });
    const s = await migrateSyncSettings();
    expect(s).toMatchObject({ provider: 'icu', url: DEFAULT_ICU_URL, refreshToken: '', needsLogin: true, migratedFrom: 'supabase', cursor: null, email: 'z@x.ru' });
    const st = syncStatus(s, false, true, 101);
    expect(st.level).toBe('login'); expect(st.text).toMatch(/Войдите на новый сервер клиники/); expect(st.text).toMatch(/101 запись/); expect(st.reason).toMatch(/прежнему серверу/);
    expect(await db.patients.count()).toBe(1);
    const again = await migrateSyncSettings(); expect(again).toEqual(s);          // повторно ничего не меняет
  });
  it('явный выбор запасного сервера тоже переводится на сервер клиники, очередь и данные на месте', async () => {
    await db.patients.add(mkPatient('p1'));
    await db.syncSent.add({ key: 'patients:already', ms: 1 });
    await updateSyncSettings({ provider: 'supabase', url: 'https://zaunkcdfafctqmyqmnhv.supabase.co', anonKey: 'k', email: 'z@x.ru', refreshToken: 'old', enabled: true, serverKey: serverKeyOf('supabase', 'https://zaunkcdfafctqmyqmnhv.supabase.co'), cursor: '2026-11-27T06:00:00.000Z' });
    const s = await migrateSyncSettings();
    expect(s).toMatchObject({ provider: 'icu', url: DEFAULT_ICU_URL, refreshToken: '', needsLogin: true, migratedFrom: 'supabase', cursor: null, email: 'z@x.ru' });
    expect(await db.patients.count()).toBe(1);
    expect(await db.syncSent.count()).toBe(1); // очередь не трогаем; при входе на сервер клиники уйдёт всё заново
  });
  it('устройство, которое не входило, просто получает сервер клиники по умолчанию', async () => {
    const s = await migrateSyncSettings();
    expect(s).toMatchObject({ provider: 'icu', url: DEFAULT_ICU_URL }); expect(s.needsLogin).toBeUndefined();
    expect(syncStatus(s, false, true).level).toBe('off');
  });
});

describe('вход на сервер: смена сервера сбрасывает курсор и ставит всё в очередь', () => {
  it('новый сервер: syncSent очищается, курсор null, 101 запись снова ждёт отправки; тот же сервер — ничего не сбрасывается', async () => {
    const calls: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string) => { calls.push(String(url)); return json(200, tokens); }));
    for (let i = 0; i < 5; i++) await db.patients.add(mkPatient('p' + i));
    // как будто всё уже ушло на Supabase
    await db.syncSent.bulkPut((await db.patients.toArray()).map(p => ({ key: `patients:${p.id}`, ms: Date.parse(p.updatedAt ?? p.createdAt) })));
    await updateSyncSettings({ provider: 'supabase', url: 'https://zaunkcdfafctqmyqmnhv.supabase.co', anonKey: 'k', serverKey: serverKeyOf('supabase', 'https://zaunkcdfafctqmyqmnhv.supabase.co'), cursor: '2026-11-27T06:00:00.000Z', cursorId: 'x', lastReceived: 7 });
    expect(await countPending()).toBe(0);

    await syncSignIn('c@x.ru', 'pw-123456789', { url: 'http://localhost:8099' });
    expect(calls[0]).toBe('http://localhost:8099/auth/login');
    expect(await countPending()).toBe(5);
    expect(await getSyncSettings()).toMatchObject({ provider: 'icu', url: 'http://localhost:8099', cursor: null, cursorId: null, refreshToken: 'ref', needsLogin: false, migratedFrom: null, serverKey: 'icu|http://localhost:8099' });

    await db.syncSent.bulkPut((await db.patients.toArray()).map(p => ({ key: `patients:${p.id}`, ms: Date.parse(p.updatedAt ?? p.createdAt) })));
    await updateSyncSettings({ cursor: '2026-11-27T09:00:00.000Z' });
    await syncSignOut();
    await syncSignIn('c@x.ru', 'pw-123456789', { url: 'http://localhost:8099/' });   // тот же сервер
    expect(await countPending()).toBe(0);
    expect((await getSyncSettings()).cursor).toBe('2026-11-27T09:00:00.000Z');
  });
  it('пароль не сохраняется; вход идёт только на сервер клиники', async () => {
    const urls: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string) => { urls.push(String(url)); return json(200, tokens); }));
    await syncSignIn('c@x.ru', 'secret-password-1', { url: 'https://icu.152-234-212-35.sslip.io' });
    expect(urls[0]).toBe('https://icu.152-234-212-35.sslip.io/auth/login');
    expect(JSON.stringify(await getSyncSettings())).not.toContain('secret-password-1');
    await expect(syncSignIn('c@x.ru', 'p', { url: 'http://example.com' })).rejects.toThrow(/https/);
  });
  it('адрес: https или localhost', () => {
    expect(validServerUrl('https://icu.152-234-212-35.sslip.io')).toBe(true);
    expect(validServerUrl('http://localhost:4190')).toBe(true);
    expect(validServerUrl('http://example.com')).toBe(false);
  });
});

describe('транспорт сервера клиники', () => {
  it('push и pull: адреса, заголовки, разбор ответа', async () => {
    const seen: { url: string; init?: RequestInit }[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      seen.push({ url: String(url), init });
      if (String(url).includes('/sync/push')) return json(200, { accepted: 1, rejected: ['patients:p9'] });
      return json(200, { rows: [{ tbl: 'patients', id: 'p1', data: { id: 'p1' }, updated_at: '2026-11-27T10:00:00.000Z', device_id: 'd', server_updated_at: '2026-11-27T10:00:01.000Z' }] });
    }));
    const c = icuClient('https://icu.example/', 'TOK');
    expect(await c.push([{ tbl: 'patients', id: 'p9', data: {}, updated_at: '2026-11-27T10:00:00.000Z', device_id: 'd' }])).toEqual(['patients:p9']);
    expect(seen[0].url).toBe('https://icu.example/sync/push');
    expect((seen[0].init!.headers as Record<string, string>).Authorization).toBe('Bearer TOK');
    expect(JSON.parse(String(seen[0].init!.body)).rows).toHaveLength(1);
    const rows = await c.pull({ since: '2026-11-27T09:58:00.000Z', limit: 500, afterId: 'abc' });
    expect(rows).toHaveLength(1);
    expect(seen[1].url).toBe('https://icu.example/sync/pull?limit=500&since=2026-11-27T09%3A58%3A00.000Z&after_id=abc');
    await c.pull({ since: null, limit: 10 });
    expect(seen[2].url).toBe('https://icu.example/sync/pull?limit=10');
  });
  it('ошибки сервера клиники читаются: неверный пароль, устаревший вход, блокировка попыток, чужой сайт', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => json(401, { error_code: 'invalid_credentials', message: 'Invalid login credentials' })));
    const e1 = await icuSignIn('https://icu.example', 'a@b.c', 'x').catch(e => e);
    expect(e1).toBeInstanceOf(SyncHttpError); expect(describeSyncError(e1, { provider: 'icu' })).toMatch(/Неверная почта или пароль/);
    vi.stubGlobal('fetch', vi.fn(async () => json(401, { error_code: 'refresh_token_not_found', message: 'Invalid Refresh Token: session expired' })));
    const e2 = await icuRefresh('https://icu.example', 'r').catch(e => e); expect(needsRelogin(e2)).toBe(true);
    vi.stubGlobal('fetch', vi.fn(async () => json(401, { error_code: 'invalid_token', message: 'session expired: войдите заново' })));
    const e3 = await icuClient('https://icu.example', 't').pull({ since: null, limit: 1 }).catch(e => e); expect(needsRelogin(e3)).toBe(false);
    vi.stubGlobal('fetch', vi.fn(async () => json(429, { error_code: 'too_many_attempts', message: 'Слишком много неудачных попыток входа. Повторите через 15 мин.' })));
    const e4 = await icuSignIn('https://icu.example', 'a@b.c', 'x').catch(e => e); expect(describeSyncError(e4, { provider: 'icu' })).toMatch(/Слишком много/);
    vi.stubGlobal('fetch', vi.fn(async () => json(404, { error_code: 'not_found', message: 'Not found' })));
    const e5 = await icuClient('https://icu.example', 't').pull({ since: null, limit: 1 }).catch(e => e);
    expect(describeSyncError(e5, { provider: 'icu' })).toMatch(/Сервер клиники не нашёл/); expect(describeSyncError(e5, { provider: 'icu' })).not.toMatch(/Supabase/);
    vi.stubGlobal('fetch', vi.fn(async () => json(200, { oops: true })));
    await expect(icuClient('https://icu.example', 't').pull({ since: null, limit: 1 })).rejects.toBeInstanceOf(SyncHttpError);
  });
});
