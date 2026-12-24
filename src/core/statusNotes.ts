// Лента заметок по состоянию: события kind:'note' в таблице events (только добавление, схема сервера не меняется).
// Ошибочная заметка гасится событием status:'void' с rowId = id заметки — с двух устройств ничего не перезаписывается.
import type { MarkEvent } from '../db/db';
import { hhmm, isNightSlot } from './day';

export interface StatusNote { id: string; time: string; shift: 'день' | 'ночь'; author: string; text: string }

export function statusNotes(events: MarkEvent[]): StatusNote[] {
  const voided = new Set(events.filter(e => e.kind === 'note' && e.status === 'void').map(e => e.rowId));
  return events
    .filter(e => e.kind === 'note' && e.rowId !== 'feed' && e.status === 'done' && e.note?.trim() && !voided.has(e.id))
    .sort((a, b) => a.time.localeCompare(b.time) || a.createdAt.localeCompare(b.createdAt))
    .map(e => ({ id: e.id, time: hhmm(e.time), shift: isNightSlot(e.slot) ? 'ночь' : 'день', author: e.authorInitials, text: e.note!.trim() }));
}

export const noteLine = (n: StatusNote) => `${n.time} · ${n.shift}${n.author ? ' · ' + n.author : ''} · ${n.text}`;
