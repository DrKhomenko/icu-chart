import { createNextDay, type Patient, type PatientDay } from '../db/db';
import { countsText, emptyCounts, neighbors, siblingsSameDate, sortDaysNewest, type DayCounts } from '../core/audit';
import { dayKeyFor, nextDayKey, ruDate } from '../core/day';
import { Sheet, useNow } from './common';

/** Список всех суток пациента: дата, день стационара и сколько в листе отметок, назначений и инфузий. */
export function DaysSheet({ patient, days, currentId, counts, locked, onOpen, onClose }: {
  patient?: Patient; days: PatientDay[]; currentId: string; counts: Record<string, DayCounts>; locked: boolean;
  onOpen: (id: string) => void; onClose: () => void;
}) {
  const now = useNow();
  const today = dayKeyFor(now);
  const list = sortDaysNewest(days, counts);
  const newest = list[0];
  const plan = nextDayKey(today);
  const canCreate = !locked && newest && newest.date < plan;
  const makeNext = async () => {
    if (!newest) return;
    let k = newest.date; while (k < today) k = nextDayKey(k);
    if (k === newest.date) k = plan; // лист текущих суток уже есть — готовим следующие заранее
    onOpen((await createNextDay(newest, k)).id); onClose();
  };
  return (
    <Sheet title={patient?.name ? `Сутки · ${patient.name}` : 'Сутки пациента'} onClose={onClose}>
      <div className="muted small" style={{ marginBottom: 10 }}>Все листы этого пациента. Числа показывают, где лежат данные. Касание открывает лист.</div>
      {list.length === 0 && <div className="empty">Листов нет</div>}
      <div className="daylist">
        {list.map(d => {
          const c = counts[d.id] ?? emptyCounts();
          const twins = siblingsSameDate(days, d);
          const cur = d.id === currentId;
          return (
            <button key={d.id} className={`dayitem ${cur ? 'on' : ''} ${c.total === 0 ? 'is-empty' : ''}`} onClick={() => { onOpen(d.id); onClose(); }}>
              <div className="row1">
                <b>{ruDate(d.date)}</b>
                {d.hospitalDay && <span className="tag">День {d.hospitalDay}</span>}
                {cur && <span className="tag st">открыт</span>}
                {twins.length > 0 && <span className="tag">ещё лист на эту дату</span>}
              </div>
              <div className="muted">{countsText(c)}</div>
            </button>
          );
        })}
      </div>
      {canCreate && <div className="actions"><button className="btn pri" onClick={() => void makeNext()}>Новые сутки</button></div>}
    </Sheet>
  );
}

/** Стрелки предыдущие / следующие и нажимаемая дата — открывает список всех суток. */
export function DayNav({ day, days, counts, onOpen, onList }: {
  day: PatientDay; days: PatientDay[]; counts: Record<string, DayCounts>;
  onOpen: (id: string) => void; onList: () => void;
}) {
  const { prev, next } = neighbors(days, day.id, counts);
  const planned = day.date > dayKeyFor(useNow());
  const twins = siblingsSameDate(days, day);
  return (
    <div>
      <div className="daynav">
        <button className="btn sec navbtn" disabled={!prev} onClick={() => prev && onOpen(prev.id)} aria-label="Предыдущие сутки">‹ {prev ? ruDate(prev.date) : 'предыдущие'}</button>
        <button className="daynav-dt" onClick={onList} aria-label="Все сутки пациента">
          <b>{ruDate(day.date)}</b>
          <span>все сутки ({days.length})</span>
        </button>
        <button className="btn sec navbtn" disabled={!next} onClick={() => next && onOpen(next.id)} aria-label="Следующие сутки">{next ? ruDate(next.date) : 'следующие'} ›</button>
      </div>
      {planned && <div className="pill amber" style={{ marginTop: 10 }}>План · с 12:00 {ruDate(day.date)}</div>}
      {twins.length > 0 && <div className="info" style={{ marginTop: 10 }}>
        На {ruDate(day.date)} есть ещё {twins.length === 1 ? 'один лист' : `листы (${twins.length})`} этого пациента
        {twins.map(t => <button key={t.id} className="link" style={{ marginLeft: 8 }} onClick={() => onOpen(t.id)}>{countsText(counts[t.id] ?? emptyCounts())}</button>)}
      </div>}
    </div>
  );
}
