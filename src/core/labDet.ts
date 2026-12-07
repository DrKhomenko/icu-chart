// Детектор строк текста PP-OCRv6 det (DB): предобработка, разбор карты вероятностей в повёрнутые рамки,
// вырезка кропов и склейка рамок в строки. Рантайм ONNX подключается снаружи (воркер или Node-бенч).
import type { RecPix } from './paddleRec';

export type RGBA = { data: Uint8ClampedArray; width: number; height: number };
export const DET_MAX_SIDE = 1280;
export const DET_THRESH = 0.3;
export const DET_BOX_THRESH = 0.5;
export const DET_UNCLIP = 1.8;

export interface DetInput { data: Float32Array; width: number; height: number; scaleX: number; scaleY: number }

/** Длинная сторона до DET_MAX_SIDE (только уменьшаем), стороны кратны 32; BGR, (x/255−0.5)/0.5. */
export function preprocessDet(pix: RGBA, maxSide = DET_MAX_SIDE): DetInput {
  const r = Math.min(1, maxSide / Math.max(pix.width, pix.height));
  const w = Math.max(32, Math.round(pix.width * r / 32) * 32);
  const h = Math.max(32, Math.round(pix.height * r / 32) * 32);
  const plane = w * h;
  const out = new Float32Array(3 * plane);
  const { data, width: pw, height: ph } = pix;
  for (let y = 0; y < h; y++) {
    const sy = Math.min(ph - 1, Math.max(0, (y + 0.5) * ph / h - 0.5));
    const y0 = Math.floor(sy), y1 = Math.min(ph - 1, y0 + 1), fy = sy - y0;
    for (let x = 0; x < w; x++) {
      const sx = Math.min(pw - 1, Math.max(0, (x + 0.5) * pw / w - 0.5));
      const x0 = Math.floor(sx), x1 = Math.min(pw - 1, x0 + 1), fx = sx - x0;
      const i00 = (y0 * pw + x0) * 4, i10 = (y0 * pw + x1) * 4, i01 = (y1 * pw + x0) * 4, i11 = (y1 * pw + x1) * 4;
      const idx = y * w + x;
      for (let c = 0; c < 3; c++) {
        const v = (data[i00 + c] * (1 - fx) + data[i10 + c] * fx) * (1 - fy) + (data[i01 + c] * (1 - fx) + data[i11 + c] * fx) * fy;
        out[(2 - c) * plane + idx] = v / 127.5 - 1; // BGR
      }
    }
  }
  return { data: out, width: w, height: h, scaleX: pix.width / w, scaleY: pix.height / h };
}

/** Рамка текста: центр, размеры вдоль строки (w) и поперёк (h), угол вдоль строки в радианах, в пикселях исходного фото. */
export interface TextBox { cx: number; cy: number; w: number; h: number; angle: number; score: number }

/** Карта вероятностей (h×w) → рамки. Компоненты связности по порогу, рамка по главной оси (PCA), расширение как в DB. */
export function boxesFromProbMap(prob: ArrayLike<number>, w: number, h: number, scaleX: number, scaleY: number,
  opt: { thresh?: number; boxThresh?: number; unclip?: number } = {}): TextBox[] {
  const thresh = opt.thresh ?? DET_THRESH, boxThresh = opt.boxThresh ?? DET_BOX_THRESH, unclip = opt.unclip ?? DET_UNCLIP;
  const seen = new Uint8Array(w * h);
  const stack = new Int32Array(w * h);
  const boxes: TextBox[] = [];
  for (let start = 0; start < w * h; start++) {
    if (seen[start] || prob[start] <= thresh) continue;
    let sp = 0, n = 0, sx = 0, sy = 0, sxx = 0, syy = 0, sxy = 0, ssum = 0;
    const pts: number[] = [];
    stack[sp++] = start; seen[start] = 1;
    while (sp) {
      const p = stack[--sp];
      const x = p % w, y = (p - x) / w;
      n++; sx += x; sy += y; sxx += x * x; syy += y * y; sxy += x * y; ssum += prob[p]; pts.push(x, y);
      if (x > 0 && !seen[p - 1] && prob[p - 1] > thresh) { seen[p - 1] = 1; stack[sp++] = p - 1; }
      if (x < w - 1 && !seen[p + 1] && prob[p + 1] > thresh) { seen[p + 1] = 1; stack[sp++] = p + 1; }
      if (y > 0 && !seen[p - w] && prob[p - w] > thresh) { seen[p - w] = 1; stack[sp++] = p - w; }
      if (y < h - 1 && !seen[p + w] && prob[p + w] > thresh) { seen[p + w] = 1; stack[sp++] = p + w; }
    }
    if (n < 12 || ssum / n < boxThresh) continue;
    const mx = sx / n, my = sy / n;
    const cxx = sxx / n - mx * mx, cyy = syy / n - my * my, cxy = sxy / n - mx * my;
    const ang = 0.5 * Math.atan2(2 * cxy, cxx - cyy);
    const c = Math.cos(ang), s = Math.sin(ang);
    let u0 = Infinity, u1 = -Infinity, v0 = Infinity, v1 = -Infinity;
    for (let i = 0; i < pts.length; i += 2) {
      const dx = pts[i] - mx, dy = pts[i + 1] - my;
      const u = dx * c + dy * s, v = -dx * s + dy * c;
      if (u < u0) u0 = u; if (u > u1) u1 = u; if (v < v0) v0 = v; if (v > v1) v1 = v;
    }
    let bw = u1 - u0 + 1, bh = v1 - v0 + 1;
    if (Math.min(bw, bh) < 3) continue;
    // Текст — это вдоль длинной стороны. Если главная ось оказалась поперёк (короткий текст), оставляем угол как есть.
    const d = (bw * bh * unclip) / (2 * (bw + bh));
    bw += 2 * d; bh += 2 * d;
    const cu = (u0 + u1) / 2, cv = (v0 + v1) / 2;
    const ccx = mx + cu * c - cv * s, ccy = my + cu * s + cv * c;
    boxes.push({ cx: ccx * scaleX, cy: ccy * scaleY, w: bw * scaleX, h: bh * scaleY, angle: ang, score: ssum / n });
  }
  return boxes;
}

/** Вырезка повёрнутой рамки в RGBA (билинейно). Короткие и вертикальные рамки (h > 1.6·w) поворачиваем на 90°. */
export function cropBox(src: RGBA, b: TextBox, maxH = 96): RecPix | null {
  let { w, h, angle } = b;
  if (w < 4 || h < 4) return null;
  if (h > w * 1.6) { [w, h] = [h, w]; angle += Math.PI / 2; }
  const k = Math.min(1, maxH / h);
  const ow = Math.max(1, Math.round(w * k)), oh = Math.max(1, Math.round(h * k));
  const c = Math.cos(angle), s = Math.sin(angle);
  const out = new Uint8ClampedArray(ow * oh * 4);
  const { data, width: sw, height: sh } = src;
  for (let y = 0; y < oh; y++) {
    for (let x = 0; x < ow; x++) {
      const u = ((x + 0.5) / ow - 0.5) * w, v = ((y + 0.5) / oh - 0.5) * h;
      const px = b.cx + u * c - v * s - 0.5, py = b.cy + u * s + v * c - 0.5;
      const x0 = Math.floor(px), y0 = Math.floor(py), fx = px - x0, fy = py - y0;
      const o = (y * ow + x) * 4;
      for (let ch = 0; ch < 3; ch++) {
        const g = (xx: number, yy: number) => data[(Math.min(sh - 1, Math.max(0, yy)) * sw + Math.min(sw - 1, Math.max(0, xx))) * 4 + ch];
        out[o + ch] = (g(x0, y0) * (1 - fx) + g(x0 + 1, y0) * fx) * (1 - fy) + (g(x0, y0 + 1) * (1 - fx) + g(x0 + 1, y0 + 1) * fx) * fy;
      }
      out[o + 3] = 255;
    }
  }
  return { data: out, width: ow, height: oh };
}

export interface RecognizedBox { box: TextBox; text: string; confidence: number }

/** Склейка распознанных рамок в строки: близкий центр по вертикали (в системе координат строки) → одна строка, внутри по x. */
export function groupLines(items: RecognizedBox[]): string[] {
  const live = items.filter(i => i.text.trim());
  if (!live.length) return [];
  // Средний наклон по крупным рамкам — выравниваем координаты, чтобы наклонный лист не склеивал соседние строки.
  const tilted = live.filter(i => i.box.w > i.box.h * 1.6);
  const ang = tilted.length ? tilted.reduce((a, i) => a + normAngle(i.box.angle), 0) / tilted.length : 0;
  const c = Math.cos(-ang), s = Math.sin(-ang);
  const pts = live.map(i => ({ i, x: i.box.cx * c - i.box.cy * s, y: i.box.cx * s + i.box.cy * c, h: Math.min(i.box.w, i.box.h) }));
  pts.sort((a, b) => a.y - b.y);
  const rows: { y: number; h: number; items: typeof pts }[] = [];
  for (const p of pts) {
    const r = rows.find(r => Math.abs(r.y - p.y) < 0.5 * Math.max(r.h, p.h));
    if (r) { r.items.push(p); r.y = r.items.reduce((a, q) => a + q.y, 0) / r.items.length; r.h = Math.max(r.h, p.h); }
    else rows.push({ y: p.y, h: p.h, items: [p] });
  }
  rows.sort((a, b) => a.y - b.y);
  return rows.map(r => r.items.sort((a, b) => a.x - b.x).map(q => q.i.text.trim()).join(' '));
}
function normAngle(a: number): number {
  while (a > Math.PI / 2) a -= Math.PI;
  while (a < -Math.PI / 2) a += Math.PI;
  return a;
}
