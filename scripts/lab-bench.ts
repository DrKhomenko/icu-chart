/** Бенч распознавания анализов: фото → детектор + PP-OCRv6 rec (onnxruntime-node) → парсер → сверка с эталоном.
 *  Запуск из web: npx vite-node scripts/lab-bench.ts   (фото в lab-bench/photos/, не в git; эталоны в lab-bench/truth.ts) */
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import jpeg from 'jpeg-js';
import { PNG } from 'pngjs';
import * as ort from 'onnxruntime-node';
import { decodeCtcAuto, parseDictText, preprocessRec, type RecPix } from '../src/core/paddleRec.ts';
import { recognizeLabPhoto, type LabEngine } from '../src/core/labPipeline.ts';
import { parseLabText } from '../src/core/lab.ts';
import { JOBS, SYNTH } from '../lab-bench/truth.ts';

const DIR = join(import.meta.dirname ?? '.', '../lab-bench/photos');
const MODELS = join(import.meta.dirname ?? '.', '../public/ocr-paddle');
const ONLY = (process.env.BENCH_ONLY ?? '').split(',').filter(Boolean);

function load(path: string) {
  const buf = readFileSync(path);
  if (/\.png$/i.test(path)) { const p = PNG.sync.read(buf); return { data: new Uint8ClampedArray(p.data), width: p.width, height: p.height }; }
  const j = jpeg.decode(buf, { useTArray: true, formatAsRGBA: true, maxMemoryUsageInMB: 2048 });
  return { data: new Uint8ClampedArray(j.data), width: j.width, height: j.height };
}
function shrink(p: { data: Uint8ClampedArray; width: number; height: number }, maxSide: number) {
  const k = Math.min(1, maxSide / Math.max(p.width, p.height)); if (k === 1) return p;
  const w = Math.round(p.width * k), h = Math.round(p.height * k), out = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    // усреднение блока — как при сжатии браузером
    const x0 = Math.floor(x / k), x1 = Math.max(x0 + 1, Math.floor((x + 1) / k)), y0 = Math.floor(y / k), y1 = Math.max(y0 + 1, Math.floor((y + 1) / k));
    let r = 0, g = 0, b = 0, n = 0;
    for (let yy = y0; yy < Math.min(p.height, y1); yy++) for (let xx = x0; xx < Math.min(p.width, x1); xx++) { const i = (yy * p.width + xx) * 4; r += p.data[i]; g += p.data[i + 1]; b += p.data[i + 2]; n++; }
    const o = (y * w + x) * 4; out[o] = r / n; out[o + 1] = g / n; out[o + 2] = b / n; out[o + 3] = 255;
  }
  return { data: out, width: w, height: h };
}

async function main() {
  const det = await ort.InferenceSession.create(join(MODELS, 'PP-OCRv6_det_small.onnx'));
  const rec = await ort.InferenceSession.create(join(MODELS, 'PP-OCRv6_rec_small.onnx'));
  const charset = parseDictText(readFileSync(join(MODELS, 'ppocrv6_dict.txt'), 'utf8'));
  const eng: LabEngine = {
    async det(input) {
      const o = await det.run({ [det.inputNames[0]]: new ort.Tensor('float32', input.data, [1, 3, input.height, input.width]) });
      const t = o[det.outputNames[0]];
      return { prob: t.data as Float32Array, width: input.width, height: input.height };
    },
    async rec(pix: RecPix) {
      const t = preprocessRec(pix);
      const o = await rec.run({ x: new ort.Tensor('float32', t.data, [1, 3, t.height, t.width]) });
      const out = o[rec.outputNames[0]];
      return decodeCtcAuto(out.data as Float32Array, out.dims[1], out.dims[2], charset);
    },
  };
  const files = readdirSync(DIR);
  let totalOk = 0, totalN = 0;
  const report: string[] = [];
  for (const job of process.env.BENCH_SYNTH ? SYNTH : JOBS) {
    if (ONLY.length && !ONLY.includes(job.name)) continue;
    const f = files.find(x => x.startsWith(job.prefix));
    if (!f) { report.push(`${job.name}: нет фото ${job.prefix}`); continue; }
    const maxSide = Number(process.env.BENCH_MAX ?? 1600);
    const pix = shrink(load(join(DIR, f)), maxSide);
    const t0 = Date.now();
    const r = await recognizeLabPhoto(pix, eng);
    const ms = Date.now() - t0;
    const parsed = parseLabText(r.text);
    writeFileSync(join(DIR, `${job.name}.ocr.txt`), r.text);
    let ok = 0;
    const bad: string[] = [];
    for (const t of job.truth) {
      const it = parsed.items.find(i => i.code.toUpperCase() === t.code.toUpperCase());
      const exp = `${t.code}|${t.value}|${t.unit ?? ''}|${t.flag ?? ''}`;
      const got = it ? `${it.code}|${it.error ? 'ERR' : it.value}|${it.unit}|${it.flag}` : 'нет';
      const unitOk = t.unit == null || (it && it.unit.toLowerCase() === t.unit.toLowerCase());
      if (it && it.code.toUpperCase() === t.code.toUpperCase() && (it.error ? 'ERR' : it.value) === t.value && unitOk && it.flag === (t.flag ?? '')) ok++;
      else bad.push(`${exp} ← ${got}`);
    }
    totalOk += ok; totalN += job.truth.length;
    const extra = parsed.items.filter(i => !job.truth.some(t => t.code.toUpperCase() === i.code.toUpperCase())).map(i => `${i.code} ${i.value}`);
    report.push(`${job.name}: ${ok}/${job.truth.length} (${Math.round(100 * ok / job.truth.length)}%), ${r.detBoxes} рамок, ${ms} мс, лишних: ${extra.length ? extra.join(', ') : '0'}\n   ошибки: ${bad.join(' ; ') || 'нет'}`);
  }
  console.log(report.join('\n'));
  console.log(`ИТОГО ${totalOk}/${totalN} = ${totalN ? Math.round(1000 * totalOk / totalN) / 10 : 0}%`);
}
main().catch(e => { console.error(e); process.exit(1); });
