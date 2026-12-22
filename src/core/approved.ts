// Утверждённый справочник клиники ОРИТ v2 от 22.12.2026 (А. Хоменко): 137 препаратов (ядро ОРИТ по E-note + синонимы + разрешённые пути + режимы дозирования). Предыдущие файлы оставлены для истории.
import approved from '../reference/approved-2026-12-22-v2.json';
import approvedRaw from '../reference/approved-2026-12-22-v2.json?raw';
import { parseReference, type ParsedRef } from './reference';

export const APPROVED_ON = '2026-12-22';
export const APPROVED_BY = 'А. Хоменко';
export const APPROVED_VERSION = '2026-12-22-v2';
export const APPROVED_TITLE = 'утверждённый справочник ОРИТ v2 от 22.12.2026 (137 препаратов)';
export const APPROVED_LOG = 'Импорт утверждённого справочника ОРИТ v2 от 22.12.2026';
export const APPROVED_FILE = 'icu-reference-approved-2026-12-22-v2.json';

/** Точный текст встроенного файла (для скачивания и сверки). */
export function approvedText(): string {
  return approvedRaw;
}
export function parseApproved(): ParsedRef {
  const r = parseReference(approvedRaw);
  if (!r.ok || !r.data) throw new Error(r.errors.join('; ') || 'утверждённый файл не читается');
  return r.data;
}
export { approved };
