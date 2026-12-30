// Быстрые записи «Боль» (шкала + балл) и «Катетер» (постановка / замена / снятие).
import { useMemo, useState } from 'react';
import { addEvent, uuid, type PatientDay } from '../db/db';
import { clinicAt, clinicClock, dayStart, slotIndexOf, slotStart } from '../core/day';
import { fromLocalInput } from '../core/timeinput';
import { painScalesFor } from '../core/scales';
import { painScoreError, painShort, quickPainAssessment, painScoreText } from '../core/pain';
import { activeCatheters, CATH_SITES, catheterError, catheterLine, normSize, type CathSide, type CatheterView } from '../core/catheter';
import { Field, Sheet, useInitials, useSaveGuard } from './common';
import { MeLine, NeedInitials } from './sheets';

const p2 = (n: number) => String(n).padStart(2, '0');
const hm = (d: Date) => p2(clinicClock(d).getHours()) + ':' + p2(clinicClock(d).getMinutes());
const localDT = (d: Date) => clinicClock(d).getFullYear() + '-' + p2(clinicClock(d).getMonth() + 1) + '-' + p2(clinicClock(d).getDate()) + 'T' + hm(d);
/** «ЧЧ:ММ» внутри суток листа (12:00 → 11:59 следующего дня). */
export function timeInDay(dayKey: string, t: string): Date | null {
  const m = t.trim().match(/^(\d{1,2})[:.]?(\d{2})$/); if (!m) return null;
  const h = +m[1], mi = +m[2]; if (h > 23 || mi > 59) return null;
  return clinicAt(dayKey, h < 12 ? 1 : 0, h, mi);
}

export function PainQuickSheet({ day, species, slot, now, onClose, onDetailed }: { day: PatientDay; species?: string; slot?: number; now: Date; onClose: () => void; onDetailed: (scaleId: string) => void }) {
  const [saving, guard] = useSaveGuard();
  const [me] = useInitials();
  const scales = useMemo(() => { const s = painScalesFor(species); return s.length ? s : painScalesFor(undefined); }, [species]);
  const [scaleId, setScaleId] = useState(scales[0]?.id ?? '');
  const scale = scales.find(s => s.id === scaleId);
  const nowSlot = slotIndexOf(day.date, now);
  const [time, setTime] = useState(() => hm(slot != null && slot !== nowSlot ? slotStart(day.date, slot) : now));
  const [score, setScore] = useState('');
  const err = painScoreError(scale, score);
  const at = timeInDay(day.date, time);
  const save = async () => {
    if (err || !scale || !at || !me) return;
    const total = Number(score);
    const a = quickPainAssessment(scale, total);
    await addEvent({ patientDayId: day.id, kind: 'scale', rowId: scale.id, slot: slotIndexOf(day.date, at) ?? 0, time: at.toISOString(), value: painScoreText(scale.id, total, scale.totalMax), status: 'done', authorInitials: me, scale: a });
    onClose();
  };
  const range = scale ? Array.from({ length: scale.totalMax - scale.totalMin + 1 }, (_, i) => scale.totalMin + i) : [];
  return (
    <Sheet title="Боль" onClose={onClose}>
      <NeedInitials />
      <div className="seg" style={{ marginBottom: 12, flexWrap: 'wrap' }}>
        {scales.map(s => <button key={s.id} className={s.id === scaleId ? 'on' : ''} onClick={() => { setScaleId(s.id); setScore(''); }}>{painShort(s.id)} {s.totalMin}–{s.totalMax}<span className="muted small"> · {s.species.includes('cat') && !s.species.includes('dog') ? 'кошки' : s.species.includes('dog') && !s.species.includes('cat') ? 'собаки' : ''}</span></button>)}
      </div>
      {scale && <div className="muted small" style={{ marginBottom: 8 }}>{scale.name_ru}</div>}
      <div className="painscores">{range.map(n => <button key={n} type="button" className={'btn ' + (score === String(n) ? 'pri' : 'sec')} onClick={() => setScore(String(n))}>{n}</button>)}</div>
      <div className="fields" style={{ marginTop: 12 }}>
        <Field label="Время, ЧЧ:ММ" value={time} inputMode="numeric" onChange={setTime} />
        <Field label={'Балл' + (scale ? ' (' + scale.totalMin + '–' + scale.totalMax + ')' : '')} value={score} inputMode="numeric" className="big" onChange={setScore} />
      </div>
      {score && err && <div className="err">{err}</div>}
      {!at && <div className="err">Время в формате ЧЧ:ММ</div>}
      {scale && <div className="w" style={{ marginTop: 8 }}><button type="button" className="link" onClick={() => onDetailed(scale.id)}>Оценить по пунктам шкалы</button></div>}
      <MeLine />
      <div className="actions"><button className="btn pri" disabled={!me || !!err || !at || saving} onClick={guard(save)}>{scale && !err ? 'Записать ' + painScoreText(scale.id, Number(score), scale.totalMax) : 'Записать'}</button></div>
    </Sheet>
  );
}

export function CatheterSheet({ day, catheters, now, onClose }: { day: PatientDay; catheters: CatheterView[]; now: Date; onClose: () => void }) {
  const [saving, guard] = useSaveGuard();
  const [me] = useInitials();
  const active = activeCatheters(catheters, now);
  const [mode, setMode] = useState<'new' | 'replace'>(active.length ? 'replace' : 'new');
  const [replaceId, setReplaceId] = useState(active[0]?.id ?? '');
  const [f, setF] = useState({ at: localDT(now), size: '', site: '', siteOther: '', side: '' as CathSide, by: me });
  const [tried, setTried] = useState(false);
  const err = catheterError(f);
  const save = async () => {
    setTried(true);
    if (err || !me) return;
    const at = (fromLocalInput(f.at) ?? new Date(NaN)); const iso = at.toISOString(); const slot = slotIndexOf(day.date, at) ?? -1;
    if (mode === 'replace' && replaceId) await addEvent({ patientDayId: day.id, kind: 'catheter', rowId: replaceId, slot, time: iso, value: 'катетер снят: замена', status: 'done', authorInitials: me, catheter: { op: 'remove', reason: 'замена', by: f.by.trim() } });
    const size = normSize(f.size);
    await addEvent({ patientDayId: day.id, kind: 'catheter', rowId: uuid(), slot, time: iso, value: 'катетер ' + size + 'G', status: 'done', authorInitials: me,
      catheter: { op: 'place', mode, size, site: f.site, siteOther: f.site === 'other' ? f.siteOther.trim() : '', side: f.side, by: f.by.trim() } });
    onClose();
  };
  return (
    <Sheet title="Катетер" onClose={onClose}>
      <NeedInitials />
      <div className="seg" style={{ marginBottom: 12 }}>
        <button className={mode === 'new' ? 'on' : ''} onClick={() => setMode('new')}>Новый</button>
        <button className={mode === 'replace' ? 'on' : ''} disabled={!active.length} onClick={() => setMode('replace')}>Замена</button>
      </div>
      {mode === 'replace' && active.length > 0 && <div className="info" style={{ marginBottom: 10 }}>
        <div className="small muted" style={{ marginBottom: 6 }}>Будет отмечен снятым (причина «замена»):</div>
        {active.map(c => <label key={c.id} style={{ display: 'flex', gap: 8, alignItems: 'center', minHeight: 44 }}><input type="radio" style={{ width: 'auto' }} checked={replaceId === c.id} onChange={() => setReplaceId(c.id)} />{catheterLine(c, now)}</label>)}
      </div>}
      <div className="fields">
        <div className="field"><label>Дата и время постановки</label><input type="datetime-local" value={f.at} onChange={e => setF({ ...f, at: e.target.value })} /></div>
        <Field label="Размер, G" value={f.size} inputMode="numeric" className="big" onChange={v => setF({ ...f, size: v })} />
        <div className="field w"><label>Вена</label><div className="seg" style={{ marginTop: 4, flexWrap: 'wrap' }}>{CATH_SITES.map(s => <button key={s.id} className={f.site === s.id ? 'on' : ''} onClick={() => setF({ ...f, site: s.id })}>{s.full}</button>)}</div></div>
        {f.site === 'other' && <Field label="Место" value={f.siteOther} onChange={v => setF({ ...f, siteOther: v })} wide />}
        <div className="field"><label>Сторона</label><div className="seg" style={{ marginTop: 4 }}>{([['L', 'Левая'], ['R', 'Правая']] as const).map(([k, l]) => <button key={k} className={f.side === k ? 'on' : ''} onClick={() => setF({ ...f, side: f.side === k ? '' : k })}>{l}</button>)}</div></div>
        <Field label="Кто ставил" value={f.by} onChange={v => setF({ ...f, by: v })} />
      </div>
      {tried && err && <div className="err">{err}</div>}
      <MeLine />
      <div className="actions"><button className="btn pri" disabled={!me || saving} onClick={guard(save)}>Записать катетер</button></div>
    </Sheet>
  );
}

export function CatheterRemoveSheet({ day, cath, now, onClose }: { day: PatientDay; cath: CatheterView; now: Date; onClose: () => void }) {
  const [saving, guard] = useSaveGuard();
  const [me] = useInitials();
  const [at, setAt] = useState(localDT(now));
  const [reason, setReason] = useState('');
  const [by, setBy] = useState(me);
  const ok = !!me && !!reason.trim() && !isNaN(+(fromLocalInput(at) ?? new Date(NaN))) && (fromLocalInput(at) ?? new Date(NaN)) >= new Date(cath.placedAt);
  const save = async () => {
    if (!ok) return;
    const d = (fromLocalInput(at) ?? new Date(NaN));
    await addEvent({ patientDayId: day.id, kind: 'catheter', rowId: cath.id, slot: slotIndexOf(day.date, d) ?? -1, time: d.toISOString(), value: 'катетер снят: ' + reason.trim(), status: 'done', authorInitials: me, catheter: { op: 'remove', reason: reason.trim(), by: by.trim() } });
    onClose();
  };
  return (
    <Sheet title="Снять катетер" onClose={onClose}>
      <NeedInitials />
      <div className="info" style={{ marginBottom: 10 }}>{catheterLine(cath, now)}</div>
      <div className="fields">
        <div className="field"><label>Дата и время снятия</label><input type="datetime-local" value={at} onChange={e => setAt(e.target.value)} /></div>
        <Field label="Кто снял" value={by} onChange={setBy} />
        <Field label="Причина (обязательно)" value={reason} onChange={setReason} wide autoFocus />
      </div>
      {!isNaN(+(fromLocalInput(at) ?? new Date(NaN))) && (fromLocalInput(at) ?? new Date(NaN)) < new Date(cath.placedAt) && <div className="err">Снятие раньше постановки</div>}
      <MeLine />
      <div className="actions"><button className="btn pri" disabled={!ok || saving} onClick={guard(save)}>Отметить снятие</button></div>
    </Sheet>
  );
}

export function CatheterCard({ catheters, now, locked, onNew, onRemove }: { catheters: CatheterView[]; now: Date; locked: boolean; onNew: () => void; onRemove: (c: CatheterView) => void }) {
  return (
    <>
      <div className="h"><span>Катетеры</span>{!locked && <button className="link" onClick={onNew}>+ Катетер</button>}</div>
      <div className="card cathcard">
        {catheters.length === 0 ? <span className="muted">Катетеров не записано</span> : catheters.map(c => {
          const removed = !!c.removedAt && new Date(c.removedAt) <= now;
          return <div key={c.id} className={'cathrow' + (removed ? ' off' : '')}>
            <div><b>{catheterLine(c, now)}</b><div className="muted small">{[c.mode === 'replace' ? 'замена' : c.mode === 'new' ? 'новый' : '', c.by ? 'ставил ' + c.by : '', removed && c.removeReason ? 'причина снятия: ' + c.removeReason : ''].filter(Boolean).join(' · ')}</div></div>
            {!removed && !locked && <button className="link" onClick={() => onRemove(c)}>Снять</button>}
          </div>;
        })}
      </div>
    </>
  );
}
