/** Несохранённые записи: память и черновик браузера. Черновик удаляется только после записи в IndexedDB. */
export const FAILED_PREFIX = 'icu.unsaved.';

type Row = Record<string, any>;
export type FailedOp =
  | { table: string; type: 'add' | 'put'; values: Row[] }
  | { table: string; type: 'delete'; keys: any[] }
  | { table: string; type: 'deleteRange'; range: any };

export interface FailedWrite {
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
  return [['session', () => sessionStorage], ['local', () => localStorage]];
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
      for (const [other, getOther] of stores()) {
        if (other !== kind) { try { getOther().removeItem(FAILED_PREFIX + d.id); } catch { /* ignore */ } }
      }
      break;
    } catch { /* следующее хранилище */ }
  }
}

function clear(id: string) {
  drafts.delete(id); roots.delete(id); buttons.delete(id);
  for (const [, get] of stores()) { try { get().removeItem(FAILED_PREFIX + id); } catch { /* ignore */ } }
  emit();
}

export function refreshFailedWrites() { if (drafts.size) emit(); }
export function discardFailedWrite(id: string) { load(); clear(id); }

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

let serial = 0;
const newId = () => Date.now().toString(36) + '-' + (++serial).toString(36) + '-' + Math.random().toString(36).slice(2, 8);

function fallbackTitle(ops: FailedOp[]): string {
  const main = values(ops).find(x => x.table !== 'edits') ?? values(ops)[0];
  if (!main) return 'Изменение карты';
  const v = main.v;
  return String(v.drug || v.name || v.solution || v.note || 'Изменение карты');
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
  const previous = [...drafts.values()].filter(d => sameEntry(d, c, copy));
  const id = previous[0]?.id ?? newId();
  const d: FailedWrite = {
    id, t: Date.now(), title: c?.title || fallbackTitle(copy), scope: c?.scope || 'app',
    action: c?.action || '', ops: copy, persisted: 'memory',
  };
  for (const p of previous.slice(1)) clear(p.id);
  drafts.set(id, d);
  roots.set(id, c?.root ?? null);
  buttons.set(id, c?.button ?? null);
  persist(d);
  emit();
  return id;
}

export function recordSuccessfulWrite(ops: FailedOp[], c: WriteContext | null, replayId: string | null) {
  if (replayId || !ops.length || drafts.size === 0) return;
  for (const d of [...drafts.values()]) if (sameEntry(d, c, ops)) clear(d.id);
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
