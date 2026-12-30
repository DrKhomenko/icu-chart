// Экспорт панелей анализов (LabPanel) в мост E-note (ENOTE_LABS) с текстовым фолбэком в буфер.
import { hourLabel } from './day';
import { analyzerLabel, type LabAnalyzer, type LabPanel } from './lab';
import { labKindLabel, labKindShort } from './labCatalog';
import type { MarkEvent } from '../db/db';

const SHORT: Record<LabAnalyzer, string> = { easyra: 'easy RA', hema: 'Гематолог', drichem: 'Dri-Chem', other: 'Анализы' };
const OAK_CODES = new Set(['WBC', 'RBC', 'HGB', 'HCT', 'PLT', 'MCV', 'MCH', 'MCHC', 'RDW', 'RDW-CV', 'LYM#', 'LYM%', 'NEU#', 'NEU%', 'GRA#']);
const IONCA_CODES = new Set(['ICA', 'CA++', 'CA2+']);

export interface DayLabEntry {
  id: string;
  slot: number;
  panel: LabPanel;
  label: string;
  timeText: string;
}

export interface EnoteLabItem {
  code: string;
  value: string;
  unit: string;
  ref: string;
  flag: string;
  error: boolean;
}

export type EnoteLabKindHint = 'oak' | 'biochem' | 'ionca' | 'urine' | 'pcr' | 'fluoro' | 'external' | 'other';

export interface EnoteLabsPayload {
  attemptId?: string;
  attemptIds?: string[];
  name: string;
  code: string;
  owner: string;
  dateRu: string;
  analyzer: LabAnalyzer;
  analyzerLabel: string;
  kindHint: EnoteLabKindHint;
  title?: string;
  note?: string;
  takenAt: string;
  items: EnoteLabItem[];
  text: string;
}

export interface EnoteLabMeta {
  name: string;
  code?: string;
  owner?: string;
  date: string;
}

const panelTime = (p: LabPanel, slot: number): string =>
  p.takenAt && p.takenAt.length >= 16 ? p.takenAt.slice(11, 16) : `${hourLabel(slot)}:00`;

const ruDate = (iso: string) => (iso.includes('-') ? iso.split('-').reverse().join('.') : iso);

/** Актуальные панели анализов за сутки: берётся последняя неотменённая запись каждого часового слота. */
export function collectDayLabs(events: readonly MarkEvent[]): DayLabEntry[] {
  const latest = new Map<number, MarkEvent>();
  for (const e of events) {
    if (e.kind !== 'lab') continue;
    const prev = latest.get(e.slot);
    if (!prev || e.createdAt.localeCompare(prev.createdAt) >= 0) latest.set(e.slot, e);
  }
  const out: DayLabEntry[] = [];
  for (const slot of [...latest.keys()].sort((a, b) => a - b)) {
    const e = latest.get(slot)!;
    if (e.status === 'void' || !e.labs?.length) continue;
    e.labs.forEach((panel, idx) => {
      const timeText = panelTime(panel, slot);
      out.push({
        id: `${slot}:${idx}`,
        slot,
        panel,
        timeText,
        label: `${panel.kind ? (panel.title ? `${labKindShort(panel.kind)} · ${panel.title}` : labKindShort(panel.kind)) : (SHORT[panel.analyzer] ?? 'Анализы')} · ${timeText}`,
      });
    });
  }
  return out;
}

export function labKindHint(panel: LabPanel): EnoteLabKindHint {
  const codes = panel.items.map(i => i.code.trim().toUpperCase()).filter(Boolean);
  if (codes.length > 0 && codes.every(c => IONCA_CODES.has(c))) return 'ionca';
  if (panel.kind) return panel.kind;
  if (panel.analyzer === 'hema') return 'oak';
  if (panel.analyzer === 'easyra' || panel.analyzer === 'drichem') return 'biochem';
  if (codes.some(c => OAK_CODES.has(c))) return 'oak';
  return codes.length ? 'biochem' : 'other';
}

export function buildEnoteLabText(panel: LabPanel, meta: EnoteLabMeta): string {
  const stamp = panel.takenAt && panel.takenAt.length >= 16
    ? `${ruDate(panel.takenAt.slice(0, 10))} ${panel.takenAt.slice(11, 16)}`
    : ruDate(meta.date);
  const head = [
    `Анализы (${panel.kind ? (panel.title ? `${labKindLabel(panel.kind)} — ${panel.title}` : labKindLabel(panel.kind)) : analyzerLabel(panel.analyzer)}) · ${stamp}`,
    [meta.name, meta.code && `№ ${meta.code}`, meta.owner && `владелец: ${meta.owner}`].filter(Boolean).join(' · '),
  ].filter(Boolean);
  const lines = panel.items.map(it => {
    const code = it.code.trim();
    if (it.error) return `${code}: ошибка анализатора`;
    const parts = [it.value.trim(), it.unit.trim()].filter(Boolean).join(' ');
    const ref = it.ref.trim() ? ` (${it.ref.trim()})` : '';
    const flag = it.flag.trim() ? ` [${it.flag.trim()}]` : '';
    return `${code}: ${parts}${ref}${flag}`;
  });
  const extra = [panel.pending ? 'Статус: ожидается результат' : '', panel.note?.trim() ?? ''].filter(Boolean);
  return [...head, '', ...lines, ...extra].join('\n');
}

/** Собирает payload для сообщения ENOTE_LABS. Значения с error и </>/флагами сохраняются без обрезки. */
export function buildEnoteLabsPayload(panel: LabPanel, meta: EnoteLabMeta): EnoteLabsPayload {
  const items: EnoteLabItem[] = panel.items.map(it => ({
    code: it.code.trim(),
    value: it.error ? '' : it.value.trim(),
    unit: it.unit.trim(),
    ref: it.ref.trim(),
    flag: it.flag.trim().toUpperCase(),
    error: !!it.error,
  })).filter(it => it.code.length > 0);

  return {
    ...(panel.attemptId ? { attemptId: panel.attemptId } : {}),
    ...(panel.attemptIds?.length ? { attemptIds: panel.attemptIds } : {}),
    name: meta.name,
    code: meta.code ?? '',
    owner: meta.owner ?? '',
    dateRu: ruDate(meta.date),
    analyzer: panel.analyzer,
    analyzerLabel: panel.kind ? labKindLabel(panel.kind) : analyzerLabel(panel.analyzer),
    kindHint: labKindHint(panel),
    ...(panel.title ? { title: panel.title } : {}),
    ...(panel.note ? { note: panel.note } : {}),
    takenAt: panel.takenAt || '',
    items,
    text: buildEnoteLabText(panel, meta),
  };
}

export async function copyLabText(s: string): Promise<boolean> {
  try { await navigator.clipboard.writeText(s); return true; } catch { /* Safari / HTTP fallback ниже */ }
  const ta = document.createElement('textarea');
  ta.value = s; ta.setAttribute('readonly', ''); ta.style.position = 'fixed'; ta.style.opacity = '0';
  document.body.appendChild(ta); ta.select(); ta.setSelectionRange(0, s.length);
  const ok = document.execCommand('copy');
  ta.remove();
  return ok;
}

/** Отправляет ENOTE_LABS мосту E-note, одновременно копируя текст в буфер (для Safari user gesture). */
export function sendEnoteLabs(
  payload: EnoteLabsPayload,
  onStatus: (msg: string) => void,
  onDone: (viaBridge: boolean, copied: boolean) => void,
): void {
  onStatus('Передаю…');
  const copied = copyLabText(payload.text);
  let done = false;
  const onMsg = (ev: MessageEvent) => {
    const m = ev.data;
    if (ev.source !== window || !m || m.source !== 'enote-bridge') return;
    if (m.type === 'ENOTE_LABS_STORED') {
      done = true;
      window.removeEventListener('message', onMsg);
      onStatus('Передано — откройте «Диагностическое исследование» в E-note и нажмите «Вставить анализы».');
      onDone(true, true);
    }
  };
  window.addEventListener('message', onMsg);
  window.postMessage({ source: 'icu-chart', type: 'ENOTE_LABS', payload }, location.origin);
  setTimeout(async () => {
    window.removeEventListener('message', onMsg);
    if (done) return;
    const ok = await copied;
    onStatus(ok
      ? 'Скопировано в буфер — вставьте результаты в «Диагностическое исследование» в E-note.'
      : 'Не удалось скопировать — откройте текст ниже и скопируйте вручную.');
    onDone(false, ok);
  }, 1200);
}
