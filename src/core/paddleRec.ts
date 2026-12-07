// PP-OCRv6 rec-only: предобработка BGR, CTC и оценка блика. Рантайм ONNX подключается снаружи.
export const REC_H = 48;
export const REC_MIN_W = 320;
/** Доля почти белых пикселей, выше которой кроп считаем засвеченным. Консервативно: пятно на SpO₂ не должно срабатывать, если цифры ещё видны. */
export const GLARE_RATIO_LIMIT = 0.45;

export type RecPix = { data: Uint8ClampedArray; width: number; height: number };

/** Доля почти белых (не цветных) пикселей в RGBA-кропе. */
export function cropGlareRatio(pix: RecPix): number {
  const { data, width, height } = pix;
  const n = width * height;
  if (!n) return 0;
  let bright = 0;
  for (let i = 0; i < data.length; i += 4) {
    const r = data[i], g = data[i + 1], b = data[i + 2];
    if (Math.min(r, g, b) >= 220 && (r + g + b) / 3 >= 235) bright++;
  }
  return bright / n;
}

/** Словарь: blank + строки файла + пробел в конце (как в Paddle CTC, 18710 классов). */
export function parseDictText(text: string): string[] {
  const body = text.split(/\r?\n/);
  if (body.length && body[body.length - 1] === '') body.pop();
  return ['', ...body, ' '];
}

export interface RecTensor { data: Float32Array; width: number; height: number }

/** Высота 48, ширина max(320, 48·w/h), BGR, (x/255−0.5)/0.5, справа нули. */
export function preprocessRec(pix: RecPix, recH = REC_H, minW = REC_MIN_W): RecTensor {
  const contentW = Math.max(1, Math.round(pix.width * recH / Math.max(1, pix.height)));
  const outW = Math.max(minW, contentW);
  const plane = recH * outW;
  const data = new Float32Array(3 * plane);
  const pw = pix.width, ph = pix.height, src = pix.data;
  for (let y = 0; y < recH; y++) {
    const sy = (y + 0.5) * ph / recH - 0.5;
    const y0 = Math.max(0, Math.min(ph - 1, Math.floor(sy)));
    const y1 = Math.min(ph - 1, y0 + 1);
    const fy = sy - Math.floor(sy);
    for (let x = 0; x < contentW; x++) {
      const sx = (x + 0.5) * pw / contentW - 0.5;
      const x0 = Math.max(0, Math.min(pw - 1, Math.floor(sx)));
      const x1 = Math.min(pw - 1, x0 + 1);
      const fx = sx - Math.floor(sx);
      const at = (xx: number, yy: number) => {
        const i = (yy * pw + xx) * 4;
        return [src[i], src[i + 1], src[i + 2]] as const;
      };
      const p00 = at(x0, y0), p10 = at(x1, y0), p01 = at(x0, y1), p11 = at(x1, y1);
      const r = (p00[0] * (1 - fx) + p10[0] * fx) * (1 - fy) + (p01[0] * (1 - fx) + p11[0] * fx) * fy;
      const g = (p00[1] * (1 - fx) + p10[1] * fx) * (1 - fy) + (p01[1] * (1 - fx) + p11[1] * fx) * fy;
      const b = (p00[2] * (1 - fx) + p10[2] * fx) * (1 - fy) + (p01[2] * (1 - fx) + p11[2] * fx) * fy;
      const idx = y * outW + x;
      data[0 * plane + idx] = b / 127.5 - 1;
      data[1 * plane + idx] = g / 127.5 - 1;
      data[2 * plane + idx] = r / 127.5 - 1;
    }
  }
  return { data, width: outW, height: recH };
}

export interface CtcResult { text: string; confidence: number }

function softmaxRow(logits: ArrayLike<number>, start: number, n: number): Float32Array {
  let max = -Infinity;
  for (let i = 0; i < n; i++) if (logits[start + i] > max) max = logits[start + i];
  const out = new Float32Array(n);
  let sum = 0;
  for (let i = 0; i < n; i++) { const v = Math.exp(logits[start + i] - max); out[i] = v; sum += v; }
  for (let i = 0; i < n; i++) out[i] /= sum;
  return out;
}

function rowLooksLikeProbs(row: ArrayLike<number>, start: number, n: number): boolean {
  let sum = 0, min = Infinity, max = -Infinity;
  for (let i = 0; i < n; i++) {
    const v = row[start + i];
    sum += v; if (v < min) min = v; if (v > max) max = v;
  }
  return min >= -1e-4 && max <= 1.001 && Math.abs(sum - 1) < 0.05;
}

/** CTC: игнор blank (индекс 0), склейка повторов. Уверенность — среднее max выбранных токенов, 0–100. */
export function decodeCtc(
  output: ArrayLike<number>,
  time: number,
  classes: number,
  charset: string[],
  applySoftmax?: boolean,
): CtcResult {
  const confs: number[] = [];
  let last = 0;
  let text = '';
  for (let t = 0; t < time; t++) {
    const off = t * classes;
    const useSoftmax = applySoftmax === true || (applySoftmax !== false && !rowLooksLikeProbs(output, off, classes));
    const row = useSoftmax ? softmaxRow(output, off, classes) : null;
    let best = 0, bestV = -Infinity;
    if (row) {
      for (let i = 0; i < classes; i++) if (row[i] > bestV) { bestV = row[i]; best = i; }
    } else {
      for (let i = 0; i < classes; i++) if (output[off + i] > bestV) { bestV = output[off + i]; best = i; }
    }
    if (best !== 0 && best !== last) {
      text += charset[best] ?? '';
      confs.push(bestV);
    }
    last = best;
  }
  const confidence = confs.length ? confs.reduce((a, b) => a + b, 0) / confs.length * 100 : 0;
  return { text, confidence };
}

/** Как decodeCtc, но softmax включается сам, если выход — логиты. */
export function decodeCtcAuto(output: ArrayLike<number>, time: number, classes: number, charset: string[]): CtcResult {
  return decodeCtc(output, time, classes, charset, undefined);
}
