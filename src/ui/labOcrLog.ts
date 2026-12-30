import { useEffect, useRef } from 'react';
import { db, deviceId, getCurrentInitials, nowIso, uuid, type PatientDay } from '../db/db';
import { cleanOcrText, describeOcr, diffOcr, ocrCleanValue, savedOcrValues, type LabOcrLog, type OcrPerson, type OcrValue } from '../core/labOcrLog';
import type { LabFieldDef, LabKind } from '../core/labCatalog';
import type { LabPanel } from '../core/lab';
import { errorText } from './errorText';

export const OCR_LOG_ENTITY = 'распознавание анализов';
export let ocrLogFailed = false;

interface Attempt {
  log: LabOcrLog;
  raw: OcrValue[];
  person: Promise<OcrPerson | undefined>;
  queue: Promise<void>;
}
const finished = (a: Attempt) => a.log.status === 'saved' || a.log.status === 'cancelled';

export function useLabOcrLog(day: PatientDay) {
  const attempts = useRef<Attempt[]>([]);
  const sources = useRef<Record<string, string>>({});

  const safe = (fn: () => void) => {
    try { fn(); } catch (e) { ocrLogFailed = true; console.warn('Журнал распознавания анализов не записан', e instanceof Error ? e.name : ''); }
  };

  const persist = (a: Attempt) => safe(() => {
    const snapshot: LabOcrLog = JSON.parse(JSON.stringify(a.log));
    a.queue = a.queue.then(async () => {
      try {
        let p: OcrPerson | undefined;
        try { p = await a.person; } catch { /* без карты всё равно маскируем неизвестные слова */ }
        const log: LabOcrLog = {
          ...snapshot,
          recognized: snapshot.recognized.map(v => ocrCleanValue(v, p)),
          unparsed: snapshot.unparsed.map(v => cleanOcrText(v, p)),
          discarded: snapshot.discarded.map(v => cleanOcrText(v, p)),
          changes: snapshot.changes.map(c => ({ ...c, before: cleanOcrText(c.before, p), after: cleanOcrText(c.after, p) })),
          ...(snapshot.error ? { error: cleanOcrText(snapshot.error, p, true) } : {}),
        };
        log.code = p?.code ?? '';
        // Внешний patientDayId пуст, чтобы служебная запись не попадала в журнал правок суток.
        await db.transaction('rw', db.edits, async () => {
          const prev = await db.edits.get(log.attemptId);
          const row = {
            entity: OCR_LOG_ENTITY, entityId: log.patientDayId, patientDayId: '',
            field: 'распознавание', oldValue: '', newValue: log.status, authorInitials: log.initials,
            at: log.at, deviceId: deviceId(), labOcr: log,
          };
          if (prev) await db.edits.update(log.attemptId, row);
          else await db.edits.add({ id: log.attemptId, ...row });
        });
      } catch (e) {
        ocrLogFailed = true;
        console.warn('Журнал распознавания анализов не записан', e instanceof Error ? e.name : '');
      }
    });
  });

  const cancelAll = () => safe(() => {
    for (const a of attempts.current) {
      if (finished(a)) continue;
      a.log.status = 'cancelled';
      a.log.initials ||= getCurrentInitials();
      persist(a);
    }
    attempts.current = [];
    sources.current = {};
  });

  useEffect(() => () => cancelAll(), []);

  return {
    start(kind: LabKind): Attempt | undefined {
      let result: Attempt | undefined;
      safe(() => {
        let person: Promise<OcrPerson | undefined>;
        try { person = db.patients.get(day.patientId).then(p => p); } catch { person = Promise.resolve(undefined); }
        person.catch(() => {});
        const a: Attempt = {
          log: {
            attemptId: uuid(), at: nowIso(), initials: getCurrentInitials(), patientDayId: day.id, code: '',
            kind, analyzer: '', recognized: [], recognizedCount: 0, unparsed: [], discarded: [], changes: [], status: 'recognizing',
          },
          raw: [], person, queue: Promise.resolve(),
        };
        attempts.current.push(a);
        result = a;
        persist(a);
      });
      return result;
    },
    result(a: Attempt | undefined, text: string, fields: readonly LabFieldDef[]) {
      safe(() => {
        if (!a || finished(a)) return;
        const d = describeOcr(text, fields);
        Object.assign(a.log, d);
        a.raw = d.recognized;
        a.log.status = 'review';
        if (!d.recognized.length) a.log.error = 'Показатели для этого бланка не найдены.';
        for (const v of d.recognized) sources.current[v.code] = a.log.attemptId;
        persist(a);
      });
    },
    fail(a: Attempt | undefined, e: unknown) {
      safe(() => {
        if (!a) return;
        a.log.error = errorText(e);
        if (a.log.status === 'recognizing') a.log.status = 'review';
        persist(a);
      });
    },
    /** Только связывает сохранённую панель с попыткой; ошибка не должна мешать сохранению анализа. */
    attach(panel: LabPanel) {
      safe(() => {
        const ready = attempts.current.filter(a => a.log.status === 'review');
        if (!ready.length) return;
        const primary = [...ready].reverse().find(a => a.raw.length > 0) ?? ready[ready.length - 1];
        panel.attemptId = primary.log.attemptId;
        if (ready.length > 1) panel.attemptIds = ready.map(a => a.log.attemptId);
      });
    },
    saved(panel: LabPanel) {
      safe(() => {
        const all = attempts.current;
        const ready = all.filter(a => a.log.status === 'review');
        attempts.current = [];
        const primary = ready.find(a => a.log.attemptId === panel.attemptId);
        const saved = savedOcrValues(panel.items);
        for (const a of all) {
          if (a.log.status === 'recognizing') { a.log.status = 'cancelled'; persist(a); continue; }
          if (finished(a)) continue;
          const id = a.log.attemptId;
          // Несколько снимков в одной форме: каждой попытке — её поля, новые ручные поля — последней.
          const own = ready.length === 1 ? saved : saved.filter(v =>
            a.raw.some(r => r.code === v.code) ||
            sources.current[v.code] === id ||
            (!sources.current[v.code] && a === primary));
          a.log.changes = diffOcr(a.raw, own);
          const lost = a.log.changes.filter(c => c.type !== 'added').length;
          a.log.accepted = a.raw.length - lost;
          a.log.status = 'saved';
          a.log.initials = panel.confirmedBy || a.log.initials;
          persist(a);
        }
        sources.current = {};
      });
    },
    cancelAll,
  };
}
