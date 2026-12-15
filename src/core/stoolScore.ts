// Балл стула Purina: в листе хранится строка «балл N». Картинки — свои схемы, не фото чарта.
import { scaleById } from './scales';

export const STOOL_SCALE_ID = 'purina_fecal_score_7';

export interface StoolOption { score: number; caption: string; text: string }

export function stoolOptions(): StoolOption[] {
  const scale = scaleById(STOOL_SCALE_ID);
  const item = scale?.items[0];
  if (!item) return [];
  return item.options.filter(o => o.score != null).map(o => ({
    score: o.score as number,
    caption: (o.text_ru.split('\n')[0] ?? '').trim(),
    text: o.text_ru,
  }));
}

export const stoolValue = (n: number): string => `балл ${n}`;

export function stoolScoreOf(v: string | null | undefined): number | null {
  const m = (v ?? '').trim().match(/^балл\s*([1-7])$/i);
  return m ? Number(m[1]) : null;
}
