// Наблюдение за активной наркозной картой из ОРИТ (строго только чтение).
// Забирает записи с /anesthesia/sync/pull тем же токеном клиники, держит инкрементальный кэш в памяти,
// ничего не пишет ни в IndexedDB, ни на сервер.
import { normalizeUrl } from '../sync/core';
import { syncAuthForPush } from '../sync/run';

export interface AnesthRemoteRow {
  tbl: string;
  id: string;
  case_id?: string | null;
  data: Record<string, unknown>;
  updated_at: string;
  version?: number;
  device_id?: string;
  deleted_at?: string | null;
  server_updated_at?: string;
}

export interface AnesthVitalRow {
  id: string;
  at: string;
  hr: number | null;
  spo2: number | null;
  etco2: number | null;
  sys: number | null;
  dia: number | null;
  map: number | null;
  rr: number | null;
  tempC: number | null;
  gasPct: number | null;
  ventMode: string | null;
}

export interface AnesthDrugRow {
  id: string;
  at: string;
  name: string;
  phase: string;
  dose: string;
  route: string;
  by: string;
  note: string;
  isBolus?: boolean;
}

export interface AnesthEventRow {
  id: string;
  at: string;
  text: string;
}

export interface AnesthLatestVitals {
  at: string | null;
  hr: number | null;
  spo2: number | null;
  etco2: number | null;
  sys: number | null;
  dia: number | null;
  map: number | null;
  rr: number | null;
  tempC: number | null;
}

export interface LiveAnesthesiaCase {
  id: string;
  number: string;
  date: string;
  patientName: string;
  species: string;
  breed: string;
  weightKg: string;
  ownerName: string;
  operation: string;
  diagnosis: string;
  anesthesiologist: string;
  surgeon: string;
  stage: string;
  startedAt: string | null;
  updatedAt: string;
  icuLink: { linkId?: string; patientId?: string; dayId?: string } | null;
  latest: AnesthLatestVitals;
  vitals: AnesthVitalRow[];
  drugs: AnesthDrugRow[];
  events: AnesthEventRow[];
}

const LIVE_TABLES = new Set(['cases', 'vitals', 'drugAdmins', 'infusions', 'events', 'regionalBlocks']);
const ACTIVE_MAX_AGE_MS = 24 * 3600_000;
const PULL_LIMIT = 500;
const MAX_PAGES = 40;

const PHASE_RU: Record<string, string> = {
  premed: 'Премедикация',
  induction: 'Индукция',
  maintenance: 'Поддержание',
  recovery: 'Пробуждение',
  cpr: 'СЛР',
};

const STAGE_RU: Record<string, string> = {
  header: 'Подготовка',
  premed: 'Премедикация',
  induction: 'Индукция',
  maintenance: 'Поддержание',
  recovery: 'Пробуждение',
  closed: 'Закрыта',
};

export function stageLabelRu(stage: string): string {
  return STAGE_RU[stage] || stage || 'Наркоз';
}

const str = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');
const num = (v: unknown): number | null => {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string' && v.trim()) {
    const n = Number(v.trim().replace(',', '.'));
    return Number.isFinite(n) ? n : null;
  }
  return null;
};
const tsMs = (s: unknown): number => {
  if (typeof s !== 'string' || !s) return NaN;
  const t = Date.parse(s);
  return Number.isFinite(t) ? t : NaN;
};
const isDeleted = (r: AnesthRemoteRow): boolean => r.deleted_at != null || (r.data && r.data.deletedAt != null);

export function normalizeName(s: string): string {
  return s.trim().toLowerCase().replace(/ё/g, 'е').replace(/\s+/g, ' ');
}

export function normalizeSpecies(s: string): 'dog' | 'cat' | '' {
  const t = normalizeName(s);
  if (!t) return '';
  if (t === 'dog' || t.startsWith('собак') || t === 'пес' || t.startsWith('щен')) return 'dog';
  if (t === 'cat' || t.startsWith('кош') || t === 'кот' || t.startsWith('котен')) return 'cat';
  return '';
}

function ownersCompatible(a: string, b: string): boolean {
  const na = normalizeName(a);
  const nb = normalizeName(b);
  if (!na || !nb) return true;
  if (na === nb) return true;
  const ta = new Set(na.split(/[^a-zа-я0-9]+/).filter(w => w.length >= 2));
  const tb = nb.split(/[^a-zа-я0-9]+/).filter(w => w.length >= 2);
  return tb.some(w => ta.has(w));
}

export function applyAnesthRows(store: Map<string, AnesthRemoteRow>, rows: readonly AnesthRemoteRow[]): number {
  let changed = 0;
  for (const r of rows) {
    if (!r || typeof r.tbl !== 'string' || !LIVE_TABLES.has(r.tbl) || typeof r.id !== 'string' || !r.id) continue;
    store.set(`${r.tbl}:${r.id}`, r);
    changed++;
  }
  return changed;
}

export function isActiveAnesthesiaCase(
  row: AnesthRemoteRow,
  latestActivityMs: number,
  nowMs: number,
  maxAgeMs = ACTIVE_MAX_AGE_MS,
): boolean {
  if (row.tbl !== 'cases' || isDeleted(row)) return false;
  const d = row.data || {};
  if (d.stage === 'closed' || d.isLocked === true) return false;
  if (str(d.anesthesiaEndAt)) return false;
  const rec = d.recovery && typeof d.recovery === 'object' ? (d.recovery as Record<string, unknown>) : null;
  if (rec && (str(rec.signedAt) || str(rec.transferAt))) return false;
  if (!Number.isFinite(latestActivityMs)) return false;
  return latestActivityMs >= nowMs - maxAgeMs;
}

export function formatBp(v: { sys: number | null; dia: number | null; map: number | null }): string {
  const sd = v.sys != null && v.dia != null ? `${v.sys}/${v.dia}` : v.sys != null ? `${v.sys}/—` : '';
  if (sd && v.map != null) return `${sd} (${v.map})`;
  if (sd) return sd;
  if (v.map != null) return `САД ${v.map}`;
  return '—';
}

export function formatLiveVitalsSummary(v: AnesthLatestVitals): string {
  const parts: string[] = [];
  if (v.hr != null) parts.push(`ЧСС ${v.hr}`);
  if (v.spo2 != null) parts.push(`SpO₂ ${v.spo2}%`);
  if (v.etco2 != null) parts.push(`EtCO₂ ${v.etco2}`);
  const bp = formatBp(v);
  if (bp !== '—') parts.push(`АД ${bp}`);
  return parts.length ? parts.join(' · ') : 'Ожидание замеров';
}

function buildLatestVitals(vitals: readonly AnesthVitalRow[], baseline?: Record<string, unknown> | null): AnesthLatestVitals {
  const out: AnesthLatestVitals = { at: null, hr: null, spo2: null, etco2: null, sys: null, dia: null, map: null, rr: null, tempC: null };
  let hasBp = false;
  for (let i = vitals.length - 1; i >= 0; i--) {
    const v = vitals[i];
    if (!out.at && v.at) out.at = v.at;
    if (out.hr == null && v.hr != null) out.hr = v.hr;
    if (out.spo2 == null && v.spo2 != null) out.spo2 = v.spo2;
    if (out.etco2 == null && v.etco2 != null) out.etco2 = v.etco2;
    if (!hasBp && (v.sys != null || v.dia != null || v.map != null)) {
      out.sys = v.sys; out.dia = v.dia; out.map = v.map; hasBp = true;
    }
    if (out.rr == null && v.rr != null) out.rr = v.rr;
    if (out.tempC == null && v.tempC != null) out.tempC = v.tempC;
  }
  if (!vitals.length && baseline) {
    out.at = str(baseline.at) || null;
    out.hr = num(baseline.hr);
    out.spo2 = num(baseline.spo2);
    out.sys = num(baseline.sys);
    out.dia = num(baseline.dia);
    out.map = num(baseline.map);
    out.rr = num(baseline.rr);
    out.tempC = num(baseline.tempC);
  }
  return out;
}

function formatDrugDose(d: Record<string, unknown>): string {
  const parts: string[] = [];
  const dv = str(d.doseValue);
  const du = str(d.doseUnit);
  if (dv) parts.push(du ? `${dv} ${du}` : dv);
  const vol = num(d.volumeMl);
  if (vol != null) parts.push(`${vol} мл`);
  else {
    const mg = num(d.totalMg);
    if (mg != null) parts.push(`${mg} мг`);
  }
  return parts.join(' · ');
}

export function extractLiveAnesthesiaCases(rows: Iterable<AnesthRemoteRow>, now = new Date()): LiveAnesthesiaCase[] {
  const caseRows: AnesthRemoteRow[] = [];
  const vitalsByCase = new Map<string, AnesthVitalRow[]>();
  const drugsByCase = new Map<string, AnesthDrugRow[]>();
  const eventsByCase = new Map<string, AnesthEventRow[]>();
  const activityByCase = new Map<string, number>();

  const bump = (cid: string, ...isoList: unknown[]) => {
    let best = activityByCase.get(cid) ?? NaN;
    for (const s of isoList) {
      const m = tsMs(s);
      if (Number.isFinite(m) && (!Number.isFinite(best) || m > best)) best = m;
    }
    if (Number.isFinite(best)) activityByCase.set(cid, best);
  };

  for (const r of rows) {
    if (!r || isDeleted(r)) continue;
    const d = r.data || {};
    if (r.tbl === 'cases') {
      caseRows.push(r);
      bump(r.id, r.updated_at, d.updatedAt, d.anesthesiaStartAt, d.createdAt);
      continue;
    }
    const cid = str(r.case_id) || str(d.caseId);
    if (!cid) continue;
    if (r.tbl === 'vitals') {
      const at = str(d.at) || r.updated_at;
      const list = vitalsByCase.get(cid) ?? [];
      list.push({
        id: r.id,
        at,
        hr: num(d.hr) ?? num(d.pr),
        spo2: num(d.spo2),
        etco2: num(d.etco2),
        sys: num(d.sys),
        dia: num(d.dia),
        map: num(d.map),
        rr: num(d.rr),
        tempC: num(d.tempC) ?? num(d.t1) ?? num(d.t2),
        gasPct: num(d.gasPct),
        ventMode: str(d.ventMode) || null,
      });
      vitalsByCase.set(cid, list);
      bump(cid, at, r.updated_at);
    } else if (r.tbl === 'drugAdmins') {
      const at = str(d.givenAt) || r.updated_at;
      const list = drugsByCase.get(cid) ?? [];
      list.push({
        id: r.id,
        at,
        name: str(d.drugNameSnapshot) || str(d.genericNameSnapshot) || 'Препарат',
        phase: PHASE_RU[str(d.phase)] || str(d.phase),
        dose: formatDrugDose(d),
        route: str(d.route),
        by: str(d.givenBy),
        note: str(d.note),
      });
      drugsByCase.set(cid, list);
      bump(cid, at, r.updated_at);
    } else if (r.tbl === 'infusions') {
      const segs = Array.isArray(d.segments) ? (d.segments as Record<string, unknown>[]) : [];
      const first = segs[0];
      const at = str(first?.startAt) || str(d.createdAt) || r.updated_at;
      const isBolus = !!(d.bolus || first?.isBolus);
      const rate = first ? [str(first.rate) || (num(first.rate) ?? ''), str(first.rateUnit)].filter(Boolean).join(' ') : '';
      const bVol = first?.bolusVolumeMl != null ? `${first.bolusVolumeMl} мл` : '';
      const list = drugsByCase.get(cid) ?? [];
      list.push({
        id: r.id,
        at,
        name: str(d.solutionName) || (isBolus ? 'Болюс' : 'Инфузия'),
        phase: isBolus ? 'Болюс' : 'Инфузия',
        dose: isBolus ? (bVol || rate) : rate,
        route: 'в/в',
        by: '',
        note: str(d.note),
        isBolus,
      });
      drugsByCase.set(cid, list);
      bump(cid, at, r.updated_at);
    } else if (r.tbl === 'regionalBlocks') {
      const at = str(d.at) || r.updated_at;
      const anesth = Array.isArray(d.anesthetics)
        ? (d.anesthetics as Record<string, unknown>[]).map(a => [str(a.name), str(a.volumeMl) ? `${str(a.volumeMl)} мл` : ''].filter(Boolean).join(' ')).filter(Boolean).join(', ')
        : '';
      const list = drugsByCase.get(cid) ?? [];
      list.push({
        id: r.id,
        at,
        name: str(d.blockName) || 'Регионарная блокада',
        phase: 'Блокада',
        dose: anesth,
        route: str(d.side),
        by: '',
        note: str(d.note),
      });
      drugsByCase.set(cid, list);
      bump(cid, at, r.updated_at);
    } else if (r.tbl === 'events') {
      const at = str(d.at) || r.updated_at;
      const text = str(d.text);
      if (text) {
        const list = eventsByCase.get(cid) ?? [];
        list.push({ id: r.id, at, text });
        eventsByCase.set(cid, list);
      }
      bump(cid, at, r.updated_at);
    }
  }

  const nowMs = now.getTime();
  const out: LiveAnesthesiaCase[] = [];
  for (const r of caseRows) {
    const act = activityByCase.get(r.id) ?? tsMs(r.updated_at);
    if (!isActiveAnesthesiaCase(r, act, nowMs)) continue;
    const d = r.data || {};
    const vitals = (vitalsByCase.get(r.id) ?? []).slice().sort((a, b) => a.at.localeCompare(b.at));
    const drugs = (drugsByCase.get(r.id) ?? []).slice().sort((a, b) => a.at.localeCompare(b.at));
    const events = (eventsByCase.get(r.id) ?? []).slice().sort((a, b) => a.at.localeCompare(b.at));
    const icuRaw = d.icuLink && typeof d.icuLink === 'object' ? (d.icuLink as Record<string, unknown>) : null;
    const icuLink = icuRaw
      ? { linkId: str(icuRaw.linkId) || undefined, patientId: str(icuRaw.patientId) || undefined, dayId: str(icuRaw.dayId) || undefined }
      : null;
    const baseline = d.baselineVitals && typeof d.baselineVitals === 'object' ? (d.baselineVitals as Record<string, unknown>) : null;
    out.push({
      id: r.id,
      number: str(d.number),
      date: str(d.date),
      patientName: str(d.patientName),
      species: str(d.species),
      breed: str(d.breed),
      weightKg: str(d.weightKg),
      ownerName: str(d.ownerName),
      operation: str(d.operation),
      diagnosis: str(d.diagnosis),
      anesthesiologist: str(d.anesthesiologist),
      surgeon: str(d.surgeon),
      stage: str(d.stage),
      startedAt: str(d.anesthesiaStartAt) || null,
      updatedAt: Number.isFinite(act) ? new Date(act).toISOString() : r.updated_at,
      icuLink,
      latest: buildLatestVitals(vitals, baseline),
      vitals,
      drugs,
      events,
    });
  }
  out.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  return out;
}

export function matchAnesthesiaForPatient(
  cases: readonly LiveAnesthesiaCase[],
  patient: { id: string; name: string; species?: string; ownerName?: string },
  linked?: { caseIds?: readonly string[]; linkIds?: readonly string[] },
): LiveAnesthesiaCase | null {
  if (!cases.length) return null;
  const caseIds = new Set((linked?.caseIds ?? []).filter(Boolean));
  const linkIds = new Set((linked?.linkIds ?? []).filter(Boolean));
  for (const c of cases) {
    if (c.icuLink?.patientId && c.icuLink.patientId === patient.id) return c;
    if (caseIds.has(c.id)) return c;
    if (c.icuLink?.linkId && linkIds.has(c.icuLink.linkId)) return c;
  }
  const pName = normalizeName(patient.name || '');
  if (!pName) return null;
  const pSp = normalizeSpecies(patient.species || '');
  const pOwn = patient.ownerName || '';
  const candidates = cases.filter(c => {
    if (normalizeName(c.patientName) !== pName) return false;
    const cSp = normalizeSpecies(c.species);
    if (pSp && cSp && pSp !== cSp) return false;
    if (!ownersCompatible(pOwn, c.ownerName)) return false;
    return true;
  });
  if (!candidates.length) return null;
  if (candidates.length === 1 || !normalizeName(pOwn)) return candidates[0];
  const withOwn = candidates.find(c => normalizeName(c.ownerName) && ownersCompatible(pOwn, c.ownerName));
  return withOwn ?? candidates[0];
}

// --- Инкрементальный кэш в памяти (zero writes) ---

export interface AnesthesiaLiveSnapshot {
  cases: LiveAnesthesiaCase[];
  lastFetchedAt: string | null;
  loading: boolean;
}

const rowStore = new Map<string, AnesthRemoteRow>();
let cursorSince: string | null = null;
let cursorAfterId: string | null = null;
let lastServerUrl: string | null = null;
let lastFetchedAt: string | null = null;
let inflight: Promise<void> | null = null;
let cachedCases: LiveAnesthesiaCase[] = [];
const listeners = new Set<() => void>();

function emit() {
  cachedCases = extractLiveAnesthesiaCases(rowStore.values());
  listeners.forEach(fn => fn());
}

export function getAnesthesiaLiveSnapshot(): AnesthesiaLiveSnapshot {
  return { cases: cachedCases, lastFetchedAt, loading: inflight !== null };
}

export function subscribeAnesthesiaLive(fn: () => void): () => void {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}

export function resetAnesthesiaLiveForTests(): void {
  rowStore.clear();
  cursorSince = null;
  cursorAfterId = null;
  lastServerUrl = null;
  lastFetchedAt = null;
  inflight = null;
  cachedCases = [];
}

export async function pullAnesthesiaFeed(opts?: {
  fetchImpl?: typeof fetch;
  auth?: () => Promise<{ url: string; token: string | null }>;
}): Promise<boolean> {
  if (inflight) { await inflight; return true; }
  const run = (async () => {
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return false;
    const auth = await (opts?.auth ? opts.auth() : syncAuthForPush());
    if (!auth.token || !auth.url) return false;
    const base = normalizeUrl(auth.url);
    if (lastServerUrl && lastServerUrl !== base) {
      rowStore.clear();
      cursorSince = null;
      cursorAfterId = null;
    }
    lastServerUrl = base;
    const doFetch = opts?.fetchImpl ?? fetch;
    for (let page = 0; page < MAX_PAGES; page++) {
      const q = new URLSearchParams({ kind: 'all', limit: String(PULL_LIMIT) });
      if (cursorSince) q.set('since', cursorSince);
      if (cursorSince && cursorAfterId) q.set('after_id', cursorAfterId);
      const res = await doFetch(`${base}/anesthesia/sync/pull?${q}`, {
        method: 'GET',
        headers: { Authorization: `Bearer ${auth.token}`, Accept: 'application/json' },
      });
      if (!res.ok) return false;
      const body = await res.json().catch(() => null) as { rows?: unknown } | null;
      if (!body || !Array.isArray(body.rows)) return false;
      const rows = body.rows as AnesthRemoteRow[];
      if (rows.length > 0) {
        applyAnesthRows(rowStore, rows);
        const last = rows[rows.length - 1];
        if (last.server_updated_at) {
          cursorSince = last.server_updated_at;
          cursorAfterId = last.id;
        }
      }
      if (rows.length < PULL_LIMIT) break;
    }
    lastFetchedAt = new Date().toISOString();
    return true;
  })().catch(() => false);

  inflight = run.then(() => undefined);
  emit();
  const ok = await run;
  inflight = null;
  emit();
  return ok;
}
