// Конвейер «фото → строки текста»: детектор строк, распознавание каждой рамки, склейка в строки.
import { boxesFromProbMap, cropBox, groupLines, preprocessDet, type DetInput, type RGBA, type RecognizedBox, type TextBox } from './labDet';
import type { RecPix } from './paddleRec';

export interface LabEngine {
  /** Карта вероятностей детектора: данные h×w. */
  det(input: DetInput): Promise<{ prob: ArrayLike<number>; width: number; height: number }>;
  rec(pix: RecPix): Promise<{ text: string; confidence: number }>;
}
export interface LabOcrResult { lines: string[]; text: string; boxes: RecognizedBox[]; detBoxes: number }

export async function recognizeLabPhoto(pix: RGBA, eng: LabEngine, onProgress?: (done: number, total: number) => void): Promise<LabOcrResult> {
  const input = preprocessDet(pix);
  const d = await eng.det(input);
  const boxes: TextBox[] = boxesFromProbMap(d.prob, d.width, d.height, pix.width / d.width, pix.height / d.height);
  const out: RecognizedBox[] = [];
  let i = 0;
  for (const b of boxes) {
    const crop = cropBox(pix, b);
    if (crop) {
      const r = await eng.rec(crop);
      out.push({ box: b, text: r.text, confidence: r.confidence });
    }
    onProgress?.(++i, boxes.length);
  }
  const lines = groupLines(out);
  return { lines, text: lines.join('\n'), boxes: out, detBoxes: boxes.length };
}
