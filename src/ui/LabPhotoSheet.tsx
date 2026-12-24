import { clockNow } from '../core/clock';
import { useRef, useState } from 'react';
import { addEvent, db, type MarkEvent, type PatientDay } from '../db/db';
import { ANALYZERS, blankItem, labItemProblem, mergeLabCell, parseLabText, stampToIso, type LabAnalyzer, type LabItem, type LabPanel, type LabParse } from '../core/lab';
import { labItemOutOfRef, labPanelOutOfRef } from '../core/docChecks';
import { useLiveQuery } from 'dexie-react-hooks';
import { hourLabel } from '../core/day';
import { Field, Sheet, useInitials } from './common';
import { MeLine, NeedInitials } from './sheets';
import { labOcrAvailable, labOcrErrorText, recognizeFile } from './labOcr';

const pad = (n: number) => String(n).padStart(2, '0');
const localNow = () => { const d = clockNow(); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`; };
const ruStamp = (s: string) => `${s.slice(8, 10)}.${s.slice(5, 7)}.${s.slice(0, 4)} ${s.slice(11, 16)}`;

type Step = { t: 'pick' } | { t: 'busy'; stage: string } | { t: 'review' };

/** Анализы по фото или тексту бланка: распознать → проверить и поправить → «Подтвердить». До подтверждения ничего не пишется, фото не сохраняется. */
export function LabPhotoSheet({ day, slot, cur, onClose, onSaved }: { day: PatientDay; slot: number; cur: MarkEvent | undefined; onClose: () => void; onSaved: () => void }) {
  const [me] = useInitials();
  const [step, setStep] = useState<Step>({ t: 'pick' });
  const [err, setErr] = useState('');
  const [paste, setPaste] = useState('');
  const [analyzer, setAnalyzer] = useState<LabAnalyzer>('other');
  const [items, setItems] = useState<LabItem[]>([]);
  const [unparsed, setUnparsed] = useState<string[]>([]);
  const [taken, setTaken] = useState('');
  const [fromBlank, setFromBlank] = useState(false);
  const [saving, setSaving] = useState(false);
  const [comment, setComment] = useState('');
  const patient = useLiveQuery(() => db.patients.get(day.patientId), [day.patientId]);
  const camRef = useRef<HTMLInputElement>(null), fileRef = useRef<HTMLInputElement>(null);
  const canOcr = labOcrAvailable();

  const show = (r: LabParse) => {
    setAnalyzer(r.analyzer); setItems(r.items); setUnparsed(r.unparsed);
    setFromBlank(!!r.takenAt); setTaken(r.takenAt || localNow());
    setStep({ t: 'review' }); setErr('');
  };
  const onFile = async (f: File | undefined) => {
    if (!f) return;
    setErr(''); setStep({ t: 'busy', stage: 'Открываю фото…' });
    try {
      const text = await recognizeFile(f, (d, t) => setStep({ t: 'busy', stage: `Читаю строки: ${d} из ${t}` }), s => setStep({ t: 'busy', stage: s === 'load' ? 'Загружаю модели распознавания (первый раз дольше, лучше по Wi-Fi)…' : 'Читаю строки…' }));
      const r = parseLabText(text);
      if (!r.items.length) { setPaste(text); setStep({ t: 'pick' }); setErr('Показатели не найдены. Снимите ровнее и ближе, без бликов, или вставьте текст ниже.'); return; }
      show(r);
    } catch (e) { setStep({ t: 'pick' }); setErr(labOcrErrorText(e)); }
    finally { if (camRef.current) camRef.current.value = ''; if (fileRef.current) fileRef.current.value = ''; }
  };
  const fromText = () => {
    const r = parseLabText(paste);
    if (!r.items.length) { setErr('В тексте не нашлось строк «показатель — число». Проверьте, что вставлен текст бланка.'); return; }
    show(r);
  };
  const setItem = (i: number, patch: Partial<LabItem>) => setItems(items.map((x, k) => k === i ? { ...x, ...patch } : x));
  const problems = items.map(labItemProblem);
  const anyProblem = problems.some(Boolean);
  const takenIso = stampToIso(taken);
  const bad = !items.length || anyProblem || !takenIso || !me;
  const confirm = async () => {
    if (bad || !takenIso) return;
    setSaving(true); setErr('');
    try {
      const panel: LabPanel = { analyzer, takenAt: taken, items: items.map(i => ({ ...i, code: i.code.trim(), value: i.error ? '' : i.value.trim(), unit: i.unit.trim(), ref: i.ref.trim(), flag: i.flag.trim().toUpperCase() })), confirmedBy: me };
      const m = mergeLabCell(cur && cur.status !== 'void' ? cur : undefined, panel);
      await addEvent({ patientDayId: day.id, kind: 'lab', rowId: 'labs', slot, time: takenIso, value: m.value, labs: m.labs, status: 'done', authorInitials: me, ...(comment.trim() ? { labComment: comment.trim() } : {}) });
      onSaved();
    } catch (e) { setErr(labOcrErrorText(e)); setSaving(false); }
  };
  const blankDateDiffers = fromBlank && taken.slice(0, 10) !== localNow().slice(0, 10);

  return (
    <Sheet title={`Анализы по фото · ${hourLabel(slot)}:00`} onClose={onClose}>
      {step.t === 'pick' && <>
        <div className="muted small" style={{ marginBottom: 10 }}>Фото экрана или чека анализатора. Распознавание идёт на этом устройстве. Фото нигде не сохраняется — в лист попадают только показатели, которые вы подтвердите.</div>
        <div className="actions" style={{ marginTop: 0 }}>
          <button className="btn pri" disabled={!canOcr} onClick={() => camRef.current?.click()}>Снять фото</button>
          <button className="btn sec" disabled={!canOcr} onClick={() => fileRef.current?.click()}>Выбрать из галереи</button>
        </div>
        <input ref={camRef} type="file" accept="image/*" capture="environment" hidden onChange={e => onFile(e.target.files?.[0])} />
        <input ref={fileRef} type="file" accept="image/*" hidden onChange={e => onFile(e.target.files?.[0])} />
        {!canOcr && <div className="info" style={{ marginTop: 10 }}>На этом устройстве (старый Safari) распознавание фото недоступно. Откройте фото, удерживайте текст («Выделить текст»), скопируйте и вставьте сюда.</div>}
        <div className="field w" style={{ marginTop: 14 }}>
          <label>Или вставить текст с бланка (на iPad: фото → Live Text → копировать)</label>
          <textarea rows={6} value={paste} onChange={e => setPaste(e.target.value)} placeholder={'ALT 62.6 U/L\nALB 3.9 g/dL'} style={{ fontSize: 16 }} />
        </div>
        <div className="actions"><button className="btn sec" disabled={!paste.trim()} onClick={fromText}>Разобрать текст</button></div>
        {err && <div className="err">{err}</div>}
      </>}
      {step.t === 'busy' && <div className="info">{step.stage}</div>}
      {step.t === 'review' && <>
        <NeedInitials />
        <div className="info" style={{ marginBottom: 10 }}>Сверьте с бланком и поправьте. В лист ничего не записано, пока вы не нажмёте «Подтвердить».</div>
        <div className="muted small" style={{ margin: '0 2px 6px' }}>Анализатор</div>
        <div className="seg">{ANALYZERS.map(a => <button key={a.id} className={analyzer === a.id ? 'on' : ''} onClick={() => setAnalyzer(a.id)}>{a.label}</button>)}</div>
        <div className="fields" style={{ marginTop: 10 }}>
          <Field label={fromBlank ? 'Время забора (с бланка)' : 'Время забора (на бланке нет — подставлено текущее)'} type="datetime-local" value={taken} onChange={setTaken} wide />
        </div>
        {blankDateDiffers && <div className="info" style={{ marginTop: 8 }}>На бланке стоит {ruStamp(taken)}. Проверьте дату: часы анализатора могли сбиться.</div>}
        <div className="labrows">
          {items.map((it, i) => (
            <div key={i} className={`labrow ${problems[i] ? 'bad' : ''} ${labItemOutOfRef(it, analyzer, patient?.species) ? 'oor' : ''}`}>
              <div className="labmain">
                <input className="labcode" value={it.code} aria-label="Код показателя" onChange={e => setItem(i, { code: e.target.value, known: false })} />
                {it.error
                  ? <span className="laberr">ошибка анализатора</span>
                  : <input className="labval" value={it.value} inputMode="decimal" aria-label={`${it.code} значение`} onChange={e => setItem(i, { value: e.target.value })} />}
                <button className="x" aria-label="Убрать строку" onClick={() => setItems(items.filter((_, k) => k !== i))}>×</button>
              </div>
              <div className="labsub">
                <input value={it.unit} placeholder="ед." aria-label="Единица" onChange={e => setItem(i, { unit: e.target.value })} />
                <input value={it.ref} placeholder="референс" aria-label="Референс с бланка" onChange={e => setItem(i, { ref: e.target.value })} />
                <input value={it.flag} placeholder="метка" aria-label="Метка с бланка" maxLength={4} onChange={e => setItem(i, { flag: e.target.value })} />
                <label className="laberrchk"><input type="checkbox" checked={it.error} onChange={e => setItem(i, { error: e.target.checked, value: e.target.checked ? '' : it.value })} /> ошибка</label>
              </div>
              {problems[i] && <div className="err" style={{ marginTop: 4 }}>{problems[i]}</div>}
              {!it.known && it.code.trim() && !problems[i] && <div className="muted small" style={{ marginTop: 4 }}>Код не из списка известных — проверьте по бланку.</div>}
              {labItemOutOfRef(it, analyzer, patient?.species) && <div className="lab-oor-note">Вне референса — проверьте и примите</div>}
            </div>
          ))}
        </div>
        {labPanelOutOfRef({ analyzer, takenAt: taken, items }, patient?.species) && <>
          <div className="banner" role="status">Есть результат за пределами референса. Напишите короткий комментарий врача. Без комментария запись сохранится, но останется помеченной.</div>
          <Field label="Комментарий врача (можно пропустить)" value={comment} onChange={setComment} wide />
        </>}
        <div className="actions"><button className="btn sec" onClick={() => setItems([...items, blankItem()])}>+ показатель</button></div>
        {unparsed.length > 0 && <details className="info" style={{ marginTop: 10 }}><summary>Не разобрано строк: {unparsed.length}</summary>
          <div className="small" style={{ marginTop: 6, whiteSpace: 'pre-wrap' }}>{unparsed.join('\n')}</div>
          <div className="muted small" style={{ marginTop: 6 }}>Если среди них есть нужный показатель, добавьте его кнопкой «+ показатель».</div></details>}
        {err && <div className="err">{err}</div>}
        <MeLine />
        <div className="actions">
          <button className="btn ok" disabled={bad || saving} onClick={confirm}>Подтвердить</button>
          <button className="btn sec" onClick={() => { setStep({ t: 'pick' }); setItems([]); }}>Другое фото</button>
        </div>
        {!items.length && <div className="muted small" style={{ marginTop: 8 }}>Нет ни одного показателя.</div>}
        {!takenIso && <div className="muted small" style={{ marginTop: 8 }}>Укажите время забора.</div>}
      </>}
    </Sheet>
  );
}
