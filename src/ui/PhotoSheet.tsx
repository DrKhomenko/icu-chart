import { clockIso } from '../core/clock';
import { useRef, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { addPhoto, db, livePhotos, voidPhoto, type Patient, type PatientDay, type Photo } from '../db/db';
import { clinicLocale, hhmm, hourLabel, SLOTS } from '../core/day';
import { Field, InitialsPicker, Sheet, useInitials, useSaveGuard } from './common';
import { compressImage } from './photo';

const when = (p: Photo) => `${clinicLocale(new Date(p.time), { day: '2-digit', month: '2-digit' }, 'date')} ${hhmm(p.time)} · ${p.authorInitials}`;

function Viewer({ photo, onClose, onDeleted }: { photo: Photo; onClose: () => void; onDeleted: () => void }) {
  const [me] = useInitials(); const [ask, setAsk] = useState(false);
  return (
    <div className="ov viewer" onClick={onClose}>
      <div className="sheet" onClick={e => e.stopPropagation()}>
        <img src={photo.full} alt={photo.caption || 'Фото пациента'} className="bigph" />
        <div style={{ marginTop: 10 }}><b>{photo.caption || 'Фото пациента'}</b> <span className="muted">· {when(photo)}</span></div>
        {!me && <div style={{ marginTop: 10 }}><div className="err" style={{ marginBottom: 8 }}>Для удаления выберите, кто отмечает</div><InitialsPicker compact /></div>}
        <div className="actions">
          {!ask ? <button className="btn danger" onClick={() => setAsk(true)}>Удалить фото…</button>
            : <><button className="btn danger" disabled={!me} onClick={async () => { await voidPhoto(photo, me); onDeleted(); }}>Да, удалить</button><button className="btn sec" onClick={() => setAsk(false)}>Отмена</button></>}
          <button className="btn sec" onClick={onClose}>Закрыть</button>
        </div>
      </div>
    </div>
  );
}

/** Фото пациента (scope «patient») или фото строки/часа листа с подписью, например «Рана». */
export function PhotoSheet({ day, patient, scope, slot: slot0, caption: caption0, nowSlot, onClose }:
  { day: PatientDay; patient?: Patient; scope: 'patient' | 'row'; slot?: number; caption?: string; nowSlot: number | null; onClose: () => void }) {
  const [saving, guard] = useSaveGuard();
  const [me] = useInitials();
  const [caption, setCaption] = useState(caption0 ?? '');
  const [slot, setSlot] = useState(slot0 ?? nowSlot ?? 0);
  const [pending, setPending] = useState<{ full: string; thumb: string } | null>(null);
  const [busy, setBusy] = useState(false); const [err, setErr] = useState('');
  const [view, setView] = useState<Photo | null>(null);
  const cam = useRef<HTMLInputElement>(null), gal = useRef<HTMLInputElement>(null);
  const photos = (useLiveQuery(() => db.photos.where('patientId').equals(day.patientId).toArray(), [day.patientId]) ?? []);
  const mine = livePhotos(photos).filter(p => scope === 'patient' ? p.scope === 'patient' : p.scope === 'row' && p.patientDayId === day.id && p.slot === slot && p.caption.toLowerCase() === caption.trim().toLowerCase())
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const pick = async (f: File | undefined) => {
    if (!f) return; setBusy(true); setErr('');
    const r = await compressImage(f); setBusy(false);
    if (!r) setErr('Не удалось открыть снимок'); else setPending(r);
  };
  const ok = !!me && !!pending && (scope === 'patient' || !!caption.trim());
  const save = async () => {
    if (!pending || !patient) return;
    await addPhoto({ patientId: day.patientId, patientDayId: day.id, scope, caption: scope === 'row' ? caption.trim() : '', slot: scope === 'row' ? slot : 0, time: clockIso(), authorInitials: me, thumb: pending.thumb, full: pending.full });
    setPending(null);
  };
  return (
    <Sheet title={scope === 'patient' ? 'Фото пациента' : `Фото · ${hourLabel(slot)}:00`} onClose={onClose}>
      <input ref={cam} type="file" accept="image/*" capture="environment" hidden onChange={e => { void pick(e.target.files?.[0]); e.target.value = ''; }} />
      <input ref={gal} type="file" accept="image/*" hidden onChange={e => { void pick(e.target.files?.[0]); e.target.value = ''; }} />
      {!me && <div style={{ marginBottom: 12 }}><div className="err" style={{ marginBottom: 8 }}>Сначала выберите, кто отмечает</div><InitialsPicker compact /></div>}
      {scope === 'row' && <>
        <Field label="Подпись (что на снимке)" value={caption} onChange={setCaption} placeholder="например, Рана" autoFocus={!caption0} />
        {slot0 == null && <><div className="muted small" style={{ margin: '12px 2px 6px' }}>Час</div><div className="seg">{Array.from({ length: SLOTS }, (_, i) => <button key={i} className={slot === i ? 'on' : ''} onClick={() => setSlot(i)}>{hourLabel(i)}</button>)}</div></>}
      </>}
      <div className="thumbs">{mine.map(p => <button key={p.id} className="th" onClick={() => setView(p)} aria-label="Открыть фото"><img src={p.thumb} alt="" /><span>{when(p)}</span></button>)}
        {mine.length === 0 && <span className="muted small">{scope === 'patient' ? 'Фото ещё нет.' : 'В этом часу по этой подписи фото нет.'}</span>}</div>
      {!pending && <div className="actions">
        <button className="btn sec" disabled={busy} onClick={() => cam.current?.click()}>{busy ? 'Сжимаю…' : '📷 Снять'}</button>
        <button className="btn sec" disabled={busy} onClick={() => gal.current?.click()}>Из галереи</button>
      </div>}
      {err && <div className="err">{err}</div>}
      {pending && <div style={{ marginTop: 14 }}>
        <img src={pending.thumb} alt="Предпросмотр" className="prev" />
        <div className="banner" role="alert">Перед сохранением проверьте снимок: на нём не должно быть наклеек, бирок и документов с данными владельца (ФИО, телефон, адрес).</div>
        {scope === 'row' && !caption.trim() && <div className="err">Укажите подпись</div>}
        <div className="actions"><button className="btn pri" disabled={!ok || saving} onClick={guard(save)}>Данных владельца на фото нет — сохранить</button><button className="btn sec" onClick={() => setPending(null)}>Другое фото</button></div>
      </div>}
      <div className="muted small" style={{ marginTop: 10 }}>Снимок сжимается на этом устройстве (до 1280 px) синхронизируется между устройствами и автоматически удаляется при выписке.</div>
      {view && <Viewer photo={view} onClose={() => setView(null)} onDeleted={() => setView(null)} />}
    </Sheet>
  );
}
