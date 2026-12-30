import { useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { db, saveNorms } from '../db/db';
import { diffNorms, emptyNorms, NORM_GROUPS, NORM_PARAMS, validateNorms, type NormGroup, type NormsData } from '../core/norms';
import { hhmm, ruDate, ymd } from '../core/day';
import { Field, InitialsPicker, Sheet, useInitials } from './common';

export function NormsSheet({ onClose }: { onClose: () => void }) {
  const [me] = useInitials();
  const sets = useLiveQuery(() => db.normSets.orderBy('version').reverse().toArray(), []);
  if (!sets) return null;
  return <NormsEditor sets={sets} me={me} onClose={onClose} />;
}

function NormsEditor({ sets, me, onClose }: { sets: import('../core/norms').NormSet[]; me: string; onClose: () => void }) {
  const cur = sets[0];
  const base: NormsData = cur?.data ?? emptyNorms();
  const [d, setD] = useState<NormsData>(() => JSON.parse(JSON.stringify(base)));
  const [g, setG] = useState<NormGroup>('dog');
  const [err, setErr] = useState('');
  const [hist, setHist] = useState(false);
  const changes = diffNorms(base, d);
  const gn = d[g];
  const setLimit = (k: string, side: 'min' | 'max', v: string) => { setD({ ...d, [g]: { ...gn, limits: { ...gn.limits, [k]: { ...gn.limits[k], [side]: v.replace(/[^\d.,]/g, '') } } } }); setErr(''); };
  const setMeta = (k: 'source' | 'approvedOn', v: string) => setD({ ...d, [g]: { ...gn, [k]: v } });
  const save = async () => {
    const e = validateNorms(d); if (e) { setErr(e); return; }
    await saveNorms(d, me); onClose();
  };
  const filled = (id: NormGroup) => NORM_PARAMS.some(p => d[id].limits[p.key].min.trim() || d[id].limits[p.key].max.trim());
  return (
    <Sheet title="Нормы" onClose={onClose}>
      <div className="info" style={{ marginBottom: 12 }}>
        {cur ? <>Версия <b>{cur.version}</b> от {ruDate(ymd(new Date(cur.createdAt)))} {hhmm(cur.createdAt)} · {cur.authorInitials}</> : 'Справочник пуст: цифры вносит клиника. Пока граница не заполнена, подсветки нет.'}
        <div className="muted small">Каждая правка сохраняется новой версией. Отметки в картах хранят версию, по которой посчитаны, и после правки не меняются.</div>
      </div>
      {!me && <div style={{ marginBottom: 12 }}><div className="err" style={{ marginBottom: 8 }}>Сначала выберите, кто вносит</div><InitialsPicker compact /></div>}
      <div className="seg">{NORM_GROUPS.map(x => <button key={x.id} className={g === x.id ? 'on' : ''} onClick={() => setG(x.id)}>{x.label}{filled(x.id) ? ' •' : ''}</button>)}</div>
      <div className="qe" style={{ marginTop: 12 }}>
        {NORM_PARAMS.map(p => (
          <div className="qrow" key={p.key}><div className="ql">{p.label}<small>{p.unit}</small></div>
            <div className="fields">
              <Field label="от" value={gn.limits[p.key].min} inputMode="decimal" onChange={v => setLimit(p.key, 'min', v)} />
              <Field label="до" value={gn.limits[p.key].max} inputMode="decimal" onChange={v => setLimit(p.key, 'max', v)} />
            </div></div>
        ))}
        <div className="fields">
          <Field label={`Источник (${NORM_GROUPS.find(x => x.id === g)!.label.toLowerCase()})`} value={gn.source} onChange={v => setMeta('source', v)} wide />
          <Field label="Дата утверждения" type="date" value={gn.approvedOn} onChange={v => setMeta('approvedOn', v)} wide />
        </div>
      </div>
      <div className="muted small" style={{ marginTop: 10 }}>Пустая граница не проверяется. Значение за границей показывается коричневым с ↑ или ↓; просроченные назначения отмечаются тёмно-синим с «⏱», тяжесть пациента не меняется.</div>
      {err && <div className="err">{err}</div>}
      {sets.length > 0 && <div style={{ marginTop: 8 }}><button className="link" onClick={() => setHist(!hist)}>{hist ? 'Скрыть версии' : `Версии (${sets.length})`}</button>
        {hist && <div className="log">{sets.map(s => <div key={s.id}><b>v{s.version}</b> · {ruDate(ymd(new Date(s.createdAt)))} {hhmm(s.createdAt)} · {s.authorInitials}</div>)}</div>}</div>}
      <div className="actions"><button className="btn pri" disabled={!me || changes.length === 0} onClick={save}>{changes.length ? `Сохранить как версию ${(cur?.version ?? 0) + 1}` : 'Нет изменений'}</button></div>
    </Sheet>
  );
}
