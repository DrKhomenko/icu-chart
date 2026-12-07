import { describe, it, expect } from 'vitest';
import { cropGlareRatio, decodeCtc, parseDictText, preprocessRec, REC_H, REC_MIN_W, GLARE_RATIO_LIMIT } from './paddleRec';
import { wasmSimdSupported } from './wasmSimd';

function solid(w: number, h: number, rgb: [number, number, number]) {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    data[i * 4] = rgb[0]; data[i * 4 + 1] = rgb[1]; data[i * 4 + 2] = rgb[2]; data[i * 4 + 3] = 255;
  }
  return { data, width: w, height: h };
}

describe('parseDictText', () => {
  it('добавляет blank в начало и пробел в конец', () => {
    const cs = parseDictText('0\n1\n2\n');
    expect(cs[0]).toBe('');
    expect(cs.slice(1, 4)).toEqual(['0', '1', '2']);
    expect(cs[cs.length - 1]).toBe(' ');
    expect(cs).toHaveLength(5);
  });
});

describe('preprocessRec', () => {
  it('форма BGR [3,48,W], W не короче 320', () => {
    const t = preprocessRec(solid(40, 20, [255, 0, 0]));
    expect(t.height).toBe(REC_H);
    expect(t.width).toBeGreaterThanOrEqual(REC_MIN_W);
    expect(t.data.length).toBe(3 * t.height * t.width);
    // красный пиксель → канал B около -1, R около +1
    expect(t.data[0]).toBeCloseTo(-1, 1);
    expect(t.data[2 * t.height * t.width]).toBeCloseTo(1, 1);
  });
});

describe('decodeCtc', () => {
  it('склеивает повторы и игнорирует blank', () => {
    const charset = ['', '1', '2', '3', '.'];
    // T=6, C=5: 1,1,blank,2,2,3 → "123"
    const C = 5, T = 6;
    const out = new Float32Array(T * C);
    const put = (t: number, cls: number) => { out[t * C + cls] = 0.9; };
    put(0, 1); put(1, 1); put(2, 0); put(3, 2); put(4, 2); put(5, 3);
    const r = decodeCtc(out, T, C, charset, false);
    expect(r.text).toBe('123');
    expect(r.confidence).toBeGreaterThan(50);
  });
});

describe('cropGlareRatio', () => {
  it('тёмный кадр ниже порога, почти белый — выше', () => {
    expect(cropGlareRatio(solid(20, 10, [8, 8, 8]))).toBe(0);
    expect(cropGlareRatio(solid(20, 10, [250, 250, 250]))).toBe(1);
    expect(GLARE_RATIO_LIMIT).toBeGreaterThan(0.3);
  });
  it('цветная яркая цифра (зелёная) не считается бликом', () => {
    expect(cropGlareRatio(solid(20, 10, [20, 240, 20]))).toBe(0);
  });
});

describe('wasmSimdSupported', () => {
  it('на этой машине отвечает boolean', () => {
    expect(typeof wasmSimdSupported()).toBe('boolean');
  });
});
