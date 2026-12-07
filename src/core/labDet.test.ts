import { describe, expect, it } from 'vitest';
import { boxesFromProbMap, groupLines, preprocessDet } from './labDet';

describe('детектор строк', () => {
  it('предобработка: стороны кратны 32, масштаб запоминается', () => {
    const r = preprocessDet({ data: new Uint8ClampedArray(100 * 50 * 4), width: 100, height: 50 });
    expect(r.width % 32).toBe(0); expect(r.height % 32).toBe(0);
    expect(r.data.length).toBe(3 * r.width * r.height);
  });
  it('две горизонтальные полосы дают две рамки в координатах фото', () => {
    const w = 128, h = 64, prob = new Float32Array(w * h);
    for (let y = 10; y < 18; y++) for (let x = 8; x < 100; x++) prob[y * w + x] = 0.9;
    for (let y = 40; y < 48; y++) for (let x = 8; x < 60; x++) prob[y * w + x] = 0.9;
    const b = boxesFromProbMap(prob, w, h, 2, 2);
    expect(b).toHaveLength(2);
    const top = b.find(x => x.cy < 60)!;
    expect(top.w).toBeGreaterThan(top.h * 3);
    expect(Math.abs(top.angle)).toBeLessThan(0.05);
    expect(top.cx).toBeCloseTo((8 + 99) / 2 * 2 + 1, -1);
  });
  it('слабая карта (ниже порога рамки) игнорируется', () => {
    const prob = new Float32Array(64 * 64).fill(0.35);
    expect(boxesFromProbMap(prob, 64, 64, 1, 1)).toHaveLength(0);
  });
  it('склейка в строки: по вертикали и слева направо', () => {
    const mk = (cx: number, cy: number, text: string) => ({ box: { cx, cy, w: 80, h: 20, angle: 0, score: 1 }, text, confidence: 99 });
    expect(groupLines([mk(300, 12, '62.6'), mk(40, 10, 'ALT'), mk(40, 60, 'ALB'), mk(300, 62, '3.9')])).toEqual(['ALT 62.6', 'ALB 3.9']);
  });
});
