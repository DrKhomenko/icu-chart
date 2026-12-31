// Воркер распознавания анализов: PP-OCRv6 det (строки) + rec (текст), onnxruntime-web WASM, 1 поток.
import * as ort from 'onnxruntime-web/wasm';
import { decodeCtcAuto, parseDictText, preprocessRec } from '../core/paddleRec';
import { recognizeLabPhoto, type LabEngine } from '../core/labPipeline';

function post(data: unknown): void { (self as unknown as { postMessage: (d: unknown) => void }).postMessage(data); }

let det: ort.InferenceSession | null = null;
let rec: ort.InferenceSession | null = null;
let charset: string[] | null = null;

async function init(o: { wasmPaths: string; detUrl: string; recUrl: string; dictUrl: string }): Promise<void> {
  ort.env.wasm.numThreads = 1;
  ort.env.wasm.simd = true;
  // ?v=2: iOS Safari держал 404 этих файлов в HTTP-кэше 30 дней (31.12.2026) — новый URL обходит его.
  ort.env.wasm.wasmPaths = { mjs: `${o.wasmPaths}ort-wasm-simd-threaded.mjs?v=2`, wasm: `${o.wasmPaths}ort-wasm-simd-threaded.wasm?v=2` };
  const opts = { executionProviders: ['wasm'], graphOptimizationLevel: 'all' } as const;
  rec = await ort.InferenceSession.create(o.recUrl, opts);
  det = await ort.InferenceSession.create(o.detUrl, opts);
  charset = parseDictText(await (await fetch(o.dictUrl)).text());
}

const engine: LabEngine = {
  async det(input) {
    if (!det) throw new Error('детектор не загружен');
    const out = await det.run({ [det.inputNames[0]]: new ort.Tensor('float32', input.data, [1, 3, input.height, input.width]) });
    const t = out[det.outputNames[0]];
    const d = t.dims;
    return { prob: t.data as Float32Array, height: d[d.length - 2], width: d[d.length - 1] };
  },
  async rec(pix) {
    if (!rec || !charset) throw new Error('модель не загружена');
    const t = preprocessRec(pix);
    const out = await rec.run({ x: new ort.Tensor('float32', t.data, [1, 3, t.height, t.width]) });
    const o = out[rec.outputNames[0]];
    const dims = o.dims;
    const time = dims.length === 3 ? dims[1] : dims[0], classes = dims.length === 3 ? dims[2] : dims[1];
    return decodeCtcAuto(o.data as Float32Array, time, classes, charset);
  },
};

self.onmessage = (e: MessageEvent) => {
  const m = e.data as { id: number; type: string; wasmPaths?: string; detUrl?: string; recUrl?: string; dictUrl?: string; buffer?: ArrayBuffer; width?: number; height?: number };
  (async () => {
    if (m.type === 'init') {
      await init({ wasmPaths: m.wasmPaths!, detUrl: m.detUrl!, recUrl: m.recUrl!, dictUrl: m.dictUrl! });
      post({ id: m.id, ok: true });
    } else if (m.type === 'read') {
      const pix = { data: new Uint8ClampedArray(m.buffer!), width: m.width!, height: m.height! };
      const r = await recognizeLabPhoto(pix, engine, (done, total) => post({ id: m.id, progress: { done, total } }));
      post({ id: m.id, ok: true, text: r.text, boxes: r.detBoxes });
    } else throw new Error(`неизвестная команда ${m.type}`);
  })().catch(err => post({ id: m.id, ok: false, error: err instanceof Error ? err.message : String(err) }));
};
