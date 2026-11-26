// Утверждённый справочник клиники от 26.11.2026 (А. Хоменко). Цифры — как в утверждённом файле, без правок.
import approved from '../reference/approved-2026-11-26.json';
import { parseReference, type ParsedRef } from './reference';

export const APPROVED_ON = '2026-11-26';
export const APPROVED_BY = 'А. Хоменко';
export const APPROVED_TITLE = 'утверждённый справочник от 26.11.2026';
export const APPROVED_LOG = 'Импорт утверждённого справочника 26.11.2026';
export const APPROVED_FILE = 'icu-reference-approved-2026-11-26.json';

export function approvedText(): string {
  return JSON.stringify(approved, null, 2);
}
export function parseApproved(): ParsedRef {
  const r = parseReference(JSON.stringify(approved));
  if (!r.ok || !r.data) throw new Error(r.errors.join('; ') || 'утверждённый файл не читается');
  return r.data;
}
