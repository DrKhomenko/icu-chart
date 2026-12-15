// Web Push для листа ОРИТ. Подписка хранится в браузере; на сервер уходит endpoint, ключи подписки, id устройства, инициалы и переключатели типов.
// Старый сервер (без /push/*) отвечает 404 — тогда показываем «сервер пока не поддерживает уведомления» и ничего не ломаем.
import { normalizeUrl } from '../sync/core';

export type PushType = 'orders' | 'labs' | 'reassess';
export type PushPrefs = Record<PushType, boolean>;
export const PUSH_TYPES: { id: PushType; label: string }[] = [
  { id: 'orders', label: 'Назначения: пора и просрочено' },
  { id: 'labs', label: 'Готовые анализы (с другого устройства)' },
  { id: 'reassess', label: 'Переоценка' },
];
export const DEFAULT_PUSH_PREFS: PushPrefs = { orders: true, labs: true, reassess: true };
const PREFS_KEY = 'icu.pushPrefs';
const ON_KEY = 'icu.pushOn';

export function readPushPrefs(store: Pick<Storage, 'getItem'> | null = typeof localStorage !== 'undefined' ? localStorage : null): PushPrefs {
  try {
    const v = JSON.parse(store?.getItem(PREFS_KEY) || '{}') as Record<string, unknown>;
    const out = { ...DEFAULT_PUSH_PREFS };
    for (const k of Object.keys(out) as PushType[]) if (typeof v[k] === 'boolean') out[k] = v[k] as boolean;
    return out;
  } catch { return { ...DEFAULT_PUSH_PREFS }; }
}
export function savePushPrefs(p: PushPrefs, store: Pick<Storage, 'setItem'> | null = typeof localStorage !== 'undefined' ? localStorage : null): void {
  try { store?.setItem(PREFS_KEY, JSON.stringify(p)); } catch { /* приватный режим */ }
}

export type PushSupport = { ok: true } | { ok: false; reason: 'unsupported' | 'ios-install' };

export interface SupportEnv { ua: string; iPadOs: boolean; standalone: boolean; hasPush: boolean }
export function supportEnv(): SupportEnv {
  if (typeof navigator === 'undefined' || typeof window === 'undefined') return { ua: '', iPadOs: false, standalone: false, hasPush: false };
  const ua = navigator.userAgent;
  return {
    ua,
    iPadOs: /Macintosh/.test(ua) && navigator.maxTouchPoints > 1,
    standalone: (navigator as Navigator & { standalone?: boolean }).standalone === true || !!window.matchMedia?.('(display-mode: standalone)').matches,
    hasPush: 'PushManager' in window && 'Notification' in window && 'serviceWorker' in navigator,
  };
}
/** Поддержка: Push API + service worker. На iPhone/iPad push есть только у приложения, добавленного на экран «Домой» (iOS 16.4+). */
export function pushSupport(e: SupportEnv = supportEnv()): PushSupport {
  const iOS = /iPad|iPhone|iPod/.test(e.ua) || e.iPadOs;
  if (iOS && !e.standalone) return { ok: false, reason: 'ios-install' };
  if (!e.hasPush) return iOS ? { ok: false, reason: 'ios-install' } : { ok: false, reason: 'unsupported' };
  return { ok: true };
}

export function b64uToBytes(s: string): Uint8Array<ArrayBuffer> {
  const pad = '='.repeat((4 - (s.length % 4)) % 4);
  const bin = atob((s + pad).replace(/-/g, '+').replace(/_/g, '/'));
  const out = new Uint8Array(new ArrayBuffer(bin.length));
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export type KeyResult = { kind: 'ok'; publicKey: string } | { kind: 'old-server' } | { kind: 'auth' } | { kind: 'error'; message: string };

/** Публичный VAPID-ключ. 404 — сервер старый или уведомления на нём выключены. */
export async function fetchPushKey(url: string, token: string, f: typeof fetch = fetch): Promise<KeyResult> {
  let res: Response;
  try { res = await f(`${normalizeUrl(url)}/push/key`, { headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' } }); }
  catch { return { kind: 'error', message: 'Нет связи с сервером' }; }
  if (res.status === 404 || res.status === 405 || res.status === 501) return { kind: 'old-server' };
  if (res.status === 401 || res.status === 403) return { kind: 'auth' };
  if (!res.ok) return { kind: 'error', message: `Сервер ответил ${res.status}` };
  try { const b = await res.json(); return typeof b?.publicKey === 'string' && b.publicKey ? { kind: 'ok', publicKey: b.publicKey } : { kind: 'old-server' }; }
  catch { return { kind: 'old-server' }; }
}

export async function sendSubscription(url: string, token: string, body: { subscription: unknown; deviceId: string; initials: string; prefs: PushPrefs; windowMin: number | null }, f: typeof fetch = fetch): Promise<boolean> {
  try {
    const res = await f(`${normalizeUrl(url)}/push/subscribe`, { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    return res.ok;
  } catch { return false; }
}
export async function sendUnsubscribe(url: string, token: string, endpoint: string, f: typeof fetch = fetch): Promise<boolean> {
  try {
    const res = await f(`${normalizeUrl(url)}/push/unsubscribe`, { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ endpoint }) });
    return res.ok || res.status === 404;
  } catch { return false; }
}

export const pushFlagOn = () => { try { return localStorage.getItem(ON_KEY) === '1'; } catch { return false; } };
export const setPushFlag = (on: boolean) => { try { if (on) localStorage.setItem(ON_KEY, '1'); else localStorage.removeItem(ON_KEY); } catch { /* нет хранилища */ } };

export interface OpenTarget { dayId: string; slot: number | null; row: string | null }
/** Ссылка из уведомления: ?pushDay=…&slot=…&row=… */
export function parseOpenTarget(search: string): OpenTarget | null {
  const q = new URLSearchParams(search);
  const dayId = q.get('pushDay');
  if (!dayId) return null;
  const s = q.get('slot'); const slot = s != null && /^\d{1,2}$/.test(s) && Number(s) < 24 ? Number(s) : null;
  return { dayId, slot, row: q.get('row') };
}
