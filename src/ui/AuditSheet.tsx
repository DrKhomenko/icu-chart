import { useLiveQuery } from 'dexie-react-hooks';
import { db, type PatientDay } from '../db/db';
import { auditHasFlags, auditReport, countsByDay, countsText, emptyCounts, sortDaysNewest } from '../core/audit';
import { ruDate } from '../core/day';
import { Sheet } from './common';

/** Неразрушающая проверка данных: числа и список суток, ничего не удаляет и не переписывает. */
export function AuditSheet({ onOpen, onClose }: { onOpen: (id: string) => void; onClose: () => void }) {
  const data = useLiveQuery(async () => {
    const [patients, days, events, rxs, infs, photos] = await Promise.all([
      db.patients.toArray(), db.days.toArray(), db.events.toArray(), db.prescriptions.toArray(), db.infEvents.toArray(), db.photos.toArray(),
    ]);
    return { patients, days, events, rxs, infs, photos };
  }, []);
  if (!data) return <Sheet title="Проверка данных" onClose={onClose}><div className="muted">Считаю…</div></Sheet>;
  const r = auditReport(data);
  const counts = countsByDay(data.days, data.events, data.rxs, data.infs);
  const byPatient = new Map<string, PatientDay[]>();
  for (const d of data.days) { const l = byPatient.get(d.patientId) ?? []; l.push(d); byPatient.set(d.patientId, l); }
  const flags = auditHasFlags(r);
  return (
    <Sheet title="Проверка данных" onClose={onClose}>
      <div className="muted small" style={{ marginBottom: 10 }}>Ничего не удаляется и не переписывается. Сирота — запись, чей лист в базе не найден.</div>
      <div className="info">
        <div>Пациентов: <b>{r.patients}</b></div>
        <div>Суток (листов): <b>{r.days}</b></div>
        <div>Отметок: <b>{r.events}</b></div>
        <div>Назначений: <b>{r.prescriptions}</b></div>
        <div>Записей инфузий: <b>{r.infEvents}</b></div>
        <div>Фото: <b>{r.photos}</b></div>
      </div>
      {flags ? <div className="info" style={{ marginTop: 10, borderLeft: '4px solid var(--amber)' }}>
        {r.orphanEvents.length + r.orphanRxs.length + r.orphanInfs.length + r.orphanPhotos.length > 0 &&
          <div>Сироты: отметок {r.orphanEvents.length}, назначений {r.orphanRxs.length}, инфузий {r.orphanInfs.length}, фото {r.orphanPhotos.length}</div>}
        {r.duplicateDays.length > 0 && <div>Два или больше листа на одну дату у одного пациента: {r.duplicateDays.length}</div>}
        {r.duplicateNames.length > 0 && <div>Одинаковая кличка у разных пациентов: {r.duplicateNames.map(x => `${x.name} (${x.patients.length})`).join(', ')}</div>}
        {r.outOfSlot.length > 0 && <div>Отметок с номером часа вне сетки 12:00–11:00: {r.outOfSlot.length} (в сетке не видны, запись на месте)</div>}
        {r.timeOutsideDay.length > 0 && <div>Отметок, у которых время не попадает в сутки своего листа: {r.timeOutsideDay.length} (в сетке всё равно видны по номеру часа)</div>}
      </div> : <div className="info" style={{ marginTop: 10 }}>Сирот, двойных листов на одну дату и двойных кличек нет.</div>}
      <div className="h" style={{ margin: '16px 0 8px' }}><span>Все сутки</span></div>
      {data.patients.map(p => {
        const days = sortDaysNewest(byPatient.get(p.id) ?? [], counts);
        if (!days.length) return null;
        return (
          <div key={p.id} style={{ marginBottom: 12 }}>
            <div className="muted small" style={{ marginBottom: 4 }}>{p.name || 'Без клички'}{p.code ? ` · ${p.code}` : ''}{p.species ? ` · ${p.species}` : ''}</div>
            <div className="daylist">
              {days.map(d => {
                const c = counts[d.id] ?? emptyCounts();
                return (
                  <button key={d.id} className={`dayitem ${c.total === 0 ? 'is-empty' : ''}`} onClick={() => { onOpen(d.id); onClose(); }}>
                    <div className="row1"><b>{ruDate(d.date)}</b>{d.hospitalDay && <span className="tag">День {d.hospitalDay}</span>}</div>
                    <div className="muted">{countsText(c)}</div>
                  </button>
                );
              })}
            </div>
          </div>
        );
      })}
    </Sheet>
  );
}
