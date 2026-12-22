import { describe, expect, it } from 'vitest';
import { GRID_ZOOM_KEY, readGridZoom, saveGridZoom } from './zoom';

const mem = () => { const m = new Map<string, string>(); return { m, getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => { m.set(k, v); } }; };

describe('масштаб сетки', () => {
  it('по умолчанию обычный, сохраняется, мусор → обычный', () => {
    const s = mem();
    expect(readGridZoom(s)).toBe('normal');
    expect(readGridZoom(null)).toBe('normal');
    saveGridZoom('large', s); expect(s.m.get(GRID_ZOOM_KEY)).toBe('large'); expect(readGridZoom(s)).toBe('large');
    s.m.set(GRID_ZOOM_KEY, 'huge'); expect(readGridZoom(s)).toBe('normal');
  });
});
