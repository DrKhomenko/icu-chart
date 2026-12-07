// Кладёт в public/ocr-paddle рантайм onnxruntime-web (wasm не хранится в git). Модели (.onnx) и словарь лежат в git.
import { copyFileSync, existsSync, mkdirSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const web = join(dirname(fileURLToPath(import.meta.url)), '..');
const dest = join(web, 'public/ocr-paddle');
mkdirSync(dest, { recursive: true });
for (const f of ['ort-wasm-simd-threaded.wasm', 'ort-wasm-simd-threaded.mjs']) {
  const src = join(web, 'node_modules/onnxruntime-web/dist', f);
  if (!existsSync(src)) { console.error('Missing', src); process.exit(1); }
  copyFileSync(src, join(dest, f));
}
for (const f of ['PP-OCRv6_det_small.onnx', 'PP-OCRv6_rec_small.onnx', 'ppocrv6_dict.txt']) {
  if (!existsSync(join(dest, f))) { console.error('Missing public/ocr-paddle/' + f); process.exit(1); }
}
const mb = f => `${(statSync(join(dest, f)).size / 1048576).toFixed(2)} MB`;
console.log('OCR assets:', ['PP-OCRv6_det_small.onnx', 'PP-OCRv6_rec_small.onnx', 'ppocrv6_dict.txt', 'ort-wasm-simd-threaded.wasm', 'ort-wasm-simd-threaded.mjs'].map(f => `${f} ${mb(f)}`).join(', '));
