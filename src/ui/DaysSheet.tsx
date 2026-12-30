import { useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { archiveDuplicateDay, createNextDay, db, type Patient, type PatientDay } from '../db/db';
import { countsText, emptyCounts, neighbors, siblingsSameDate, sortDaysNewest, type DayCounts } from '../core/audit';
import { countDayRecords } from '../core/duplicates';
import { plural } from '../core/compute';
import { dayDisplayStart, dayKeyFor, nextDayKey, ruDate } from '../core/day';
import { InitialsPicker, Sheet, useInitials, useNow, useSaveGuard } from './common';

/** Список всех суток пациента: дата, день стационара и сколько в листе отметок, назначений и инфузий. */
export function DaysSheet({ patient, days, currentId, counts, locked, onOpen, onClose }: {
  patient?: Patient; days: PatientDay[]; currentId: string; counts: Record<string, DayCounts>; locked: boolean;
  onOpen: (id: string) => void; onClose: () => void;
}) {
  const [saving, guard] = useSaveGuard();
  const now = useNow();
  const [me] = useInitials();
  const [dupDayId, setDupDayId] = useState<string | null>(null);
  const [dupStep, setDupStep] = useState<0 | 1 | 2>(0);
  const [dupBusy, setDupBusy] = useState(false);
  const [dupErr, setDupErr] = useState('');
  const liveDays = days.filter(d => !d.archivedAt);
  const patientId = patient?.id ?? liveDays[0]?.patientId ?? '';
  const recCounts = useLiveQuery(async () => {
    if (!patientId || liveDays.length === 0) return {} as Record<string, number>;
    const [evs, rxs, infs, phs] = await Promise.all([
      db.events.toArray(),
      db.prescriptions.toArray(),
      db.infEvents.where('patientId').equals(patientId).toArray(),
      db.photos.where('patientId').equals(patientId).toArray(),
    ]);
    const data = { events: evs, prescriptions: rxs, infEvents: infs, photos: phs };
    return Object.fromEntries(liveDays.map(d => [d.id, countDayRecords(d.id, data)]));
  }, [patientId, liveDays.map(d => d.id).join(',')]) ?? {};

  const today = dayKeyFor(now);
  const list = sortDaysNewest(liveDays, counts);
  const newest = list[0];
  const plan = nextDayKey(today);
  const canCreate = !locked && newest && newest.date < plan;
  const dupTarget = dupDayId ? list.find(d => d.id === dupDayId) ?? null : null;
  const dupRecs = dupTarget ? (recCounts[dupTarget.id] ?? (counts[dupTarget.id]?.total ?? 0)) : 0;

  const makeNext = async () => {
    if (!newest) return;
    let k = newest.date; while (k < today) k = nextDayKey(k);
    if (k === newest.date) k = plan; // лист текущих суток уже есть — готовим следующие заранее
    onOpen((await createNextDay(newest, k)).id); onClose();
  };

  const archiveSelected = async (why: string) => {
    if (!dupTarget || dupBusy) return;
    setDupBusy(true);
    setDupErr('');
    try {
      await archiveDuplicateDay(dupTarget.id, me, why);
      const fallback = list.find(d => d.id !== dupTarget.id);
      setDupDayId(null);
      setDupStep(0);
      if (dupTarget.id === currentId && fallback) onOpen(fallback.id);
    } catch (x) {
      setDupErr((x as Error).message);
    } finally {
      setDupBusy(false);
    }
  };

  return (
    <Sheet title={patient?.name ? `Сутки · ${patient.name}` : 'Сутки пациента'} onClose={onClose}>
      <div className="muted small" style={{ marginBottom: 10 }}>Все листы этого пациента. Числа показывают, где лежат данные. Касание открывает лист.</div>
      {list.length === 0 && <div className="empty">Листов нет</div>}
      <div className="daylist">
        {list.map(d => {
          const c = counts[d.id] ?? emptyCounts();
          const twins = siblingsSameDate(liveDays, d);
          const cur = d.id === currentId;
          const picked = dupDayId === d.id;
          return (
            <div key={d.id} className="dayitem-wrap">
              <button className={`dayitem ${cur ? 'on' : ''} ${c.total === 0 ? 'is-empty' : ''}`} onClick={() => { onOpen(d.id); onClose(); }}>
                <div className="row1">
                  <b>{ruDate(d.date)}</b>
                  {d.hospitalDay && <span className="tag">День {d.hospitalDay}</span>}
                  {cur && <span className="tag st">открыт</span>}
                  {twins.length > 0 && <span className="tag">ещё лист на эту дату</span>}
                </div>
                <div className="muted">{countsText(c)}</div>
              </button>
              {list.length > 1 && (
                <button
                  type="button"
                  className={`dayitem-dup ${picked ? 'on' : ''}`}
                  aria-label={`Убрать дубль за ${ruDate(d.date)}`}
                  onClick={() => { setDupDayId(picked ? null : d.id); setDupStep(0); setDupErr(''); }}
                >
                  Дубль
                </button>
              )}
            </div>
          );
        })}
      </div>
      {dupTarget && (
        <div className="dup-note" style={{ marginTop: 12 }}>
          <div style={{ marginBottom: 6 }}><b>Лист за {ruDate(dupTarget.date)}</b>{dupTarget.hospitalDay ? ` · День ${dupTarget.hospitalDay}` : ''}</div>
          {!me && <div style={{ marginBottom: 8 }}><div className="muted small" style={{ marginBottom: 6 }}>Сначала выберите, кто отмечает:</div><InitialsPicker compact /></div>}
          {dupRecs === 0 ? (
            <>
              <div>В этом листе 0 записей. Скрыть его как пустой дубль на всех устройствах?</div>
              {dupErr && <div className="muted small" style={{ marginTop: 6 }}>{dupErr}</div>}
              <div className="actions" style={{ marginTop: 10 }}>
                <button type="button" className="btn pri" disabled={!me || dupBusy} onClick={() => void archiveSelected('пустой дубль суток')}>{dupBusy ? 'Скрываю…' : 'Удалить пустой дубль'}</button>
                <button type="button" className="btn sec" disabled={dupBusy} onClick={() => { setDupDayId(null); setDupStep(0); }}>Отмена</button>
              </div>
            </>
          ) : (
            <>
              <div>В листе уже есть <b>{dupRecs} {plural(dupRecs, 'запись', 'записи', 'записей')}</b> — как пустой дубль удалить нельзя, чтобы не потерять отметки.</div>
              <div style={{ marginTop: 8, display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
                <button type="button" className="btn sec" disabled>Удалить пустой дубль</button>
                {dupStep === 0 && (
                  <button type="button" className="link" onClick={() => setDupStep(1)}>
                    Скрыть как дубль ({dupRecs} {plural(dupRecs, 'запись останется', 'записи останутся', 'записей останутся')} в архиве)
                  </button>
                )}
              </div>
              {dupStep === 1 && (
                <div className="actions" style={{ marginTop: 10 }}>
                  <button type="button" className="btn sec" onClick={() => setDupStep(2)}>Да, скрыть этот лист — продолжить</button>
                  <button type="button" className="btn sec" onClick={() => setDupStep(0)}>Отмена</button>
                </div>
              )}
              {dupStep === 2 && (
                <>
                  <div className="muted small" style={{ marginTop: 8 }}>Подтвердите скрытие листа за {ruDate(dupTarget.date)} ({me || 'выберите инициалы'}). Записи останутся в архиве.</div>
                  {dupErr && <div className="muted small" style={{ marginTop: 6 }}>{dupErr}</div>}
                  <div className="actions" style={{ marginTop: 10 }}>
                    <button type="button" className="btn pri" disabled={!me || dupBusy} onClick={() => void archiveSelected('дубль суток (с записями в архиве)')}>{dupBusy ? 'Скрываю…' : 'Подтвердить скрытие дубля'}</button>
                    <button type="button" className="btn sec" disabled={dupBusy} onClick={() => setDupStep(0)}>Отмена</button>
                  </div>
                </>
              )}
            </>
          )}
        </div>
      )}
      {canCreate && <div className="actions"><button className="btn pri" disabled={saving} onClick={guard(async () => { await makeNext(); })}>Новые сутки</button></div>}
    </Sheet>
  );
}

/** Стрелки предыдущие / следующие и нажимаемая дата — открывает список всех суток. */
export function DayNav({ day, days, counts, onOpen, onList }: {
  day: PatientDay; days: PatientDay[]; counts: Record<string, DayCounts>;
  onOpen: (id: string) => void; onList: () => void;
}) {
  const liveDays = days.filter(d => !d.archivedAt);
  const { prev, next } = neighbors(liveDays, day.id, counts);
  const planned = day.date > dayKeyFor(useNow());
  const twins = siblingsSameDate(liveDays, day);
  return (
    <div>
      <div className="daynav">
        <button className="btn sec navbtn" disabled={!prev} onClick={() => prev && onOpen(prev.id)} aria-label="Предыдущие сутки">‹ {prev ? ruDate(prev.date) : 'предыдущие'}</button>
        <button className="daynav-dt" onClick={onList} aria-label="Все сутки пациента">
          <b>{(() => { const st = dayDisplayStart(day.date, day.startSlot); return st ? `${ruDate(st.date)} · с ${String(st.hour).padStart(2, '0')}:00` : ruDate(day.date); })()}</b>
          <span>все сутки ({liveDays.length})</span>
        </button>
        <button className="btn sec navbtn" disabled={!next} onClick={() => next && onOpen(next.id)} aria-label="Следующие сутки">{next ? ruDate(next.date) : 'следующие'} ›</button>
      </div>
      {planned && <div className="planbar">План на следующие сутки ({ruDate(day.date)} с 12:00) — можно редактировать назначения заранее</div>}
      {twins.length > 0 && <button className="twins" onClick={onList}>На {ruDate(day.date)} есть ещё лист ({twins.map(t => countsText(counts[t.id] ?? emptyCounts())).join(', ')}) — открыть список суток</button>}
    </div>
  );
}
