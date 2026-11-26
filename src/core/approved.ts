// Утверждённый справочник клиники от 26.11.2026 (А. Хоменко), формат б: видовые диапазоны, пропофол и алфаксалон как утверждены. Цифры — как в утверждённом файле, без правок. Предыдущий файл approved-2026-11-26.json оставлен для истории.
import approved from '../reference/approved-2026-11-26-b.json';
import approvedRaw from '../reference/approved-2026-11-26-b.json?raw';
import { parseReference, type ParsedRef } from './reference';

export const APPROVED_ON = '2026-11-26';
export const APPROVED_BY = 'А. Хоменко';
export const APPROVED_VERSION = '2026-11-26-b';
export const APPROVED_TITLE = 'утверждённый справочник от 26.11.2026 (формат б)';
export const APPROVED_LOG = 'Импорт утверждённого справочника 26.11.2026 (формат б)';
export const APPROVED_FILE = 'icu-reference-approved-2026-11-26-b.json';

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
