// Клиент воркера распознавания анализов: ленивая загрузка (модели качаются при первом использовании), таймауты.
// Без WASM SIMD (Safari старше 16.4) не стартуем: остаётся поле «Вставить текст».
import { wasmSimdSupported } from '../core/wasmSimd';
import { errorText, stepError, withTimeout } from './errorText';

const READ_TIMEOUT_MS = 90_000;
type Reply = { id: number; ok?: boolean; text?: string; boxes?: number; error?: string; progress?: { done: number; total: number } };

let worker: Worker | null = null;
let loadPromise: Promise<Worker> | null = null;
let nextId = 1;
const pending = new Map<number, { resolve: (v: Reply) => void; reject: (e: Error) => void; onProgress?: (d: number, t: number) => void }>();

function dir(): string {
  const base = import.meta.env.BASE_URL || '/';
  return new URL(`${base}ocr-paddle/`, window.location.href).href;
}
function reset(err: Error): void {
  for (const [, p] of pending) p.reject(err);
  pending.clear();
  worker?.terminate();
  worker = null; loadPromise = null;
}
function call(w: Worker, payload: Record<string, unknown>, timeoutMs: number, onProgress?: (d: number, t: number) => void): Promise<Reply> {
  const id = nextId++;
  return withTimeout(new Promise<Reply>((resolve, reject) => {
    pending.set(id, { resolve, reject, onProgress });
    w.postMessage({ id, ...payload }, payload.buffer ? [payload.buffer as ArrayBuffer] : []);
  }), timeoutMs, `превышено время ожидания (${Math.round(timeoutMs / 1000)} с)`).catch(e => { pending.delete(id); throw e; });
}

export function labOcrAvailable(): boolean { return typeof Worker !== 'undefined' && wasmSimdSupported(); }

async function getWorker(): Promise<Worker> {
  if (!labOcrAvailable()) throw new Error('на этом устройстве распознавание недоступно');
  if (!loadPromise) {
    loadPromise = (async () => {
      const w = new Worker(new URL('./labOcr.worker.ts', import.meta.url), { type: 'module' });
      w.addEventListener('message', (ev: MessageEvent<Reply>) => {
        const p = pending.get(ev.data.id); if (!p) return;
        if (ev.data.progress) { p.onProgress?.(ev.data.progress.done, ev.data.progress.total); return; }
        pending.delete(ev.data.id); p.resolve(ev.data);
      });
      w.addEventListener('error', ev => reset(new Error('воркер распознавания: ' + ((ev as ErrorEvent).message || 'ошибка'))));
      worker = w;
      const d = dir();
      const r = await call(w, { type: 'init', wasmPaths: d, detUrl: `${d}PP-OCRv6_det_small.onnx`, recUrl: `${d}PP-OCRv6_rec_small.onnx`, dictUrl: `${d}ppocrv6_dict.txt` }, 180_000);
      if (!r.ok) throw new Error(r.error || 'не удалось загрузить модели');
      return w;
    })().catch(e => { loadPromise = null; worker = null; throw stepError('загрузка моделей', e); });
  }
  return loadPromise;
}

/** Сжать фото до 1600 px по длинной стороне и вернуть пиксели. Фото никуда не сохраняется. */
export async function readPixels(file: File, maxSide = 1600): Promise<{ data: Uint8ClampedArray; width: number; height: number }> {
  let src: CanvasImageSource & { width: number; height: number };
  try {
    if ('createImageBitmap' in window) src = await createImageBitmap(file, { imageOrientation: 'from-image' } as ImageBitmapOptions);
    else throw new Error('no bitmap');
  } catch {
    src = await new Promise((res, rej) => {
      const url = URL.createObjectURL(file), img = new Image();
      img.onload = () => { URL.revokeObjectURL(url); res(img); };
      img.onerror = () => { URL.revokeObjectURL(url); rej(new Error('не удалось открыть фото')); };
      img.src = url;
    });
  }
  const k = Math.min(1, maxSide / Math.max(src.width, src.height));
  const w = Math.max(1, Math.round(src.width * k)), h = Math.max(1, Math.round(src.height * k));
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  const g = c.getContext('2d', { willReadFrequently: true }); if (!g) throw new Error('нет canvas');
  g.drawImage(src, 0, 0, w, h);
  const img = g.getImageData(0, 0, w, h);
  c.width = c.height = 0;
  return { data: img.data, width: w, height: h };
}

export async function recognizeFile(file: File, onProgress?: (done: number, total: number) => void, onStage?: (s: 'load' | 'read') => void): Promise<string> {
  const pix = await readPixels(file);
  onStage?.('load');
  const w = await getWorker();
  onStage?.('read');
  const r = await call(w, { type: 'read', buffer: pix.data.buffer, width: pix.width, height: pix.height }, READ_TIMEOUT_MS, onProgress).catch(e => { throw stepError('распознавание', e); });
  if (!r.ok) throw new Error(r.error || 'распознавание не ответило');
  return r.text ?? '';
}
export function labOcrErrorText(e: unknown): string { return errorText(e); }
