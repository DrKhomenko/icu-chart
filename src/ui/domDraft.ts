import { flushSync } from 'react-dom';
import { clinicLocale } from '../core/day';
/**
 * Черновики форм ввода (лист ОРИТ).
 * Всё, что вводится в листе (поля, выбранные кнопки-чипы), сразу пишется в localStorage этого устройства.
 * В базу и синхронизацию черновик не попадает: он только возвращает значения в форму после «Продолжить».
 * Черновик удаляется, когда лист закрылся сразу после нажатия кнопки сохранения («Сохранить», «Записать…», «Далее»…).
 */
export const DRAFT_PREFIX = 'icu.draft.';
const MAX_AGE_MS = 3 * 24 * 3600 * 1000;

export interface DomDraft { t: number; fields: Record<string, string>; checks: Record<string, boolean>; chips: string[] }

const FIELD_SEL = 'input, textarea, select';
const SKIP_TYPES = new Set(['file', 'button', 'submit', 'reset', 'image', 'hidden']);

function fieldsOf(root: HTMLElement): (HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement)[] {
  return [...root.querySelectorAll<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>(FIELD_SEL)]
    .filter(el => !(el instanceof HTMLInputElement && SKIP_TYPES.has(el.type)) && !el.closest('.draftbar'));
}

function buttonsOf(root: HTMLElement): HTMLButtonElement[] {
  return [...root.querySelectorAll<HTMLButtonElement>('button')].filter(b => !b.closest('.draftbar') && !b.closest('.sh') && !b.closest('.actions') && !b.closest('.sheet-actions') && !b.closest('.dc-actions'));
}

const txt = (b: HTMLElement) => (b.textContent ?? '').replace(/\s+/g, ' ').trim();

/** Выбранная кнопка-чип: класс «on», aria-pressed, либо «pri» среди кнопок-переключателей (баллы боли). */
function isChipOn(b: HTMLButtonElement): boolean {
  if (b.classList.contains('on') || b.getAttribute('aria-pressed') === 'true') return true;
  if (b.classList.contains('pri') && b.parentElement && !b.closest('.actions') && !b.closest('.sheet-actions')) {
    const sib = [...b.parentElement.children].filter(x => x instanceof HTMLButtonElement) as HTMLButtonElement[];
    return sib.length > 1 && sib.some(x => x.classList.contains('sec'));
  }
  return false;
}

function chipSig(buttons: HTMLButtonElement[], i: number): string {
  const b = buttons[i];
  const t = txt(b);
  let n = 0;
  for (let j = 0; j < i; j++) if (txt(buttons[j]) === t) n++;
  return `${i}|${t}|${n}`;
}

function fieldKey(list: (HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement)[], i: number): string {
  const el = list[i];
  const label = el.getAttribute('aria-label') || el.closest('label,.field')?.querySelector('label')?.textContent?.trim() || el.getAttribute('placeholder') || '';
  const type = el instanceof HTMLInputElement ? el.type : el.tagName.toLowerCase();
  return `${i}|${type}|${label}`;
}

export function snapshotDom(root: HTMLElement): DomDraft {
  const fields: Record<string, string> = {};
  const checks: Record<string, boolean> = {};
  const list = fieldsOf(root);
  list.forEach((el, i) => {
    const k = fieldKey(list, i);
    if (el instanceof HTMLInputElement && (el.type === 'checkbox' || el.type === 'radio')) checks[k] = el.checked;
    else fields[k] = el.value;
  });
  const btns = buttonsOf(root);
  const chips = btns.map((b, i) => isChipOn(b) ? chipSig(btns, i) : '').filter(Boolean);
  return { t: Date.now(), fields, checks, chips };
}

export function sameDom(a: DomDraft, b: DomDraft): boolean {
  const fk = new Set([...Object.keys(a.fields), ...Object.keys(b.fields)]);
  for (const k of fk) if ((a.fields[k] ?? '') !== (b.fields[k] ?? '')) return false;
  const ck = new Set([...Object.keys(a.checks), ...Object.keys(b.checks)]);
  for (const k of ck) if (!!a.checks[k] !== !!b.checks[k]) return false;
  if (a.chips.length !== b.chips.length) return false;
  const bs = new Set(b.chips);
  return a.chips.every(c => bs.has(c));
}

function setNativeValue(el: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement, v: string) {
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype
    : el instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
  if (setter) setter.call(el, v); else el.value = v;
  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.dispatchEvent(new Event('change', { bubbles: true }));
}

/** Для изменившейся разметки ищем то же поле по типу и подписи, если оно одно. */
function savedKey<T>(saved: Record<string, T>, key: string, current: string[]): string | undefined {
  if (key in saved) return key;
  const suffix = (k: string) => k.slice(k.indexOf('|') + 1);
  const label = suffix(key);
  if (label.endsWith('|')) return undefined;
  const matches = Object.keys(saved).filter(k => suffix(k) === label);
  return matches.length === 1 && current.filter(k => suffix(k) === label).length === 1 ? matches[0] : undefined;
}

/** Вернуть значения черновика в форму. Каждое поле восстанавливается отдельно, чтобы React успел перерисоваться. */
export async function applyDom(root: HTMLElement, d: DomDraft): Promise<void> {
  const restoreFields = async () => {
    const tried = new Set<string>();
    for (let i = 0; ; i++) {
      if (!root.isConnected) return;
      const list = fieldsOf(root);
      if (i >= list.length) break;
      const el = list[i];
      const key = fieldKey(list, i);
      const current = list.map((_, j) => fieldKey(list, j));
      if (tried.has(key)) continue;
      tried.add(key);
      if (el instanceof HTMLInputElement && (el.type === 'checkbox' || el.type === 'radio')) {
        const k = savedKey(d.checks, key, current);
        if (k !== undefined && !el.disabled && el.checked !== d.checks[k]) { flushSync(() => el.click()); await tick(); }
      } else {
        const k = savedKey(d.fields, key, current);
        if (k !== undefined && !el.disabled && el.value !== d.fields[k]) { flushSync(() => setNativeValue(el, d.fields[k])); await tick(); }
      }
    }
  };
  await restoreFields();
  const want = new Set(d.chips);
  // Тексты кнопок и появляющиеся подсказки меняют индексы: ищем чип по тексту и номеру повторения.
  const suffix = (k: string) => k.slice(k.indexOf('|') + 1);
  const wanted = new Set([...want].map(suffix));
  const clicked = new Map<string, number>();
  // сначала включаем нужные, потом выключаем лишние; несколько проходов — часть чипов появляется после выбора других
  for (let pass = 0; pass < 3; pass++) {
    let changed = false;
    for (const turnOn of [true, false]) {
      for (let i = 0; ; i++) {
        if (!root.isConnected) return;
        const btns = buttonsOf(root);
        if (i >= btns.length) break;
        const b = btns[i];
        const sig = suffix(chipSig(btns, i));
        const w = wanted.has(sig);
        if (b.disabled || (clicked.get(sig) ?? 0) >= 3) continue;
        if ((turnOn && w && !isChipOn(b)) || (!turnOn && !w && isChipOn(b))) {
          clicked.set(sig, (clicked.get(sig) ?? 0) + 1);
          flushSync(() => b.click()); changed = true; await tick();
        }
      }
    }
    if (!changed && pass > 0) break;
    await tick();
  }
  // Выбор режима может показать или сбросить поля.
  await restoreFields();
}

const tick = () => new Promise<void>(r => setTimeout(r, 0));

/**
 * Пометка «из черновика»: контейнер восстановленного значения получает data-from-draft,
 * пометка снимается при первой правке этого значения пользователем.
 */
const markHost = (el: HTMLElement): HTMLElement => (el.closest<HTMLElement>('.field, label, .chipbar, .seg, .chips') ?? el.parentElement ?? el);

function markFromDraft(host: HTMLElement, targets: HTMLElement[]) {
  host.setAttribute('data-from-draft', '1');
  const clear = () => {
    host.removeAttribute('data-from-draft');
    for (const t of targets) { t.removeEventListener('input', clear); t.removeEventListener('change', clear); t.removeEventListener('click', clear); }
  };
  for (const t of targets) { t.addEventListener('input', clear); t.addEventListener('change', clear); t.addEventListener('click', clear); }
}

export function markRestoredDom(root: HTMLElement, base: DomDraft | null, d: DomDraft): void {
  const list = fieldsOf(root);
  list.forEach((el, i) => {
    const k = fieldKey(list, i);
    if (el instanceof HTMLInputElement && (el.type === 'checkbox' || el.type === 'radio')) {
      if (k in d.checks && (!base || !!base.checks[k] !== el.checked) && d.checks[k] !== (base?.checks[k] ?? false)) markFromDraft(markHost(el), [el]);
    } else if (k in d.fields && el.value === d.fields[k] && el.value !== (base?.fields[k] ?? '')) {
      markFromDraft(markHost(el), [el]);
    }
  });
  const baseChips = new Set(base?.chips ?? []);
  const btns = buttonsOf(root);
  btns.forEach((b, i) => {
    const sig = chipSig(btns, i);
    if (isChipOn(b) && d.chips.includes(sig) && !baseChips.has(sig)) {
      const host = markHost(b);
      markFromDraft(host, [...host.querySelectorAll<HTMLElement>('button')]);
    }
  });
}

export function clearDraftMarks(root: HTMLElement): void {
  root.querySelectorAll('[data-from-draft]').forEach(el => el.removeAttribute('data-from-draft'));
}

export function readDraft(key: string): DomDraft | null {
  try {
    const raw = localStorage.getItem(DRAFT_PREFIX + key);
    if (!raw) return null;
    const d = JSON.parse(raw) as DomDraft;
    if (!d || typeof d.t !== 'number' || Date.now() - d.t > MAX_AGE_MS) { localStorage.removeItem(DRAFT_PREFIX + key); return null; }
    return d;
  } catch { return null; }
}

export function writeDraft(key: string, d: DomDraft): void {
  try { localStorage.setItem(DRAFT_PREFIX + key, JSON.stringify(d)); } catch { /* хранилище недоступно — черновик не сохранится, работа не ломается */ }
}

export function removeDraft(key: string): void {
  try { localStorage.removeItem(DRAFT_PREFIX + key); } catch { /* ignore */ }
}

export function listDrafts(scope: string): { key: string; t: number }[] {
  const out: { key: string; t: number }[] = [];
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (!k || !k.startsWith(DRAFT_PREFIX + scope)) continue;
      const d = readDraft(k.slice(DRAFT_PREFIX.length));
      if (d) out.push({ key: k.slice(DRAFT_PREFIX.length), t: d.t });
    }
  } catch { /* ignore */ }
  return out.sort((a, b) => b.t - a.t);
}

export const hhmm = (t: number) => clinicLocale(new Date(t), { hour: '2-digit', minute: '2-digit' }, 'time');

/** Кнопка, после которой лист обычно закрывается с записью в карту. */
export function isSaveButton(b: HTMLElement): boolean {
  const t = txt(b);
  if (/отмен|удалить|закрыть|исправ|изменить/i.test(t)) return false;
  return /^(сохран|✓\s*выполнено как назначено|записать|далее|готово|отметить|подтверд|принять|внести|добавить|поставить|снять|начать|закончить|перенести|создать)/i.test(t)
    || /(сохран|записать)/i.test(t);
}

export function draftScope(): string {
  try { return sessionStorage.getItem('icu.open') || 'app'; } catch { return 'app'; }
}
