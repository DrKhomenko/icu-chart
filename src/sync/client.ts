import { normalizeUrl, REMOTE_TABLE, SyncHttpError, SyncStepError, type PushResult, type RemoteRow, type SyncStep } from './core';
import { syncClockFromHeader } from '../core/clock';

export interface Session { accessToken: string; refreshToken: string; expiresAt: number }
export interface PullOpts { since: string | null; limit: number; afterId?: string | null }
export interface SyncClient {
  /** Возвращает «tbl:id» строк, которые сервер не принял, потому что у него версия новее. */
  /** Отклонённые «tbl:id». Сервер 1.5.2 добавляет results — кладём их свойством массива, старые серверы и тестовые клиенты отдают просто массив. */
  push(rows: RemoteRow[]): Promise<string[] & { results?: PushResult[] }>;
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

const TIMEOUT_MS = 30_000;
async function send(url: string, init: RequestInit, step: SyncStep): Promise<any> {
  // При смене Wi-Fi запрос может зависнуть и заблокировать все следующие синхронизации.
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  try {
    let res: Response;
    try { res = await fetch(url, { ...init, signal: ctrl.signal }); }
    catch (e) { throw new SyncStepError(step, e); }
    syncClockFromHeader(res.headers.get('date'));
    try { return await j(res, step); }
    catch (e) { throw e instanceof SyncHttpError ? e : new SyncStepError(step, e); }
  } finally { clearTimeout(timer); }
}

const toSession = (b: any, step: SyncStep): Session => {
  if (!b || typeof b.access_token !== 'string' || !b.access_token.trim() || typeof b.refresh_token !== 'string' || !b.refresh_token.trim())
    throw new SyncHttpError(502, 'Сервер вернул неожиданный ответ при проверке входа', '', '', step);
  return { accessToken: b.access_token, refreshToken: b.refresh_token, expiresAt: Date.now() + (Number(b.expires_in) || 3600) * 1000 };
};

// ---------- Сервер клиники (свой VPS) ----------
export async function icuSignIn(url: string, email: string, password: string): Promise<Session> {
  return toSession(await send(`${normalizeUrl(url)}/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password }) }, 'signin'), 'signin');
}
export async function icuRefresh(url: string, refreshToken: string): Promise<Session> {
  return toSession(await send(`${normalizeUrl(url)}/auth/refresh`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ refresh_token: refreshToken }) }, 'refresh'), 'refresh');
}
export function icuClient(url: string, accessToken: string): SyncClient {
  const base = normalizeUrl(url);
  const h = { Authorization: `Bearer ${accessToken}`, Accept: 'application/json' };
  return {
    async push(rows) {
      if (!rows.length) return [];
      const res = await send(`${base}/sync/push`, { method: 'POST', headers: { ...h, 'Content-Type': 'application/json' }, body: JSON.stringify({ rows }) }, 'push');
      if (!Array.isArray(res?.rejected)) throw new SyncHttpError(502, 'Сервер не подтвердил получение записей', '', clip(JSON.stringify(res) ?? ''), 'push');
      const rejected: string[] & { results?: PushResult[] } = res.rejected.map(String);
      if (Array.isArray(res?.results)) rejected.results = res.results;
      return rejected;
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
