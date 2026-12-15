import { describe, expect, it } from 'vitest';
import { b64uToBytes, fetchPushKey, parseOpenTarget, pushSupport, readPushPrefs, savePushPrefs, sendUnsubscribe } from './push';

const resp = (status: number, body: unknown = {}) => (async () => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })) as unknown as typeof fetch;

describe('уведомления: клиент', () => {
  it('старый сервер (404) — «не поддерживает», без ошибки', async () => {
    expect(await fetchPushKey('https://s.example', 't', resp(404, { error: 'not_found' }))).toEqual({ kind: 'old-server' });
    expect(await fetchPushKey('https://s.example', 't', resp(200, 'ok'))).toEqual({ kind: 'old-server' });
  });
  it('новый сервер отдаёт публичный ключ', async () => {
    expect(await fetchPushKey('https://s.example', 't', resp(200, { publicKey: 'BP4z' }))).toEqual({ kind: 'ok', publicKey: 'BP4z' });
  });
  it('401 — нужен вход', async () => {
    expect((await fetchPushKey('https://s.example', 't', resp(401))).kind).toBe('auth');
  });
  it('нет сети — спокойная ошибка', async () => {
    const f = (async () => { throw new TypeError('fail'); }) as unknown as typeof fetch;
    expect((await fetchPushKey('https://s.example', 't', f)).kind).toBe('error');
  });
  it('отписка на старом сервере не считается ошибкой', async () => {
    expect(await sendUnsubscribe('https://s.example', 't', 'https://p/x', resp(404))).toBe(true);
  });
  it('iPad в Safari без «Домой» — нужна установка; с экрана «Домой» — можно', () => {
    expect(pushSupport({ ua: 'Mozilla/5.0 (iPad; CPU OS 17_0)', iPadOs: false, standalone: false, hasPush: false })).toEqual({ ok: false, reason: 'ios-install' });
    expect(pushSupport({ ua: 'Mozilla/5.0 (Macintosh)', iPadOs: true, standalone: true, hasPush: true })).toEqual({ ok: true });
    expect(pushSupport({ ua: 'Mozilla/5.0 (Windows NT 10.0)', iPadOs: false, standalone: false, hasPush: true })).toEqual({ ok: true });
    expect(pushSupport({ ua: 'Mozilla/5.0 (Windows NT 10.0)', iPadOs: false, standalone: false, hasPush: false })).toEqual({ ok: false, reason: 'unsupported' });
  });
  it('переключатели типов хранятся на устройстве, по умолчанию все включены', () => {
    const m = new Map<string, string>();
    const store = { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => { m.set(k, v); } };
    expect(readPushPrefs(store)).toEqual({ orders: true, labs: true, reassess: true });
    savePushPrefs({ orders: true, labs: false, reassess: true }, store);
    expect(readPushPrefs(store).labs).toBe(false);
  });
  it('ссылка из уведомления разбирается', () => {
    expect(parseOpenTarget('?pushDay=d1&slot=5&row=rx%3Ar1')).toEqual({ dayId: 'd1', slot: 5, row: 'rx:r1' });
    expect(parseOpenTarget('?x=1')).toBeNull();
    expect(parseOpenTarget('?pushDay=d1&slot=99')).toEqual({ dayId: 'd1', slot: null, row: null });
  });
  it('ключ base64url превращается в байты', () => {
    expect([...b64uToBytes('AQID-_8')]).toEqual([1, 2, 3, 251, 255]);
  });
});
