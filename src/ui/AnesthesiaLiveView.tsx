import { useEffect, useState } from 'react';
import {
  formatBp,
  formatLiveVitalsSummary,
  getAnesthesiaLiveSnapshot,
  pullAnesthesiaFeed,
  stageLabelRu,
  subscribeAnesthesiaLive,
  type AnesthesiaLiveSnapshot,
  type LiveAnesthesiaCase,
} from '../core/anesthesiaLive';
import { hhmm } from '../core/day';
import { Sheet } from './common';

const STALE_MS = 15_000;

/** Живой список активных наркозных карт (только чтение, общий кэш в памяти). */
export function useAnesthesiaLive(pollMs = 25_000): AnesthesiaLiveSnapshot & { refresh: () => void } {
  const [snap, setSnap] = useState<AnesthesiaLiveSnapshot>(() => getAnesthesiaLiveSnapshot());
  useEffect(() => {
    const off = subscribeAnesthesiaLive(() => setSnap(getAnesthesiaLiveSnapshot()));
    const kick = () => {
      if (typeof document !== 'undefined' && document.visibilityState !== 'visible') return;
      void pullAnesthesiaFeed();
    };
    const cur = getAnesthesiaLiveSnapshot();
    const lastMs = cur.lastFetchedAt ? Date.parse(cur.lastFetchedAt) : 0;
    if (!lastMs || Date.now() - lastMs > STALE_MS) kick();
    let iv: ReturnType<typeof setInterval> | undefined = document.hidden ? undefined : setInterval(kick, pollMs);
    const vis = () => {
      if (iv) clearInterval(iv);
      iv = undefined;
      if (!document.hidden) { kick(); iv = setInterval(kick, pollMs); }
    };
    document.addEventListener('visibilitychange', vis);
    return () => { off(); if (iv) clearInterval(iv); document.removeEventListener('visibilitychange', vis); };
  }, [pollMs]);
  return { ...snap, refresh: () => { void pullAnesthesiaFeed(); } };
}

export function AnesthesiaLiveBanner({ c, onView, compact }: {
  c: LiveAnesthesiaCase;
  onView: () => void;
  compact?: boolean;
}) {
  const summary = formatLiveVitalsSummary(c.latest);
  const timeStr = c.latest.at ? hhmm(c.latest.at) : '';
  return (
    <div className={'anes-live-banner' + (compact ? ' compact' : '')}>
      <div className="anes-live-info">
        <div className="anes-live-head">
          <span className="anes-live-dot" aria-hidden="true" />
          <b>В операционной · Наркоз</b>
          {c.operation && <span className="muted">· {c.operation}</span>}
          {timeStr && <span className="muted anes-live-time">{timeStr}</span>}
        </div>
        <div className="anes-live-vitals">{summary}</div>
      </div>
      <button
        className="btn sec anes-live-btn"
        type="button"
        onClick={e => { e.stopPropagation(); onView(); }}
      >
        Смотреть наркозную карту
      </button>
    </div>
  );
}

const fmtNum = (v: number | null, suf = ''): string => (v == null ? '—' : `${String(v).replace('.', ',')}${suf}`);

export function AnesthesiaLiveSheet({ caseId, initialCase, onClose }: {
  caseId: string;
  initialCase: LiveAnesthesiaCase;
  onClose: () => void;
}) {
  const { cases, lastFetchedAt, loading, refresh } = useAnesthesiaLive(25_000);
  const c = cases.find(x => x.id === caseId) ?? initialCase;
  const spLabel = c.species === 'dog' ? 'собака' : c.species === 'cat' ? 'кошка' : c.species;
  const meta = [
    spLabel,
    c.breed,
    c.weightKg ? `${c.weightKg} кг` : '',
    c.operation,
    c.anesthesiologist ? `анест. ${c.anesthesiologist}` : '',
    c.surgeon ? `хир. ${c.surgeon}` : '',
  ].filter(Boolean).join(' · ');

  return (
    <Sheet
      title={`Наркозная карта · ${c.patientName || 'пациент'}${c.number ? ` №${c.number}` : ''}`}
      onClose={onClose}
      wide
      draft={false}
      right={<span className="anes-ro-badge">Только просмотр</span>}
    >
      <div className="anes-ro-bar">
        <div className="anes-ro-meta">
          <span className="anes-live-dot" aria-hidden="true" />
          <b>{stageLabelRu(c.stage)}</b>
          {c.startedAt && <span className="muted">с {hhmm(c.startedAt)}</span>}
          {meta && <span className="muted">· {meta}</span>}
        </div>
        <div className="anes-ro-sync">
          {lastFetchedAt && <span className="muted small">обновлено {hhmm(lastFetchedAt)}</span>}
          <button className="btn sec anes-ro-refresh" type="button" onClick={refresh} disabled={loading}>
            {loading ? 'Обновление…' : 'Обновить'}
          </button>
        </div>
      </div>

      <div className="anes-ro-tiles">
        <div className="anes-ro-tile">
          <span>ЧСС</span>
          <b>{fmtNum(c.latest.hr)}</b>
          <small>уд/мин</small>
        </div>
        <div className="anes-ro-tile">
          <span>SpO₂</span>
          <b>{fmtNum(c.latest.spo2, '%')}</b>
          <small>сатурация</small>
        </div>
        <div className="anes-ro-tile">
          <span>EtCO₂</span>
          <b>{fmtNum(c.latest.etco2)}</b>
          <small>мм рт.ст.</small>
        </div>
        <div className="anes-ro-tile">
          <span>АД</span>
          <b>{formatBp(c.latest)}</b>
          <small>{c.latest.at ? `замер ${hhmm(c.latest.at)}` : 'мм рт.ст.'}</small>
        </div>
        {c.latest.rr != null && (
          <div className="anes-ro-tile">
            <span>ЧДД</span>
            <b>{fmtNum(c.latest.rr)}</b>
            <small>вд/мин</small>
          </div>
        )}
        {c.latest.tempC != null && (
          <div className="anes-ro-tile">
            <span>T°</span>
            <b>{fmtNum(c.latest.tempC, '°')}</b>
            <small>°C</small>
          </div>
        )}
      </div>

      <div className="h" style={{ marginTop: 18 }}><span>Мониторинг ({c.vitals.length})</span></div>
      {c.vitals.length === 0 ? (
        <div className="muted small" style={{ padding: '6px 4px' }}>Замеров мониторинга пока нет.</div>
      ) : (
        <div className="anes-ro-table-wrap">
          <table className="anes-ro-table">
            <thead>
              <tr>
                <th>Время</th><th>ЧСС</th><th>SpO₂</th><th>EtCO₂</th><th>АД (САД)</th><th>ЧДД</th><th>T°</th>
              </tr>
            </thead>
            <tbody>
              {c.vitals.map(v => (
                <tr key={v.id}>
                  <td><b>{hhmm(v.at)}</b></td>
                  <td>{fmtNum(v.hr)}</td>
                  <td>{fmtNum(v.spo2, '%')}</td>
                  <td>{fmtNum(v.etco2)}</td>
                  <td>{formatBp(v)}</td>
                  <td>{fmtNum(v.rr)}</td>
                  <td>{fmtNum(v.tempC)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <div className="h" style={{ marginTop: 18 }}><span>Препараты и инфузии ({c.drugs.length})</span></div>
      {c.drugs.length === 0 ? (
        <div className="muted small" style={{ padding: '6px 4px' }}>Введений пока нет.</div>
      ) : (
        <div className="anes-ro-list">
          {c.drugs.map(d => (
            <div key={d.id} className="anes-ro-item">
              <b>{hhmm(d.at)}</b>
              <span>{d.name}</span>
              {d.dose && <span className="muted">{d.dose}</span>}
              {d.route && <span className="muted">{d.route}</span>}
              {d.phase && <span className="tag">{d.phase}</span>}
              {d.by && <span className="muted">{d.by}</span>}
              {d.note && <span className="muted">· {d.note}</span>}
            </div>
          ))}
        </div>
      )}

      {c.events.length > 0 && (
        <>
          <div className="h" style={{ marginTop: 18 }}><span>События ({c.events.length})</span></div>
          <div className="anes-ro-list">
            {c.events.map(ev => (
              <div key={ev.id} className="anes-ro-item">
                <b>{hhmm(ev.at)}</b>
                <span>{ev.text}</span>
              </div>
            ))}
          </div>
        </>
      )}

      <div className="muted small" style={{ marginTop: 16 }}>
        Режим просмотра: правки доступны только в приложении «Наркозная карта».
      </div>
    </Sheet>
  );
}
