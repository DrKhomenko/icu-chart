// Логика синхронизации без сети и без базы. Модель: записи только добавляются и сливаются по id; при расхождении побеждает более поздняя правка
// (updatedAt, затем id устройства). Удалений нет ни здесь, ни на сервере.
export const SYNC_TABLES = ['patients', 'days', 'prescriptions', 'events', 'edits', 'normSets', 'refSets', 'outcomes', 'infEvents', 'photos'] as const;
export type SyncTable = typeof SYNC_TABLES[number];
/** Фото в синхронизацию не входят: тяжёлые, остаются на своём устройстве (переносятся файлом резервной копии). */
export const REMOTE_TABLE = 'icu_records';
/** Сервер клиники (VPS Александра). Адрес можно поменять в Настройках → Синхронизация → «Сервер синхронизации». */
export const DEFAULT_ICU_URL = 'https://icu.152-234-212-35.sslip.io';
/** 'supabase' встречается только в уже сохранённых настройках старых версий — переезд переводит их на 'icu'. */
export type Provider = 'icu';
export type LegacyProvider = 'icu' | 'supabase';
export const SERVER_LABEL = 'Сервер клиники';
/** Ключ сервера: при его смене курсор забора сбрасывается, а все локальные записи снова встают в очередь на отправку. */
export const serverKeyOf = (provider: string, url: string): string => `${provider}|${normalizeUrl(url).toLowerCase()}`;
export const hostOf = (url: string): string => normalizeUrl(url).replace(/^https?:\/\//i, '');

export interface Row {
  id: string; updatedAt?: string; createdAt?: string; at?: string; deviceId?: string; [k: string]: unknown;
  /** icu-sync 1.5.2: время этой правки на сервере (effective_updated_at), если часы устройства были впереди. Исходный updatedAt не меняется. */
  serverUpdatedAt?: string;
  /** Время правки локальной записи, к которому относятся serverUpdatedAt и serverWins: правка после этого делает их недействительными. */
  serverSeenAt?: string;
  /** Сервер сообщил, что его текущая запись другая (повтор с другим stored или rejected): при pull взять серверную, если локальную не правили. */
  serverWins?: boolean;
}
export interface PushResult { tbl: string; id: string; status: 'stored' | 'duplicate' | 'rejected'; client_updated_at?: string; effective_updated_at?: string; stored?: RemoteRow }
export interface RemoteRow { tbl: SyncTable; id: string; data: Record<string, unknown>; updated_at: string; device_id: string; server_updated_at?: string }

const EPOCH = '1970-01-01T00:00:00.000Z';
/** Время последней правки записи. У записей, созданных до синхронизации, поля updatedAt нет — берём время создания. */
export function stampOf(r: Row): string { return r.updatedAt || r.createdAt || r.at || EPOCH; }
const LOCAL_ONLY = ['serverUpdatedAt', 'serverSeenAt', 'serverWins'] as const;
/** Локальную запись не правили с тех пор, как сервер сообщил своё время или свою версию. */
export const serverSeenUnchanged = (l: Row) => l.serverSeenAt === stampOf(l);
/** Время локальной записи для сравнения с сервером: серверное, если часы устройства были впереди и запись с тех пор не правили. */
export function localCompareMs(l: Row): number {
  if (l.serverUpdatedAt && serverSeenUnchanged(l)) { const t = Date.parse(l.serverUpdatedAt); if (Number.isFinite(t)) return t; }
  return stampMs(l);
}
export function stampMs(r: Row): number { const t = Date.parse(stampOf(r)); return Number.isFinite(t) ? t : 0; }
export const isoOf = (s: string): string => { const t = Date.parse(s); return new Date(Number.isFinite(t) ? t : 0).toISOString(); };
export const keyOf = (t: SyncTable, id: string) => `${t}:${id}`;
export const isSyncTable = (t: string): t is SyncTable => (SYNC_TABLES as readonly string[]).includes(t);

/** >0: a новее b. Сначала время, при равенстве — id устройства (одинаково на всех устройствах). */
export function compareVersions(a: { ms: number; dev: string }, b: { ms: number; dev: string }): number {
  if (a.ms !== b.ms) return a.ms > b.ms ? 1 : -1;
  return a.dev === b.dev ? 0 : a.dev > b.dev ? 1 : -1;
}
export type MergeDecision = 'insert' | 'apply' | 'conflict' | 'keepLocal' | 'same';
/** Что делать с пришедшей строкой. conflict — локальная неотправленная правка старее серверной: берём серверную, локальную сохраняем в журнале. */
export function decideMerge(local: Row | undefined, remote: { ms: number; dev: string }, sentMs: number | undefined): MergeDecision {
  if (!local) return 'insert';
  if (local.serverWins && serverSeenUnchanged(local)) return sentMs !== stampMs(local) ? 'conflict' : 'apply';
  const cmp = compareVersions(remote, { ms: localCompareMs(local), dev: String(local.deviceId ?? '') });
  if (cmp === 0) return 'same';
  if (cmp < 0) return 'keepLocal';
  return sentMs !== stampMs(local) ? 'conflict' : 'apply';
}

/** Копия, которую можно отправить JSON-ом: Date → ISO, без функций и циклических ссылок. */
export function jsonSafe<T>(v: T): T {
  return JSON.parse(JSON.stringify(v, (_k, val) => {
    if (typeof val === 'bigint') return String(val);
    if (val instanceof Date) return val.toISOString();
    if (typeof val === 'undefined' || typeof val === 'function' || typeof val === 'symbol') return undefined;
    return val;
  }));
}

export function toRemote(tbl: SyncTable, rec: Row): RemoteRow {
  if (!rec || typeof rec !== 'object') throw new Error(`запись ${tbl} пуста`);
  if (!rec.id) throw new Error(`запись ${tbl} без id`);
  const data = jsonSafe({ ...rec, updatedAt: stampOf(rec) }) as Record<string, unknown>;
  for (const k of LOCAL_ONLY) delete data[k];
  return { tbl, id: String(rec.id), data, updated_at: isoOf(stampOf(rec)), device_id: String(rec.deviceId ?? '') };
}

/** Снимок локальной версии для журнала конфликтов: без служебных полей синхронизации. */
export function conflictSnapshot(rec: Row): string {
  const data = { ...rec };
  for (const k of LOCAL_ONLY) delete data[k];
  return JSON.stringify(data);
}

/** Привести ответ сервера к RemoteRow. data может прийти строкой; неизвестная таблица — null. */
export function normalizeRemote(raw: unknown): RemoteRow | null {
  if (!raw || typeof raw !== 'object') return null;
  const o = raw as Record<string, unknown>;
  let data: unknown = o.data;
  if (typeof data === 'string') {
    try { data = JSON.parse(data); } catch { data = {}; }
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) data = {};
  const tbl = String(o.tbl ?? '').trim();
  const id = String(o.id ?? (data as Row).id ?? '').trim();
  if (!isSyncTable(tbl) || !id) return null;
  return { tbl, id, data: data as Record<string, unknown>, updated_at: String(o.updated_at ?? ''), device_id: String(o.device_id ?? ''), server_updated_at: o.server_updated_at ? String(o.server_updated_at) : undefined };
}

export function fromRemote(r: RemoteRow): Row {
  const data = (r.data && typeof r.data === 'object' && !Array.isArray(r.data)) ? r.data : {};
  const local = { ...(data as Row) };
  for (const k of LOCAL_ONLY) delete local[k];
  return { ...local, id: r.id, updatedAt: isoOf(r.updated_at) };
}
export const remoteVersion = (r: RemoteRow) => ({ ms: Date.parse(r.updated_at) || 0, dev: r.device_id ?? '' });

export const cursorBack = (cursor: string | null): string | null => (cursor ? new Date((Date.parse(cursor) || 0) - 120_000).toISOString() : null);

export type SyncStep = 'signin' | 'refresh' | 'push' | 'pull' | 'apply' | 'unknown';
export const STEP_RU: Record<SyncStep, string> = {
  signin: 'вход',
  refresh: 'обновление входа',
  push: 'отправка',
  pull: 'получение',
  apply: 'применение',
  unknown: 'синхронизация',
};

export class SyncHttpError extends Error {
  constructor(public status: number, msg: string, public code = '', public body = '', public step: SyncStep = 'unknown') { super(msg); this.name = 'SyncHttpError'; }
}

/** Ошибка ввода пользователя (неверный адрес и т. п.): показывается как есть, без технической строки. */
export class UserInputError extends Error { constructor(msg: string) { super(msg); this.name = 'UserInputError'; } }

export class SyncStepError extends Error {
  constructor(public step: SyncStep, cause: unknown) {
    const msg = cause instanceof Error ? cause.message : String(cause);
    super(msg);
    this.name = cause instanceof Error ? cause.name : 'SyncStepError';
    this.cause = cause;
  }
}

export function stepOf(e: unknown): SyncStep {
  if (e instanceof SyncHttpError || e instanceof SyncStepError) return e.step;
  return 'unknown';
}

const NET_RE = /failed to fetch|networkerror|load failed|network request failed|the internet connection appears to be offline|отказ в подключении|networkerror when attempting to fetch|network connection was lost|connection (was )?(lost|reset)|timed out/i;

/** Настоящий сетевой сбой: отказ fetch / NetworkError / нет сети. Обычный TypeError сюда не входит. */
export function isNetworkError(e: unknown, online = true): boolean {
  const msg = String((e as Error)?.message ?? e);
  const name = (e as Error)?.name ?? '';
  const looksNet = name === 'NetworkError' || name === 'AbortError' || NET_RE.test(msg);
  if (!looksNet) return false;
  if (!online) return true;
  return looksNet;
}

export const STORAGE_ERROR = 'На компьютере/планшете нет места. Данные на этом устройстве целы, но не сохраняются и не отправляются. Освободите место и повторите сохранение. Не очищайте данные сайта — пропадут неотправленные записи.';

/** Переполнен диск или квота браузера; Dexie хранит исходную ошибку в inner, обёртки — в cause. */
export function isStorageError(e: unknown, seen = new Set<unknown>()): boolean {
  if (e == null || seen.has(e)) return false;
  if (typeof e === 'string') return /quota|full[ -]*disk|disk[ -]*(?:is[ -]*)?full|ENOSPC/i.test(e);
  if (typeof e !== 'object') return false;
  seen.add(e);
  const o = e as { name?: unknown; message?: unknown; inner?: unknown; cause?: unknown; failures?: unknown };
  if (isStorageError(o.name, seen) || isStorageError(o.message, seen) || isStorageError(o.inner, seen) || isStorageError(o.cause, seen)) return true;
  return Array.isArray(o.failures) && o.failures.some(f => isStorageError(f, seen));
}

/** Технический текст ошибки диска, включая вложенную причину. */
export function storageErrorDetail(e: unknown): string {
  const parts: string[] = [];
  const seen = new Set<unknown>();
  const walk = (v: unknown) => {
    if (v == null || seen.has(v)) return;
    seen.add(v);
    if (typeof v === 'string') { if (v && !parts.some(p => p.includes(v))) parts.push(v); return; }
    if (typeof v !== 'object') return;
    const o = v as { name?: unknown; message?: unknown; inner?: unknown; cause?: unknown; failures?: unknown };
    const m = typeof o.message === 'string' ? o.message : '';
    const n = typeof o.name === 'string' ? o.name : '';
    const t = m ? (n && !m.startsWith(n) ? n + ': ' + m : m) : n;
    if (t && !parts.some(p => p.includes(m || t))) parts.push(t);
    walk(o.inner); walk(o.cause);
    if (Array.isArray(o.failures)) o.failures.forEach(walk);
  };
  walk(e);
  return parts.join(' · ').replace(/\s+/g, ' ').slice(0, 400);
}

function techLine(e: unknown, step: SyncStep): string {
  const parts = [`шаг: ${STEP_RU[step]}`];
  if (e instanceof SyncHttpError) {
    parts.push(`HTTP ${e.status}`);
    if (e.code) parts.push(`код ${e.code}`);
    const body = (e.body || e.message).replace(/\s+/g, ' ').slice(0, 280);
    if (body) parts.push(body);
  } else {
    const name = e instanceof Error ? e.name : typeof e;
    const msg = e instanceof Error ? e.message : String(e);
    parts.push(`${name}: ${msg}`.slice(0, 280));
  }
  return parts.join(' · ');
}

export interface ExplainedError { message: string; tech: string; network: boolean; step: SyncStep }

/** Человеческое объяснение + техническая строка (имя, текст, HTTP, шаг). «Нет связи» — только у сетевых сбоев. */
export function explainSyncError(e: unknown, opts?: { online?: boolean; step?: SyncStep; provider?: Provider }): ExplainedError {
  const step = opts?.step ?? stepOf(e);
  const online = opts?.online ?? (typeof navigator !== 'undefined' ? navigator.onLine : true);
  const tech = techLine(e, step);
  if (e instanceof UserInputError) return { message: e.message, tech: '', network: false, step };
  if (isStorageError(e)) {
    const detail = storageErrorDetail(e);
    return { message: STORAGE_ERROR, tech: detail === STORAGE_ERROR ? '' : detail, network: false, step };
  }
  const at = `на шаге «${STEP_RU[step]}»`;
  const intact = 'Данные сохранены на устройстве и уйдут при следующей синхронизации.';

  if (e instanceof SyncHttpError) {
    const raw = `${e.message}${e.status ? ` (HTTP ${e.status})` : ''}`;
    let message: string;
    if (/invalid login|invalid_credentials/i.test(e.message) || e.code === 'invalid_credentials') message = `Неверная почта или пароль ${at}. ${raw}`;
    else if (needsRelogin(e)) message = `Вход устарел — войдите заново. ${raw}`;
    else if (e.status === 401 || e.status === 403) message = `Нет доступа ${at} (вход не принят сервером или запрещено правилами доступа). ${raw}`;
    else if (e.status === 429) message = `${e.message} (HTTP 429)`;
    else if (e.status === 404 || e.status === 405) message = `Сервер клиники не нашёл нужный адрес ${at} — проверьте адрес сервера в Настройках. ${raw}`;
    else if (e.status >= 500) message = `Сервер временно не отвечает ${at}. ${raw}`;
    else message = `Ошибка сервера ${at}. ${raw}`;
    return { message, tech, network: false, step };
  }

  if (isNetworkError(e, online)) {
    if (!online) return { message: `Нет связи с сервером ${at} — проверьте интернет. ${intact}`, tech, network: true, step };
    return { message: `Не удалось обратиться к серверу ${at}. Интернет на устройстве есть — возможна блокировка запроса сетью или браузером. ${intact}`, tech, network: true, step };
  }

  const msg = e instanceof Error ? e.message : String(e);
  const name = e instanceof Error ? e.name : 'Error';
  return { message: `Сбой в программе ${at}: ${name}: ${msg}. Данные на устройстве целы.`, tech, network: false, step };
}

/** Совместимая однострочная форма (человеческий текст + техническая строка). */
export function describeSyncError(e: unknown, opts?: { online?: boolean; step?: SyncStep; provider?: Provider }): string {
  const x = explainSyncError(e, opts);
  return `${x.message} ${x.tech}`.trim();
}

/** Ошибка, после которой нужен новый вход (токен недействителен). */
export const needsRelogin = (e: unknown): boolean => {
  if (e instanceof SyncStepError) return needsRelogin(e.cause);
  if (!(e instanceof SyncHttpError) || ![400, 401, 403].includes(e.status)) return false;
  // 401 на push/pull означает только недействительный access-токен: его можно обновить по refresh-токену.
  if (e.step === 'push' || e.step === 'pull') return false;
  return /refresh_token|invalid refresh|session.*(expired|not found)/i.test(e.message) || e.code === 'refresh_token_not_found' || (e.status === 400 && /refresh/i.test(e.message));
};

export function normalizeUrl(u: string): string { return u.trim().replace(/\/+$/, ''); }
/** Только https; http допустим лишь для localhost (проверка на своём компьютере). */
export function validServerUrl(u: string): boolean { return /^(https:\/\/[^\s/]+|http:\/\/(localhost|127\.0\.0\.1)(:\d+)?)$/i.test(normalizeUrl(u)); }

export function ruRecords(n: number): string {
  const a = Math.abs(n) % 100, b = a % 10;
  const w = a > 10 && a < 20 ? 'записей' : b === 1 ? 'запись' : b >= 2 && b <= 4 ? 'записи' : 'записей';
  return `${n} ${w}`;
}
