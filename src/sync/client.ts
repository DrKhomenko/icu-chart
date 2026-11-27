import { normalizeUrl, REMOTE_TABLE, SyncHttpError, SyncStepError, type RemoteRow, type SyncStep } from './core';

export interface Session { accessToken: string; refreshToken: string; expiresAt: number }
export interface PullOpts { since: string | null; limit: number; afterId?: string | null }
export interface SyncClient {
  /** Возвращает «tbl:id» строк, которые сервер не принял, потому что у него версия новее. */
  push(rows: RemoteRow[]): Promise<string[]>;
  pull(opts: PullOpts): Promise<RemoteRow[]>;
}

function clip(s: string, n = 400): string { return s.replace(/\s+/g, ' ').slice(0, n); }

async function j(res: Response, step: SyncStep) {
  const text = await res.text();
  let body: any = null; try { body = text ? JSON.parse(text) : null; } catch { body = text; }
  if (!res.ok) {
    const m = body?.error_description || body?.msg || body?.message || body?.error || `HTTP ${res.status}`;
    throw new SyncHttpError(res.status, String(m), String(body?.error_code ?? body?.code ?? ''), clip(text), step);
  }
  return body;
}

async function send(url: string, init: RequestInit, step: SyncStep): Promise<any> {
  let res: Response;
  try { res = await fetch(url, init); }
  catch (e) { throw new SyncStepError(step, e); }
  return j(res, step);
}

const toSession = (b: any): Session => ({ accessToken: b.access_token, refreshToken: b.refresh_token, expiresAt: Date.now() + (Number(b.expires_in) || 3600) * 1000 });

/** Вход пользователем клиники (Supabase Auth, почта и пароль). Пароль нигде не сохраняется. */
export async function signIn(url: string, anonKey: string, email: string, password: string): Promise<Session> {
  const body = await send(`${normalizeUrl(url)}/auth/v1/token?grant_type=password`, { method: 'POST', headers: { apikey: anonKey, 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password }) }, 'signin');
  return toSession(body);
}
export async function refreshSession(url: string, anonKey: string, refreshToken: string): Promise<Session> {
  const body = await send(`${normalizeUrl(url)}/auth/v1/token?grant_type=refresh_token`, { method: 'POST', headers: { apikey: anonKey, 'Content-Type': 'application/json' }, body: JSON.stringify({ refresh_token: refreshToken }) }, 'refresh');
  return toSession(body);
}

export function httpClient(url: string, anonKey: string, accessToken: string): SyncClient {
  const base = normalizeUrl(url);
  const auth = { apikey: anonKey, Authorization: `Bearer ${accessToken}` };
  return {
    async push(rows) {
      if (!rows.length) return [];
      const res = await send(`${base}/rest/v1/rpc/icu_sync_push`, { method: 'POST', headers: { ...auth, 'Content-Type': 'application/json', Accept: 'application/json' }, body: JSON.stringify({ p_rows: rows }) }, 'push');
      return Array.isArray(res) ? res.map(String) : [];
    },
    async pull({ since, limit, afterId }) {
      const q = new URLSearchParams({ select: '*', order: 'server_updated_at.asc,id.asc', limit: String(limit) });
      if (since && afterId) {
        // Ключ-пагинация: не потерять строки с тем же server_updated_at, что у курсора.
        q.set('or', `(and(server_updated_at.eq.${since},id.gt.${afterId}),server_updated_at.gt.${since})`);
      } else if (since) {
        q.set('server_updated_at', `gt.${since}`);
      }
      const res = await send(`${base}/rest/v1/${REMOTE_TABLE}?${q}`, { headers: { ...auth, Accept: 'application/json' } }, 'pull');
      if (!Array.isArray(res)) throw new SyncHttpError(200, 'Сервер вернул неожиданный ответ при получении записей', '', clip(JSON.stringify(res)), 'pull');
      return res as RemoteRow[];
    },
  };
}

// ---------- Сервер клиники (свой VPS): те же правила слияния, другой протокол ----------
export async function icuSignIn(url: string, email: string, password: string): Promise<Session> {
  return toSession(await send(`${normalizeUrl(url)}/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password }) }, 'signin'));
}
export async function icuRefresh(url: string, refreshToken: string): Promise<Session> {
  return toSession(await send(`${normalizeUrl(url)}/auth/refresh`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ refresh_token: refreshToken }) }, 'refresh'));
}
export function icuClient(url: string, accessToken: string): SyncClient {
  const base = normalizeUrl(url);
  const h = { Authorization: `Bearer ${accessToken}`, Accept: 'application/json' };
  return {
    async push(rows) {
      if (!rows.length) return [];
      const res = await send(`${base}/sync/push`, { method: 'POST', headers: { ...h, 'Content-Type': 'application/json' }, body: JSON.stringify({ rows }) }, 'push');
      return Array.isArray(res?.rejected) ? res.rejected.map(String) : [];
    },
    async pull({ since, limit, afterId }) {
      const q = new URLSearchParams({ limit: String(limit) });
      if (since) q.set('since', since);
      if (since && afterId) q.set('after_id', afterId);
      const res = await send(`${base}/sync/pull?${q}`, { headers: h }, 'pull');
      if (!Array.isArray(res?.rows)) throw new SyncHttpError(200, 'Сервер вернул неожиданный ответ при получении записей', '', clip(JSON.stringify(res)), 'pull');
      return res.rows as RemoteRow[];
    },
  };
}
