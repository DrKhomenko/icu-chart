import { setStorageDetail } from '../sync/bus';
/** Несохранённые записи: память и черновик браузера. Черновик удаляется только после записи в IndexedDB. */
export const FAILED_PREFIX = 'icu.unsaved.';

type Row = Record<string, any>;
export type FailedOp =
  | { table: string; type: 'add' | 'put'; values: Row[] }
  | { table: string; type: 'delete'; keys: any[] }
  | { table: string; type: 'deleteRange'; range: any };

export interface FailedTarget { patientId: string; patient: string; dayId: string; date: string }

export interface FailedWrite {
  targets?: FailedTarget[];
  baseline?: Record<string, Row | null>;
  id: string;
  t: number;
  title: string;
  scope: string;
  action: string;
  ops: FailedOp[];
  persisted: 'session' | 'local' | 'memory';
  incomplete?: boolean;
}

export interface WriteContext {
  seq: number;
  root: HTMLElement | null;
  button: HTMLButtonElement | null;
  title: string;
  scope: string;
  action: string;
}

const drafts = new Map<string, FailedWrite>();
const roots = new Map<string, HTMLElement | null>();
const buttons = new Map<string, HTMLButtonElement | null>();
const listeners = new Set<() => void>();
let snapshot: FailedWrite[] = [];
let loaded = false;
let context: WriteContext | null = null;
let seq = 0;
let replaying: string | null = null;

export const subscribeFailedWrites = (f: () => void) => { listeners.add(f); return () => { listeners.delete(f); }; };
function emit() { snapshot = [...drafts.values()].sort((a, b) => a.t - b.t); listeners.forEach(f => f()); }

function stores(): ['session' | 'local', () => Storage][] {
  return [['local', () => localStorage], ['session', () => sessionStorage]];
}

function load() {
  if (loaded) return;
  loaded = true;
  for (const [kind, get] of stores()) {
    try {
      const s = get();
      for (let i = 0; i < s.length; i++) {
        const k = s.key(i);
        if (!k?.startsWith(FAILED_PREFIX)) continue;
        try {
          const d = JSON.parse(s.getItem(k) || '') as FailedWrite;
          if (d && typeof d.id === 'string' && Array.isArray(d.ops)) {
            const prev = drafts.get(d.id);
            if (!prev || prev.t < d.t) drafts.set(d.id, { ...d, persisted: kind });
          }
        } catch { /* оставляем нечитаемую запись в хранилище */ }
      }
    } catch { /* хранилище недоступно */ }
  }
  // Черновики, временно попавшие в sessionStorage, переносим в долговременное хранилище.
  for (const d of drafts.values()) if (d.persisted === 'session') {
    try {
      localStorage.setItem(FAILED_PREFIX + d.id, JSON.stringify({ ...d, persisted: 'local' }));
      d.persisted = 'local';
      try { sessionStorage.removeItem(FAILED_PREFIX + d.id); } catch { /* ignore */ }
    } catch { /* остаётся в sessionStorage */ }
  }
  snapshot = [...drafts.values()].sort((a, b) => a.t - b.t);
}

export function getFailedWrites(): FailedWrite[] { load(); return snapshot; }

export function reloadFailedWritesForTest() {
  drafts.clear(); roots.clear(); buttons.clear(); loaded = false; context = null; replaying = null;
  load(); emit();
}

function persist(d: FailedWrite) {
  d.persisted = 'memory';
  for (const [kind, get] of stores()) {
    try {
      get().setItem(FAILED_PREFIX + d.id, JSON.stringify({ ...d, persisted: kind }));
      d.persisted = kind;
      // Копию в localStorage удаляем только после записи в базу или явного удаления врачом.
      if (kind === 'local') { try { sessionStorage.removeItem(FAILED_PREFIX + d.id); } catch { /* ignore */ } }
      break;
    } catch { /* следующее хранилище */ }
  }
  markMemoryDrafts();
}

const MEMORY_KEY = 'icu.memoryDraftLost';
const NAME_MARK = '#icu-memory-draft-lost';
let memoryMarked = false;
function setMemoryMark(on: boolean) {
  for (const [, get] of stores()) {
    try { if (on) get().setItem(MEMORY_KEY, '1'); else get().removeItem(MEMORY_KEY); } catch { /* ignore */ }
  }
  if (typeof window === 'undefined') return;
  try {
    const state = window.history?.state;
    if (on || (state && state[MEMORY_KEY])) {
      const next = { ...(state && typeof state === 'object' ? state : {}) };
      if (on) next[MEMORY_KEY] = true; else delete next[MEMORY_KEY];
      window.history.replaceState(next, '');
    }
  } catch { /* ignore */ }
  try {
    if (on && !window.name.includes(NAME_MARK)) window.name += NAME_MARK;
    if (!on && window.name.includes(NAME_MARK)) window.name = window.name.replace(NAME_MARK, '');
  } catch { /* ignore */ }
}
function markMemoryDrafts() {
  const on = [...drafts.values()].some(d => d.persisted === 'memory');
  if (on || memoryMarked) { setMemoryMark(on); memoryMarked = on; }
}

let lostMemoryNotice: boolean | null = null;
export function takeLostMemoryNotice(): boolean {
  if (lostMemoryNotice === null) {
    let found = false;
    for (const [, get] of stores()) { try { if (get().getItem(MEMORY_KEY)) found = true; } catch { /* ignore */ } }
    if (typeof window !== 'undefined') {
      try { if (window.history?.state?.[MEMORY_KEY]) found = true; } catch { /* ignore */ }
      try { if (window.name.includes(NAME_MARK)) found = true; } catch { /* ignore */ }
    }
    lostMemoryNotice = found;
    if (found) setMemoryMark(false);
    return found;
  }
  return lostMemoryNotice;
}

export function dismissLostNotice() { lostMemoryNotice = false; }

function clear(id: string) {
  drafts.delete(id); roots.delete(id); buttons.delete(id);
  for (const [, get] of stores()) { try { get().removeItem(FAILED_PREFIX + id); } catch { /* ignore */ } }
  markMemoryDrafts();
  emit();
}

export function refreshFailedWrites() { if (drafts.size) emit(); }
export function discardFailedWrite(id: string) {
  load(); clear(id);
  if (drafts.size === 0) setStorageDetail(null);
}

export function setWriteContext(c: Omit<WriteContext, 'seq'> | null) {
  context = c ? { ...c, seq: ++seq } : null;
  return context;
}

export function noteInteraction(target: EventTarget | null) {
  if (typeof Element === 'undefined' || !(target instanceof Element)) return;
  if (target.closest('[data-failed-writes]')) return;
  const root = target.closest<HTMLElement>('.sheet[role="dialog"]');
  const button = target.closest<HTMLButtonElement>('button');
  let scope = 'app';
  try { scope = sessionStorage.getItem('icu.open') || 'app'; } catch { /* ignore */ }
  setWriteContext({
    root, button, scope, title: root?.getAttribute('aria-label') || '',
    action: (button?.textContent || '').replace(/\s+/g, ' ').trim(),
  });
}

if (typeof document !== 'undefined') {
  document.addEventListener('click', e => noteInteraction(e.target), true);
  document.addEventListener('keydown', e => { if (e.key === 'Enter') noteInteraction(e.target); }, true);
  document.addEventListener('change', e => {
    if (e.target instanceof HTMLSelectElement || (e.target instanceof HTMLInputElement && ['checkbox', 'radio', 'file'].includes(e.target.type))) noteInteraction(e.target);
  }, true);
}

if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
  window.addEventListener('storage', e => {
    if (!e.key?.startsWith(FAILED_PREFIX)) return;
    load();
    const id = e.key.slice(FAILED_PREFIX.length);
    const mine = drafts.get(id);
    try {
      if (e.newValue == null) {
        if (mine && (mine.persisted === 'local')) { drafts.delete(id); roots.delete(id); buttons.delete(id); emit(); }
      } else {
        const d = JSON.parse(e.newValue) as FailedWrite;
        if (d && d.id === id && Array.isArray(d.ops) && (!mine || mine.t <= d.t)) {
          drafts.set(id, { ...d, persisted: 'local' }); emit();
        }
      }
    } catch { /* ignore */ }
  });
  window.addEventListener('beforeunload', e => {
    if ([...drafts.values()].some(d => d.persisted === 'memory')) { e.preventDefault(); e.returnValue = ''; }
  });
}

export const currentWriteContext = () => context;
export const currentReplay = () => replaying;
export const failedWriteRoot = (id: string) => roots.get(id) ?? null;
export const failedWriteButton = (id: string) => buttons.get(id) ?? null;

function values(ops: FailedOp[]): { table: string; v: Row }[] {
  return ops.flatMap(o => o.type === 'add' || o.type === 'put' ? o.values.map(v => ({ table: o.table, v })) : []);
}

function logicalKeys(ops: FailedOp[]): string[] {
  const out: string[] = [];
  for (const o of ops) {
    if (o.table === 'edits') continue;
    if (o.type === 'add' || o.type === 'put') {
      for (const v of o.values) {
        if (o.table === 'events' && (v.kind === 'mon' || v.kind === 'weight')) out.push('events:' + v.patientDayId + ':' + v.kind + ':' + v.rowId + ':' + v.slot);
        else if (v.id != null) out.push(o.table + ':' + v.id);
      }
    } else if (o.type === 'delete') {
      for (const k of o.keys) out.push(o.table + ':' + k);
    }
  }
  return out;
}

function sameEntry(d: FailedWrite, c: WriteContext | null, ops: FailedOp[]): boolean {
  if (!c) return false;
  const r = roots.get(d.id);
  const sameDialog = c.root || c.title ? ((!!c.root && r === c.root) || (d.scope === c.scope && d.title === c.title)) : (!d.title && !r);
  if (!sameDialog) return false;
  const a = logicalKeys(d.ops), b = new Set(logicalKeys(ops));
  if (a.length > 0 && a.some(k => b.has(k))) return true;
  // Новая запись при повторном сохранении в том же окне получает новый id.
  const oldTables = d.ops.map(o => o.table).join(',');
  const newTables = ops.map(o => o.table).join(',');
  return !!c.root && !!c.action && d.action === c.action && oldTables === newTables
    && !a.some(k => /^events:.*:(mon|weight):/.test(k));
}

const knownPatients = new Map<string, string>();
const knownDays = new Map<string, { patientId: string; date: string }>();

export function patientLabel(p: { name?: string; code?: string }): string {
  return [p.name, p.code].filter(Boolean).join(' · ') || 'Без клички';
}

export function rememberChartRow(table: string, row: unknown) {
  if (!row || typeof row !== 'object') return;
  const r = row as Row;
  if (r.id == null) return;
  if (table === 'patients') knownPatients.set(r.id, patientLabel(r));
  else if (table === 'days') knownDays.set(r.id, { patientId: r.patientId, date: r.date });
}

export function draftDate(date: string): string {
  const [y, m, d] = date.split('-');
  return y && m && d ? d + '.' + m + '.' + y.slice(2) : date;
}

export function failedTargetLabel(d: FailedWrite): string {
  if (!d.targets?.length) return 'Пациент не указан';
  return d.targets.map(t => [t.patient || 'Пациент не указан', t.date ? draftDate(t.date) : 'без привязки к суткам'].join(' · ')).join('; ');
}

function cachedTargets(ops: FailedOp[]): FailedTarget[] {
  const days = new Map(knownDays), patients = new Map(knownPatients);
  for (const { table, v } of values(ops)) {
    if (table === 'patients') patients.set(v.id, patientLabel(v));
    if (table === 'days') days.set(v.id, { patientId: v.patientId, date: v.date });
  }
  const out: FailedTarget[] = [];
  const add = (t: FailedTarget) => { if (!out.some(x => x.dayId === t.dayId && x.patientId === t.patientId)) out.push(t); };
  for (const { table, v } of values(ops)) {
    const dayId = table === 'days' ? v.id : v.patientDayId;
    if (dayId) {
      const day = knownDays.get(dayId) ?? days.get(dayId);
      add({ patientId: day?.patientId || v.patientId || '', patient: patients.get(day?.patientId || v.patientId || '') || '', dayId, date: day?.date || '' });
    } else if (table === 'patients' || v.patientId) {
      const patientId = table === 'patients' ? v.id : v.patientId;
      if (!out.some(x => x.patientId === patientId)) add({ patientId, patient: patients.get(patientId) || '', dayId: '', date: '' });
    }
  }
  return out.filter(t => t.dayId || !out.some(x => x.dayId && x.patientId === t.patientId));
}

export function setFailedTargets(id: string, targets: FailedTarget[], baseline?: Record<string, Row | null>) {
  const old = drafts.get(id);
  if (!old) return;
  if ((!targets.length || JSON.stringify(old.targets) === JSON.stringify(targets)) && baseline === undefined) return;
  const d = { ...old, targets: targets.length ? targets : old.targets, ...(baseline !== undefined ? { baseline } : {}) };
  drafts.set(id, d);
  // Обновление подписи не должно вытеснять уже сохранённый черновик.
  persist(d);
  emit();
}

let serial = 0;
const newId = () => Date.now().toString(36) + '-' + (++serial).toString(36) + '-' + Math.random().toString(36).slice(2, 8);

function fallbackTitle(ops: FailedOp[]): string {
  const main = values(ops).find(x => x.table !== 'edits') ?? values(ops)[0];
  if (!main) return 'Изменение карты';
  const v = main.v;
  return String(v.drug || v.name || v.solution || v.note || 'Изменение карты');
}

const ignored = new Set(['id', 'createdAt', 'updatedAt', 'at', 'lateEntry', 'deviceId']);
function contentOf(ops: FailedOp[]): string[] {
  return ops.filter(o => o.table !== 'edits').flatMap(o => {
    if (o.type === 'add' || o.type === 'put') return o.values.map(v => JSON.stringify([o.table, Object.keys(v).sort().filter(k => !ignored.has(k)).map(k => [k, v[k]])]));
    return [JSON.stringify(o)];
  });
}
function identicalContent(a: FailedOp[], b: FailedOp[]): boolean {
  return JSON.stringify(contentOf(a)) === JSON.stringify(contentOf(b));
}

function overlaps(d: FailedWrite, c: WriteContext | null, ops: FailedOp[]): boolean {
  const a = logicalKeys(d.ops), b = new Set(logicalKeys(ops));
  if (a.some(k => b.has(k))) return true;
  return sameEntry(d, c, ops);
}

export class DraftCancelledError extends Error {
  constructor() {
    super('Ввод отменён: новый вариант не записан, прежний черновик сохранён.');
    this.name = 'DraftCancelledError';
  }
}

export type ManualDecision = { approved: Set<string>; retained: Set<string> };
export const newManualDecision = (): ManualDecision => ({ approved: new Set(), retained: new Set() });

/** Спросить до ручной записи, можно ли после её сохранения удалить несохранённый черновик. */
export function decideManualWrite(op: FailedOp, c: WriteContext | null, decision: ManualDecision) {
  load();
  if (!c || !drafts.size) return;
  for (const d of drafts.values()) {
    if (decision.approved.has(d.id) || decision.retained.has(d.id) || !overlaps(d, c, [op])) continue;
    // Повторное сохранение точно того же значения ничего не теряет.
    if (identicalContent(d.ops, [op])) { decision.approved.add(d.id); continue; }
    if (typeof window === 'undefined' || typeof window.confirm !== 'function') {
      decision.retained.add(d.id);
      continue;
    }
    const text = (d.targets?.length ? failedTargetLabel(d) + '. ' : '') + d.title;
    const ok = window.confirm('Для этой записи уже есть несохранённый черновик.\n' + text +
      (failedWriteSummary(d) ? ' — ' + failedWriteSummary(d) : '') +
      '\n\nУдалить этот черновик после сохранения нового значения?\nОК — удалить черновик после сохранения. Отмена — отменить ввод и оставить черновик.');
    if (!ok) throw new DraftCancelledError();
    decision.approved.add(d.id);
  }
}

export function recordFailedWrite(ops: FailedOp[], c: WriteContext | null, replayId: string | null): string | null {
  if (!ops.length) return null;
  load();
  if (replayId) return replayId;
  // Служебные и фоновые записи не считаются вводом врача.
  if (!c && typeof document !== 'undefined') return null;
  let copy: FailedOp[];
  try { copy = JSON.parse(JSON.stringify(ops)) as FailedOp[]; }
  catch { copy = ops; }
  // Повторная ошибка заменяет только тот же несохранённый ввод; другой черновик остаётся в списке.
  const incoming = contentOf(copy);
  const previous = [...drafts.values()].filter(d => {
    if (!sameEntry(d, c, copy) && !(c && logicalKeys(d.ops).some(k => logicalKeys(copy).includes(k)))) return false;
    const old = contentOf(d.ops);
    return incoming.length > 0 && incoming.every((x, i) => x === old[i]);
  });
  // Для новой записи в этом же окне исходный интерфейс может дать новый id, но те же данные.
  const id = newId();
  const prev = previous[0];
  const targets = cachedTargets(copy);
  const d: FailedWrite = {
    id: prev?.id ?? id, t: Date.now(), title: c?.title || fallbackTitle(copy), scope: c?.scope || 'app',
    action: c?.action || '', ops: copy, persisted: 'memory',
    targets: targets.length ? targets : prev?.targets,
    ...(prev?.baseline ? { baseline: prev.baseline } : {}),
  };
  // Если предыдущий черновик содержит остальные действия транзакции, не теряем их до повторного сбора.
  if (prev && contentOf(prev.ops).length > incoming.length) d.ops = prev.ops;
  drafts.set(d.id, d);
  roots.set(d.id, c?.root ?? null);
  buttons.set(d.id, c?.button ?? null);
  persist(d);
  emit();
  return d.id;
}

export function recordSuccessfulWrite(ops: FailedOp[], c: WriteContext | null, replayId: string | null, decision?: ManualDecision) {
  if (replayId || !ops.length || drafts.size === 0) return;
  for (const d of [...drafts.values()]) {
    if (decision) {
      if (decision.approved.has(d.id)) { clear(d.id); continue; }
      if (decision.retained.has(d.id) && overlaps(d, c, ops) && (sameEntry(d, c, ops)) && identicalContent(d.ops, ops)) {
        clear(d.id); continue;
      }
      continue;
    }
    if (sameEntry(d, c, ops)) clear(d.id);
  }
}

export function failedWriteSummary(d: FailedWrite): string {
  const out: string[] = [];
  for (const { table, v } of values(d.ops)) {
    if (table === 'edits') continue;
    let text = '';
    if (table === 'events') {
      const val = v.value;
      text = val == null ? String(v.note || (v.status === 'void' ? 'удаление записи' : '')) :
        typeof val === 'object' ? Object.values(val).filter(x => typeof x === 'string' || typeof x === 'number').join(' / ') : String(val);
      if (val != null && v.note) text += ' · ' + v.note;
    } else {
      text = String(v.drug || v.name || v.solution || v.caption || '');
    }
    if (text && !out.includes(text)) out.push(text);
  }
  return out.slice(0, 3).join('; ') + (out.length > 3 ? ' и ещё ' + (out.length - 3) : '');
}

export async function replayFailedWrite(id: string, write: (d: FailedWrite) => Promise<void>): Promise<void> {
  load();
  const d = drafts.get(id);
  if (!d) return;
  if (replaying) throw new Error('Дождитесь завершения предыдущего сохранения');
  replaying = id;
  try {
    await write(d);
    clear(id);
  } catch (e) {
    persist(d);
    emit();
    throw e;
  } finally {
    replaying = null;
  }
}

export function replaceFailedOps(id: string, ops: FailedOp[], complete: boolean) {
  const old = drafts.get(id);
  if (!old) return;
  const d: FailedWrite = { ...old, t: Date.now(), ops: JSON.parse(JSON.stringify(ops)) as FailedOp[], incomplete: !complete };
  drafts.set(id, d);
  persist(d);
  emit();
}
