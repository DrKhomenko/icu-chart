// PDF листа суток без окна печати: страницы печатного вида рисуются в картинки и складываются в PDF (A4 альбом).
// Без библиотек: картинка кладётся в PDF как JPEG.

const A4L = { w: 841.89, h: 595.28 };

/** Собирает PDF из JPEG-страниц. */
export function jpegPagesToPdf(pages: { jpeg: Uint8Array; width: number; height: number }[]): Blob {
  const enc = new TextEncoder();
  const parts: Uint8Array[] = [];
  const offsets: number[] = [];
  let len = 0;
  const put = (x: string | Uint8Array) => { const b = typeof x === 'string' ? enc.encode(x) : x; parts.push(b); len += b.length; };
  const obj = (n: number, body: string, stream?: Uint8Array) => {
    offsets[n] = len;
    put(`${n} 0 obj\n${body}\n`);
    if (stream) { put('stream\n'); put(stream); put('\nendstream\n'); }
    put('endobj\n');
  };
  put('%PDF-1.4\n');
  const kids = pages.map((_, i) => `${3 + i * 3} 0 R`).join(' ');
  obj(1, '<< /Type /Catalog /Pages 2 0 R >>');
  obj(2, `<< /Type /Pages /Kids [${kids}] /Count ${pages.length} >>`);
  pages.forEach((p, i) => {
    const pg = 3 + i * 3, img = pg + 1, cs = pg + 2;
    obj(pg, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${A4L.w} ${A4L.h}] /Resources << /XObject << /Im0 ${img} 0 R >> >> /Contents ${cs} 0 R >>`);
    obj(img, `<< /Type /XObject /Subtype /Image /Width ${p.width} /Height ${p.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${p.jpeg.length} >>`, p.jpeg);
    const content = enc.encode(`q ${A4L.w} 0 0 ${A4L.h} 0 0 cm /Im0 Do Q`);
    obj(cs, `<< /Length ${content.length} >>`, content);
  });
  const xref = len, count = 3 + pages.length * 3;
  put(`xref\n0 ${count}\n0000000000 65535 f \n`);
  for (let n = 1; n < count; n++) put(String(offsets[n]).padStart(10, '0') + ' 00000 n \n');
  put(`trailer\n<< /Size ${count} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
  return new Blob(parts as BlobPart[], { type: 'application/pdf' });
}

const cssText = () => [...document.styleSheets].flatMap(s => { try { return [...s.cssRules].map(r => r.cssText); } catch { return []; } }).join('\n');

async function pageJpeg(page: HTMLElement, css: string, scale = 2) {
  const clone = page.cloneNode(true) as HTMLElement;
  const w = page.offsetWidth || Math.round(297 * 96 / 25.4), h = page.offsetHeight || Math.round(210 * 96 / 25.4);
  const xml = new XMLSerializer().serializeToString(clone);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><foreignObject width="100%" height="100%"><div xmlns="http://www.w3.org/1999/xhtml"><style>${css}</style><div class="print-root" style="display:block!important;background:#fff;color:#000">${xml}</div></div></foreignObject></svg>`;
  const img = new Image();
  img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
  await img.decode();
  const c = document.createElement('canvas');
  c.width = Math.round(w * scale); c.height = Math.round(h * scale);
  const x = c.getContext('2d')!;
  x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height);
  x.drawImage(img, 0, 0, c.width, c.height);
  const blob = await new Promise<Blob | null>(r => c.toBlob(r, 'image/jpeg', 0.9));
  if (!blob) throw new Error('jpeg');
  return { jpeg: new Uint8Array(await blob.arrayBuffer()), width: c.width, height: c.height };
}

/** PDF текущего листа суток из уже отрисованного печатного вида (.print-root .print-page). */
export async function buildSheetPdf(): Promise<Blob> {
  const root = document.querySelector<HTMLElement>('.print-root');
  if (!root) throw new Error('no print root');
  // На экране печатный вид скрыт, размеры нулевые: показываем его за экраном на время замера.
  const prev = root.getAttribute('style');
  root.setAttribute('style', 'display:block!important;position:fixed;left:-10000px;top:0');
  try {
    const pages = [...root.querySelectorAll<HTMLElement>('.print-page')];
    if (!pages.length) throw new Error('no pages');
    const css = cssText();
    const out = [];
    for (const p of pages) out.push(await pageJpeg(p, css));
    return jpegPagesToPdf(out);
  } finally {
    if (prev == null) root.removeAttribute('style'); else root.setAttribute('style', prev);
  }
}
