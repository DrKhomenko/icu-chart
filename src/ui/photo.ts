import { fitSize } from '../core/lists';

type Src = (CanvasImageSource & { width: number; height: number }) | null;
async function load(file: File): Promise<Src> {
  try { if ('createImageBitmap' in window) return await createImageBitmap(file, { imageOrientation: 'from-image' } as ImageBitmapOptions); } catch { /* запасной путь ниже */ }
  return new Promise(res => {
    const url = URL.createObjectURL(file), img = new Image();
    img.onload = () => { URL.revokeObjectURL(url); res(img); };
    img.onerror = () => { URL.revokeObjectURL(url); res(null); };
    img.src = url;
  });
}
/** Сжатие на устройстве: снимок до 1280 px по длинной стороне (JPEG) и миниатюра 144 px. Оригинал нигде не хранится. */
export async function compressImage(file: File): Promise<{ full: string; thumb: string } | null> {
  const src = await load(file); if (!src) return null;
  const draw = (max: number, q: number) => {
    const { w, h } = fitSize(src.width, src.height, max);
    const c = document.createElement('canvas'); c.width = w; c.height = h;
    const g = c.getContext('2d'); if (!g) return '';
    g.drawImage(src, 0, 0, w, h); return c.toDataURL('image/jpeg', q);
  };
  const full = draw(1280, 0.72), thumb = draw(144, 0.7);
  return full && thumb ? { full, thumb } : null;
}
