import { useEffect, useMemo, useRef, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { applyReference, latestNorms, setLastRoute } from '../db/db';
import { CRT_OPTIONS, doseWithUnit, formatMucosa, infusionMlPerHour, INFUSION_UNITS, initialRoute, isPmNo, isPmYes, parseMucosa, PM_NO, PM_YES, showPm, visibleRoutes } from '../core/lists';
import { FREQ_KIND_LABEL, freqByLabel, freqMaxSlots, freqSlots, tapHour, type Freq } from '../core/freq';
import { flagsFor, groupLabel, groupOf, NORM_GROUPS, defaultGroup, type NormGroup } from '../core/norms';
import { addEvent, addStatusNote, voidStatusNote, db, nowIso, saveSingleMon, updateWithLog, uuid, deviceId, voidSingleMon, assertDayWeightForRx, type MarkEvent, type Patient, type PatientDay, type Prescription } from '../db/db';
import { calcDiuresisMlKgH, formatUrineValue, parseUrine, prevUrineSlot } from '../core/urine';
import { applyCourseEdit, cancelCourseFrom, confirmRxByDoctor, ensureCoursesForPatient, setRxBilled } from '../db/courseApply';
import { COURSE_MAX, COURSE_PRESETS, courseCounterText, isMultiDayCourse, parseCourseInput, slotsToClockHours } from '../core/course';
import { HOURS, hhmm, hourLabel, SLOTS, slotStart, slotsEvery, slotIndexOf } from '../core/day';
import { MON_ROWS, MON_ROW_BY_ID, SPECIES, STATUSES } from '../core/rows';
import { applyCarryForward, isEmptyValue, previousValues, type MonValue } from '../core/carry';
import { calcMap, makeBp } from '../core/vitals';
import { parseWeight, validateMark } from '../core/validate';
import { dayCloseGaps, dayDiagnosisText, diagnosisBlob, labEventNeedsComment, labPanelOutOfRef, requireDayWeight, requireRateUnit, sexDiagnosisHint, WEIGHT_REQUIRED_MSG } from '../core/docChecks';
import { closeDayDocs } from '../db/db';
import { statusNotes as statusNotesOf } from '../core/statusNotes';
import { monSlots, nextRxInHour, stateOf, type Task } from '../core/compute';
import { STATE_LABEL } from '../core/state';
import { clockIso, clockNow } from '../core/clock';
import { FEED_LEGACY_ROW, hasLegacyFeeding, FEED_MON_ROW, FEED_OVERRIDE_NOTE, feedBanAt, feedBanInSlot, feedBanLabel, liftFeedBan, setFeedBan } from '../core/feeding';
import { validateBirth } from '../core/age';
import { drugDoseHint, type Drug } from '../core/reference';
import { drugMatches, matchedSynonym } from '../core/drugAdded';
import { isOffFormularyName, OFF_FORMULARY_LABEL } from '../core/formulary';
import { CONC_UNITS, FIXED_ML_UNIT, formatTabQty, isFixedMlUnit, isTabletUnit, parseTabQty, TAB_FRACTIONS, TABLET_UNIT, tabMg, tabMismatch } from '../core/tablets';
import { doseVolume, formatMl, givenVolume, rxVolume, type Volume } from '../core/volume';
import { Field, InitialsPicker, Sheet, StaffPick, Toast, useInitials, useRefList } from './common';
import { Dot, RxLine } from './DayScreen';
import { LabPhotoSheet } from './LabPhotoSheet';
import { patientAdmissionStatus, type PatientAdmissionStatus } from '../core/patientMeta';
import type { PatientCardDraft } from '../core/patientCardOcr';
import { PatientPhotoFill, photoFieldClass, type PhotoFieldKey, type PhotoFieldMap } from './PatientPhotoFill';
import { buildLabBlank } from '../core/labBlank';
import { ageText } from '../core/age';
import { LabBlank } from './LabBlank';
import { VoiceSheet } from './VoiceSheet';
import { StoolPicker } from './stool';
import { stoolScoreOf, stoolValue } from '../core/stoolScore';
import { speechAvailable, startSpeech, type SpeechHandle } from './speech';
import { statusNotes } from '../core/statusNotes';
import { wardLabel, WARDS, type WardId } from '../core/ward';

export function WardField({ value, onChange }: { value: WardId | ''; onChange: (v: WardId | '') => void }) {
  return (
    <div className="w">
      <div className="muted small" style={{ margin: '4px 2px 6px' }}>Палата</div>
      <div className="seg wardseg">
        {WARDS.map(w => <button key={w.id} type="button" className={value === w.id ? 'on' : ''} onClick={() => onChange(value === w.id ? '' : w.id)}>{w.label}</button>)}
      </div>
      <div className="muted small" style={{ marginTop: 6 }}>{value ? wardLabel(value) : 'Если не выбрать — кошка попадёт в кошачий, собака в собачий.'}</div>
    </div>
  );
}

export function NeedInitials() { const [me] = useInitials(); return me ? null : <div style={{ margin: '12px 0' }}><div className="err" style={{ marginBottom: 8 }}>Сначала выберите, кто отмечает</div><InitialsPicker compact /></div>; }
export function MeLine() { const [me] = useInitials(); return me ? <div className="muted small" style={{ marginTop: 10 }}>Запишется от: <b style={{ color: 'var(--txt)' }}>{me}</b></div> : null; }

/** Лента заметок по состоянию: «+ Заметка» добавляет запись, прошлые не стираются. Старый «Комментарий смены» показывается сверху. */
export function ShiftCommentCard({ day }: { day: Pick<PatientDay, 'id' | 'date' | 'handoverNote'> }) {
  const [me] = useInitials();
  const events = useLiveQuery(() => db.events.where('[patientDayId+kind]').equals([day.id, 'note']).toArray(), [day.id]) ?? [];
  const notes = statusNotes(events);
  const [open, setOpen] = useState(false);
  const [note, setNote] = useState('');
  const [listening, setListening] = useState(false);
  const [interim, setInterim] = useState('');
  const [err, setErr] = useState('');
  const handle = useRef<SpeechHandle | null>(null);
  const noteRef = useRef(note);
  noteRef.current = note;
  useEffect(() => () => handle.current?.stop(), []);
  const save = async () => {
    if (!me || !note.trim()) return;
    handle.current?.stop(); setListening(false);
    try { await addStatusNote(day as PatientDay, note, me); setNote(''); setOpen(false); setErr(''); } catch (e) { setErr(e instanceof Error ? e.message : String(e)); }
  };
  const voidNote = async (id: string) => {
    if (!me || !confirm('Отменить ошибочную заметку? Она останется в журнале.')) return;
    try { await voidStatusNote(day.id, id, me); } catch (e) { setErr(e instanceof Error ? e.message : String(e)); }
  };
  const dictate = () => {
    if (listening) { handle.current?.stop(); setListening(false); setInterim(''); return; }
    if (!speechAvailable()) { setErr('Диктовка браузера недоступна. Наберите текст или диктуйте с клавиатуры iPad.'); return; }
    setErr('');
    const base = noteRef.current;
    const h = startSpeech({
      onText: (finalText, interimText) => {
        setNote([base, finalText].filter(Boolean).join(' ').replace(/\s+/g, ' ').trim());
        setInterim(interimText);
      },
      onEnd: () => { setListening(false); setInterim(''); },
      onError: m => { if (m) setErr(m); },
    });
    if (!h) { setErr('Не удалось запустить диктовку. Наберите текст или диктуйте с клавиатуры iPad.'); return; }
    handle.current = h;
    setListening(true);
  };
  const legacy = (day.handoverNote ?? '').trim();
  return (
    <div className="card shift-note">
      <div className="h" style={{ margin: '0 0 8px' }}><span>Заметки по состоянию</span>{!open && <button type="button" className="link" onClick={() => setOpen(true)}>+ Заметка</button>}</div>
      {legacy ? <div className="note-row"><span className="muted small">Комментарий смены</span> {legacy}</div> : null}
      {notes.map(n => (
        <div key={n.id} className="note-row">
          <span className="muted small">{n.time} · {n.shift}{n.author ? ' · ' + n.author : ''}</span> {n.text}
          {me ? <button type="button" className="link muted small" style={{ marginLeft: 8 }} onClick={() => void voidNote(n.id)} aria-label="Отменить заметку">отменить</button> : null}
        </div>
      ))}
      {!legacy && !notes.length && !open ? <div className="muted small">Заметок пока нет.</div> : null}
      {open && <>
        <textarea rows={3} value={note} autoFocus placeholder="Состояние пациента" aria-label="Новая заметка" onChange={e => { setNote(e.target.value); setErr(''); }} />
        {interim ? <div className="muted small" style={{ marginTop: 6 }}>{interim}</div> : null}
        <div className="actions" style={{ marginTop: 8 }}>
          <button type="button" className="btn" disabled={!me || !note.trim()} onClick={() => void save()}>Добавить</button>
          <button type="button" className="btn sec" onClick={dictate}>{listening ? 'Остановить' : 'Надиктовать'}</button>
          <button type="button" className="btn sec" onClick={() => { handle.current?.stop(); setListening(false); setOpen(false); setNote(''); }}>Отмена</button>
        </div>
        {!me ? <NeedInitials /> : null}
      </>}
      {err ? <div className="err">{err}</div> : null}
    </div>
  );
}

/** 1005 → 10:05 при вводе цифрами. */
function normTime(x: string): string { const d = x.replace(/\D/g, '').slice(0, 4); return d.length > 2 ? `${d.slice(0, d.length - 2)}:${d.slice(-2)}` : d; }
/** «ЧЧ:ММ» внутри суток листа: ближайшее к клетке время. */
export function timeNearSlot(dayKey: string, slot: number, hm: string): Date {
  const base = slotStart(dayKey, slot);
  const [h, m] = hm.split(':').map(Number);
  const d = new Date(base); d.setHours(h || 0, m || 0, 0, 0);
  const diff = d.getTime() - base.getTime();
  if (diff > 12 * 3600000) d.setDate(d.getDate() - 1);
  if (diff < -12 * 3600000) d.setDate(d.getDate() + 1);
  return d;
}

export function HeaderSheet({ day, patient, onClose }: { day: PatientDay; patient?: Patient; onClose: () => void }) {
  const [me] = useInitials();
  const [f, setF] = useState({ date: day.date, hospitalDay: day.hospitalDay, doctor: day.doctor, problems: day.problems, status: day.status, attention: day.attention,
    normGroup: day.normGroup ?? '', cType: day.catheter.type, cSize: day.catheter.size, cPlaced: day.catheter.placedOn,
    cPlace: day.catheter.placement === 'new' || day.catheter.placement === 'replace' ? day.catheter.placement : '',
    cBy: day.catheter.placedBy ?? '', ward: (patient?.ward && (patient.ward === 'cats' || patient.ward === 'dogs' || patient.ward === 'infectious') ? patient.ward : '') as WardId | '',
    code: patient?.code ?? '', name: patient?.name ?? '', species: patient?.species ?? '',
    birthDate: patient?.birthDate ?? '', ageYears: patient?.ageYears ?? '', ageMonths: patient?.ageMonths ?? '', ownerName: patient?.ownerName ?? '', ownerPhone: patient?.ownerPhone ?? '', admissionStatus: patientAdmissionStatus(patient) as PatientAdmissionStatus, diet: day.diet.diet, chronic: day.chronic ?? '', allergies: day.allergies ?? '',
    sex: (patient?.sex === 'male' || patient?.sex === 'female' ? patient.sex : '') as '' | 'male' | 'female',
    diary: day.diary ?? '', diagnosis: day.diagnosis ?? '', plan: day.plan ?? '', recommendations: day.recommendations ?? '' });
  const [photoFields, setPhotoFields] = useState<PhotoFieldMap>({});
  const [err, setErr] = useState('');
  const clearPhoto = (k: PhotoFieldKey) => setPhotoFields(cur => { if (!cur[k]) return cur; const n = { ...cur }; delete n[k]; return n; });
  const s = (k: keyof typeof f) => (v: string) => { setF(cur => ({ ...cur, [k]: v })); clearPhoto(k as PhotoFieldKey); setErr(''); };
  const applyDraft = (d: PatientCardDraft) => {
    const marks: PhotoFieldMap = {};
    setF(cur => {
      const next = { ...cur };
      if (d.name) { next.name = d.name.value; marks.name = d.name.confidence; }
      if (d.code) { next.code = d.code.value; marks.code = d.code.confidence; }
      if (d.ownerName) { next.ownerName = d.ownerName.value; marks.ownerName = d.ownerName.confidence; }
      if (d.ownerPhone) { next.ownerPhone = d.ownerPhone.value; marks.ownerPhone = d.ownerPhone.confidence; }
      if (d.species) { next.species = d.species.value; marks.species = d.species.confidence; }
      if (d.age?.value.birthDate) { next.birthDate = d.age.value.birthDate; next.ageYears = ''; next.ageMonths = ''; marks.birthDate = d.age.confidence; }
      else if (d.age) {
        if (d.age.value.ageYears) { next.ageYears = d.age.value.ageYears; marks.ageYears = d.age.confidence; }
        if (d.age.value.ageMonths) { next.ageMonths = d.age.value.ageMonths; marks.ageMonths = d.age.confidence; }
      }
      return next;
    });
    setPhotoFields(cur => ({ ...cur, ...marks }));
  };
  const otherDates = useLiveQuery(async () => (await db.days.where('patientId').equals(day.patientId).toArray()).filter(d => d.id !== day.id && !d.archivedAt).map(d => d.date), [day.patientId, day.id]) ?? [];
  const save = async () => {
    const be = validateBirth(f.birthDate, f.date); if (be) { setErr(be); return; }
    if (otherDates.includes(f.date)) { setErr('На эту дату уже есть другой лист этого пациента. Откройте его из списка суток — дату этого листа не меняю.'); return; }
    const catheter: PatientDay['catheter'] = { type: f.cType, size: f.cSize, placedOn: f.cPlaced };
    if (f.cPlace === 'new' || f.cPlace === 'replace') catheter.placement = f.cPlace;
    if (f.cBy.trim()) catheter.placedBy = f.cBy.trim();
    await updateWithLog(db.days, 'сутки', day.id, day, { date: f.date, chronic: f.chronic.trim(), allergies: f.allergies.trim(), diet: { ...day.diet, diet: f.diet.trim() }, hospitalDay: f.hospitalDay, doctor: f.doctor, problems: f.problems, status: f.status, attention: f.attention, normGroup: f.normGroup as NormGroup | '',
      diary: f.diary.trim(), diagnosis: f.diagnosis.trim(), plan: f.plan.trim(), recommendations: f.recommendations.trim(),
      catheter }, me);
    if (patient) {
      // Дата рождения важнее приблизительного возраста; приблизительный хранится с датой ввода, чтобы возраст шёл дальше.
      const approx = f.birthDate ? { ageYears: '', ageMonths: '', ageAsOf: '' }
        : { ageYears: f.ageYears.trim(), ageMonths: f.ageMonths.trim(), ageAsOf: (f.ageYears.trim() || f.ageMonths.trim()) ? (f.ageYears.trim() === (patient.ageYears ?? '') && f.ageMonths.trim() === (patient.ageMonths ?? '') ? (patient.ageAsOf ?? f.date) : f.date) : '' };
      await updateWithLog(db.patients, 'пациент', day.id, patient, { code: f.code, name: f.name, species: f.species, birthDate: f.birthDate, ownerName: f.ownerName.trim(), ownerPhone: f.ownerPhone.trim(), status: f.admissionStatus, ward: f.ward, sex: f.sex, ...approx }, me);
    }
    onClose();
  };
  return (
    <Sheet title="Шапка листа" onClose={onClose}>
      <NeedInitials />
      <PatientPhotoFill onApply={applyDraft} hasHighlights={Object.keys(photoFields).length > 0} onConfirmAll={() => setPhotoFields({})} />
      <div className="fields">
        <Field label="Кличка" value={f.name} onChange={s('name')} className={photoFieldClass(photoFields, 'name')} />
        <Field label="Код" value={f.code} onChange={s('code')} className={photoFieldClass(photoFields, 'code')} />
        <Field label="Владелец" value={f.ownerName} onChange={s('ownerName')} className={photoFieldClass(photoFields, 'ownerName')} wide />
        <Field label="Телефон владельца" type="tel" value={f.ownerPhone} onChange={s('ownerPhone')} placeholder="+7 978 ..." className={photoFieldClass(photoFields, 'ownerPhone')} wide />
        <div className="w"><div className="muted small" style={{ margin: '4px 2px 6px' }}>Поступление</div>
          <div className="seg">
            <button type="button" className={f.admissionStatus === 'active' ? 'on' : ''} onClick={() => setF(cur => ({ ...cur, admissionStatus: 'active' }))}>В ОРИТ</button>
            <button type="button" className={f.admissionStatus === 'planned' ? 'on' : ''} onClick={() => setF(cur => ({ ...cur, admissionStatus: 'planned' }))}>Запланирован</button>
          </div>
        </div>
        <div className="w"><div className={`seg ${photoFieldClass(photoFields, 'species')}`}>{SPECIES.map(x => <button key={x} className={f.species === x ? 'on' : ''} onClick={() => s('species')(x)}>{x}</button>)}</div></div>
        <div className="w"><div className="muted small" style={{ margin: '4px 2px 6px' }}>Пол</div>
          <div className="seg">
            <button type="button" className={f.sex === 'male' ? 'on' : ''} onClick={() => setF(cur => ({ ...cur, sex: cur.sex === 'male' ? '' : 'male' }))}>мужской</button>
            <button type="button" className={f.sex === 'female' ? 'on' : ''} onClick={() => setF(cur => ({ ...cur, sex: cur.sex === 'female' ? '' : 'female' }))}>женский</button>
          </div>
        </div>
        <WardField value={f.ward} onChange={v => s('ward')(v)} />
        <Field label="Дата суток" type="date" value={f.date} onChange={s('date')} />
        <Field label="День стационара" value={f.hospitalDay} inputMode="numeric" onChange={s('hospitalDay')} />
        <Field label="Ответственный врач" value={f.doctor} onChange={s('doctor')} wide />
        <StaffPick value={f.doctor} onPick={s('doctor')} />
        <div className="w"><div className="muted small" style={{ margin: '4px 2px 6px' }}>Статус</div><div className="seg">{STATUSES.map(x => <button key={x} className={f.status === x ? 'on' : ''} onClick={() => s('status')(f.status === x ? '' : x)}>{x}</button>)}</div></div>
        <div className="w"><div className="muted small" style={{ margin: '4px 2px 6px' }}>Группа норм</div><div className="seg">
          <button className={f.normGroup === '' ? 'on' : ''} onClick={() => s('normGroup')('')}>По виду{defaultGroup(f.species) ? ` (${groupLabel(defaultGroup(f.species)).toLowerCase()})` : ''}</button>
          {NORM_GROUPS.map(x => <button key={x.id} className={f.normGroup === x.id ? 'on' : ''} onClick={() => s('normGroup')(x.id)}>{x.label}</button>)}</div></div>
        <Field label="Дата рождения" type="date" value={f.birthDate} onChange={s('birthDate')} className={photoFieldClass(photoFields, 'birthDate')} wide />
        {!f.birthDate && <><Field label="Возраст приблизительно: лет" value={f.ageYears} inputMode="numeric" onChange={x => s('ageYears')(x.replace(/\D/g, ''))} className={photoFieldClass(photoFields, 'ageYears')} />
          <Field label="и месяцев" value={f.ageMonths} inputMode="numeric" onChange={x => s('ageMonths')(x.replace(/\D/g, ''))} className={photoFieldClass(photoFields, 'ageMonths')} /></>}
        <Field label="Диета" value={f.diet} onChange={s('diet')} wide />
        <Field label="Хронические проблемы (переносятся на след. сутки)" value={f.chronic} onChange={s('chronic')} wide />
        <Field label="Аллергии (переносятся на след. сутки)" value={f.allergies} onChange={s('allergies')} wide />
        <Field label="Проблемы" value={f.problems} onChange={s('problems')} wide />
        <Field label="Диагноз" value={f.diagnosis} onChange={s('diagnosis')} wide />
        <Field label="Дневник" value={f.diary} onChange={s('diary')} wide />
        <Field label="План" value={f.plan} onChange={s('plan')} wide />
        <Field label="Рекомендации" value={f.recommendations} onChange={s('recommendations')} wide />
        <Field label="Внимание" value={f.attention} onChange={s('attention')} wide />
        {(() => { const hint = sexDiagnosisHint(f.sex, diagnosisBlob({ diagnosis: f.diagnosis, problems: f.problems, chronic: f.chronic })); return hint ? <div className="hint-gray w">{hint.text}</div> : null; })()}
        <Field label="Катетер: тип" value={f.cType} onChange={s('cType')} />
        <Field label="Катетер: размер" value={f.cSize} onChange={s('cSize')} />
        <div className="w"><div className="muted small" style={{ margin: '4px 2px 6px' }}>Катетер: постановка</div>
          <div className="seg">
            <button type="button" className={f.cPlace === 'new' ? 'on' : ''} onClick={() => s('cPlace')(f.cPlace === 'new' ? '' : 'new')}>Новая постановка</button>
            <button type="button" className={f.cPlace === 'replace' ? 'on' : ''} onClick={() => s('cPlace')(f.cPlace === 'replace' ? '' : 'replace')}>Замена</button>
          </div>
        </div>
        <Field label="Дата постановки катетера" type="date" value={f.cPlaced} onChange={s('cPlaced')} wide />
        <Field label="Кто поставил катетер" value={f.cBy} onChange={s('cBy')} wide />
        <StaffPick value={f.cBy} onPick={s('cBy')} />
      </div>
      {err && <div className="err">{err}</div>}
      <MeLine />
      <div className="actions"><button className="btn pri" disabled={!me} onClick={save}>Сохранить</button></div>
    </Sheet>
  );
}

export function WeightSheet({ day, onClose }: { day: PatientDay; onClose: () => void }) {
  const [me] = useInitials(); const [v, setV] = useState(''); const [err, setErr] = useState('');
  const save = async () => {
    const r = parseWeight(v); if (!r.ok) { setErr(r.error); return; }
    if (!me) { setErr('Выберите инициалы'); return; }
    const at = clockNow();
    await addEvent({ patientDayId: day.id, kind: 'weight', rowId: 'dayWeight', slot: slotIndexOf(day.date, at) ?? 0, time: at.toISOString(), value: String(r.kg), status: 'done', authorInitials: me });
    onClose();
  };
  return (
    <Sheet title="Вес на сегодня" onClose={onClose}>
      <NeedInitials />
      <Field label="Вес, кг" value={v} inputMode="decimal" onChange={x => { setV(x); setErr(''); }} className="big" autoFocus />
      {err && <div className="err">{err}</div>}
      <div className="muted small" style={{ marginTop: 8 }}>Запишется с текущим временем и инициалами. 0 кг не принимается.</div>
      <MeLine />
      <div className="actions"><button className="btn pri" onClick={save}>Сохранить вес</button></div>
    </Sheet>
  );
}

const FREQ_PRESETS = [1, 2, 3, 4, 6, 8, 12, 24] as const;

export function FreqSheet({ day, rowId, onClose }: { day: PatientDay; rowId: string; onClose: () => void }) {
  const [me] = useInitials(); const cur = day.rowFreq[rowId];
  const [every, setEvery] = useState(cur?.everyH ? String(cur.everyH) : '');
  const [from, setFrom] = useState(cur?.fromHour ?? 12);
  const [slots, setSlots] = useState<number[]>(() =>
    cur?.slots?.length ? [...cur.slots].sort((a, b) => a - b) : slotsEvery(cur?.everyH ?? null, cur?.fromHour ?? null),
  );
  const applyInterval = (evStr: string, fr: number) => {
    setEvery(evStr); setFrom(fr);
    setSlots(slotsEvery(Number(evStr) || null, fr));
  };
  const toggleSlot = (idx: number) => {
    setSlots(prev => prev.includes(idx) ? prev.filter(x => x !== idx) : [...prev, idx].sort((a, b) => a - b));
  };
  const regular = slotsEvery(Number(every) || null, from);
  const isRegular = regular.length > 0 && regular.length === slots.length && regular.every((x, i) => x === slots[i]);
  const preview = slots.map(hourLabel).join(', ');
  const save = async (clear = false) => {
    const rowFreq = { ...day.rowFreq };
    if (clear || slots.length === 0) delete rowFreq[rowId];
    else if (isRegular) rowFreq[rowId] = { everyH: Number(every), fromHour: from };
    else rowFreq[rowId] = { everyH: null, fromHour: null, slots };
    await updateWithLog(db.days, 'кратность', day.id, day, { rowFreq }, me); onClose();
  };
  return (
    <Sheet title={`${MON_ROW_BY_ID[rowId].label}: кратность`} onClose={onClose}>
      <NeedInitials />
      <div className="muted small" style={{ margin: '0 2px 6px' }}>Интервал (только для этого параметра)</div>
      <div className="seg" style={{ marginBottom: 10 }}>
        {FREQ_PRESETS.map(h => <button key={h} type="button" className={isRegular && Number(every) === h ? 'on' : ''} onClick={() => applyInterval(String(h), from)}>{h} ч</button>)}
      </div>
      <Field label="Каждые, ч" value={every} inputMode="numeric" onChange={x => applyInterval(x.replace(/\D/g, ''), from)} placeholder="задаёт врач" />
      <div className="muted small" style={{ margin: '12px 2px 6px' }}>Начиная с часа</div>
      <div className="seg">{HOURS.map(h => <button key={h} type="button" className={from === h ? 'on' : ''} onClick={() => applyInterval(every, h)}>{h}</button>)}</div>
      <div className="muted small" style={{ margin: '12px 2px 6px' }}>Часы измерений (можно отметить вручную)</div>
      <div className="seg">{HOURS.map((h, i) => <button key={h} type="button" className={slots.includes(i) ? 'on' : ''} onClick={() => toggleSlot(i)}>{h}</button>)}</div>
      {preview && <div className="info" style={{ marginTop: 12 }}>Измерения в {preview}</div>}
      <MeLine />
      <div className="actions"><button className="btn sec" disabled={!me || !cur} onClick={() => save(true)}>Убрать</button><button className="btn pri" disabled={!me} onClick={() => save()}>Сохранить</button></div>
    </Sheet>
  );
}

export function RxSheet({ day, rx, species, weightKg, onClose, onNeedWeight }: { day: PatientDay; rx?: Prescription; species?: string; weightKg?: number | null; onClose: () => void; onNeedWeight?: () => void }) {
  const [me] = useInitials();
  const routes = useRefList('routes'); const drugs = useRefList('drugs'); const freqs: readonly Freq[] = useRefList('freqs');
  const routeTouched = useRef(!!rx);
  const initCourse: number | 'until' | 'other' = rx?.courseUntilCancel ? 'until' : (rx?.courseLen && !(COURSE_PRESETS as readonly number[]).includes(rx.courseLen) ? 'other' : (rx?.courseLen ?? 1));
  const [coursePreset, setCoursePreset] = useState<number | 'until' | 'other'>(initCourse);
  const [courseOther, setCourseOther] = useState(typeof initCourse === 'number' || initCourse === 'until' ? '' : String(rx?.courseLen ?? ''));
  const [f, setF] = useState({ drug: rx?.drug ?? '', concentration: rx?.concentration ?? '', concUnit: rx?.concUnit ?? 'мг/мл', doseMgKg: rx?.doseMgKg ?? '', doseMg: rx?.doseMg ?? '', tabQty: rx?.tabQty ?? '', route: rx?.route ?? '',
    frequency: rx?.frequency ?? '', windowMin: rx?.windowMin ? String(rx.windowMin) : '', prescribedBy: rx?.prescribedBy ?? '' });
  const [slots, setSlots] = useState<number[]>(rx?.slots ?? []);
  const [firstHour, setFirstHour] = useState<number | null>(rx?.courseFirstHour ?? (rx?.slots.length ? HOURS[rx.slots[0]] : null));
  const [kind, setKind] = useState(rx?.freqKind ?? 'timed');
  const [ownerSupply, setOwnerSupply] = useState(!!rx?.ownerSupply);
  const [billed, setBilled] = useState(!!rx?.billed && !rx?.ownerSupply);
  const [requireDoctorConfirm, setRequireDoctorConfirm] = useState(!!rx?.courseRequireDoctorConfirm);
  const [confirmCancel, setConfirmCancel] = useState(false);
  const [moreRoutes, setMoreRoutes] = useState(false);
  const [addedToRef, setAddedToRef] = useState('');
  const [drugFocus, setDrugFocus] = useState(false);
  const [err, setErr] = useState('');
  const s = (k: keyof typeof f) => (v: string) => setF({ ...f, [k]: v });
  const noSlots = kind === 'prn' || kind === 'cri';
  const curFreq = freqByLabel(freqs, f.frequency);
  const maxSlots = curFreq ? freqMaxSlots(curFreq) : null;
  const tooManySlots = !noSlots && maxSlots != null && maxSlots > 0 && slots.length > maxSlots;
  const ok = f.drug.trim() && f.prescribedBy.trim() && (slots.length > 0 || noSlots) && !tooManySlots && me;
  const pickFreq = (fr: Freq, hour: number | null) => { setKind(fr.kind); setF(x => ({ ...x, frequency: fr.label })); setSlots(freqSlots(fr, hour)); };
  const toggle = (i: number) => setSlots(slots.includes(i) ? slots.filter(x => x !== i) : [...slots, i].sort((a, b) => a - b));
  const save = async () => {
    const werr = requireDayWeight(weightKg);
    if (werr) { setErr(werr); return; }
    try { await assertDayWeightForRx(day.id); } catch (e) { setErr(e instanceof Error ? e.message : WEIGHT_REQUIRED_MSG); return; }
    setLastRoute(f.route);
    const tab = isTabletUnit(f.concUnit);
    // Таблетки: мг и число таблеток вместо мг/кг; остальные препараты — как раньше.
    const fixedMl = isFixedMlUnit(f.concUnit);
    const data = { ...f, drug: f.drug.trim(), concentration: fixedMl ? '' : f.concentration, windowMin: Number(f.windowMin) || null, freqKind: kind, slots,
      doseMgKg: tab ? '' : f.doseMgKg, doseMg: tab ? f.doseMg.trim() : '', tabQty: tab ? f.tabQty.trim() : '' };
    const course = parseCourseInput({ preset: coursePreset, other: courseOther });
    const isMulti = !!(course.courseUntilCancel || (course.courseLen ?? 1) > 1);
    const custom = curFreq && JSON.stringify(slots) !== JSON.stringify(freqSlots(curFreq, firstHour)) ? slotsToClockHours(slots) : undefined;
    const courseFields = {
      courseLen: course.courseUntilCancel ? undefined : (course.courseLen ?? 1),
      courseUntilCancel: course.courseUntilCancel || undefined,
      courseFirstHour: firstHour,
      courseCustomHours: custom,
      courseRequireDoctorConfirm: isMulti && requireDoctorConfirm ? true : undefined,
    };
    if (rx) {
      const editCourse = {
        ...courseFields,
        courseUntilCancel: !!course.courseUntilCancel,
        courseRequireDoctorConfirm: isMulti && requireDoctorConfirm,
        courseCustomHours: custom ?? [],
        courseOriginId: rx.courseOriginId ?? rx.id,
        courseStartDate: rx.courseStartDate ?? rx.courseDate ?? day.date,
        courseDate: rx.courseDate ?? day.date,
      };
      await applyCourseEdit(rx, day, { ...data, ownerSupply, ...editCourse }, me, freqs);
      if (!ownerSupply && billed !== !!rx.billed) await setRxBilled(rx, day.id, billed, me);
      if (isMulti) await ensureCoursesForPatient(day.patientId, freqs);
    } else {
      const rec: Prescription = {
        id: uuid(), patientDayId: day.id, ...data, createdAt: nowIso(), deviceId: deviceId(), cancelledAt: null, cancelledBy: null,
        ownerSupply: ownerSupply ? true : undefined,
        ...courseFields,
        courseStartDate: day.date, courseDate: day.date,
        weightKgAtStart: weightKg != null && Number.isFinite(weightKg) ? String(weightKg) : undefined,
      };
      rec.courseOriginId = rec.id;
      if (!isMulti) {
        delete rec.courseLen; delete rec.courseUntilCancel; delete rec.courseOriginId; delete rec.courseStartDate; delete rec.courseDate;
        delete rec.courseFirstHour; delete rec.courseCustomHours; delete rec.weightKgAtStart; delete rec.courseRequireDoctorConfirm;
      }
      await db.prescriptions.add(rec);
      await db.edits.add({ id: uuid(), entity: 'назначение', entityId: rec.id, patientDayId: day.id, field: 'создано', oldValue: '', newValue: rec.drug, authorInitials: me, at: nowIso(), deviceId: deviceId() });
      if (isMultiDayCourse(rec)) await ensureCoursesForPatient(day.patientId, freqs);
    }
    onClose();
  };
  const cancelRx = async () => { if (!rx) return; await cancelCourseFrom(rx, day, me); onClose(); };
  return (
    <Sheet title={rx ? rx.drug : 'Новое назначение'} onClose={onClose}>
      {rx?.cancelledAt && <div className="info" style={{ marginBottom: 12 }}>Отменено {new Date(rx.cancelledAt).toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })} · {rx.cancelledBy}</div>}
      {rx?.awaitingDoctorConfirm && !rx.cancelledAt && (
        <div className="rx-confirm-box" style={{ marginBottom: 12 }}>
          <div><b>Ждёт подтверждения врача</b><div className="muted small">Назначение перенесено с прошлого дня. Выполнение заблокировано до подтверждения.</div></div>
          <button type="button" className="btn pri sm" disabled={!me} onClick={async () => { await confirmRxByDoctor(rx, day.id, me); onClose(); }}>Подтвердить (врач)</button>
        </div>
      )}
      {rx?.confirmedAt && !rx.awaitingDoctorConfirm && (
        <div className="muted small" style={{ marginBottom: 8 }}>Подтверждено врачом · {hhmm(rx.confirmedAt)} · {rx.confirmedBy}</div>
      )}
      {requireDayWeight(weightKg) && (
        <div className="banner" role="status">
          {WEIGHT_REQUIRED_MSG}.
          {onNeedWeight ? <> <button type="button" className="link" onClick={onNeedWeight}>Ввести вес</button></> : null}
        </div>
      )}
      {err && <div className="err">{err}</div>}
      <NeedInitials />
      <div className="fields">
        {(() => {
          const pickedDrug = drugs.find(x => x.name.toLowerCase() === f.drug.trim().toLowerCase());
          const suggestions = drugFocus && f.drug.trim() && !pickedDrug
            ? drugs.filter(d => drugMatches(d, f.drug)).slice(0, 8)
            : [];
          const selectDrug = (d: Drug) => {
            const changed = d.name !== f.drug;
            const nextUnit = d.dosingMode === 'fixed_ml' ? FIXED_ML_UNIT : d.dosingMode === 'tab' ? TABLET_UNIT : (d.concUnit || 'мг/мл');
            const nextRoute = !routeTouched.current ? (d.defaultRoute ? initialRoute(routes, '', d.defaultRoute) : '') : f.route;
            setF({
              ...f, drug: d.name,
              concentration: changed ? d.concentration : f.concentration,
              concUnit: changed ? nextUnit : f.concUnit,
              route: nextRoute,
            });
            setDrugFocus(false);
            setAddedToRef('');
          };
          const addOffFormularyToRef = async () => {
            const name = f.drug.trim();
            if (!name || !me || drugs.some(d => d.name.toLowerCase() === name.toLowerCase())) return;
            const dm: Drug['dosingMode'] = isTabletUnit(f.concUnit) ? 'tab' : isFixedMlUnit(f.concUnit) ? 'fixed_ml' : 'weight';
            const next: Drug = {
              name,
              concentration: dm === 'fixed_ml' ? '' : f.concentration.trim(),
              concUnit: f.concUnit || 'мг/мл',
              defaultRoute: f.route.trim(),
              doseMin: '', doseMax: '', note: '',
              dosingMode: dm,
              addedBy: me, addedAt: clockIso(),
            };
            await applyReference({ drugs: [...drugs, next] }, me, `Добавлен препарат из назначения: ${name}`);
            setAddedToRef(`«${name}» добавлен в справочник (${me})`);
          };
          const dosingTab = isTabletUnit(f.concUnit);
          const dosingFixedMl = isFixedMlUnit(f.concUnit);
          const allowed = pickedDrug?.allowedRoutes?.filter(r => routes.some(x => x.toLowerCase() === r.toLowerCase())) ?? [];
          const orderedRoutes = allowed.length
            ? [...allowed, ...routes.filter(r => !allowed.some(a => a.toLowerCase() === r.toLowerCase()))]
            : routes;
          const routeTop = allowed.length ? Math.max(allowed.length, 4) : 4;
          const vis = visibleRoutes(orderedRoutes, f.route, moreRoutes, routeTop);
          const mode = kind === 'cri' ? 'cri' as const : 'bolus' as const;
          const unit = mode === 'cri' ? (pickedDrug?.criUnit || '') : (pickedDrug?.bolusUnit || 'мг/кг');
          const hint = pickedDrug ? drugDoseHint(pickedDrug, mode, species, day.normGroup) : null;
          return <>
            <div className="field w"><label>Препарат{drugs.length ? ' (поиск по названию и торговому имени)' : ''}</label>
              <input value={f.drug} autoFocus={!rx} onFocus={() => setDrugFocus(true)} onBlur={() => setTimeout(() => setDrugFocus(false), 150)} onChange={e => {
                const v = e.target.value;
                setAddedToRef('');
                setDrugFocus(true);
                const exact = drugs.find(x => x.name.toLowerCase() === v.trim().toLowerCase());
                if (exact) { selectDrug(exact); return; }
                setF({ ...f, drug: v, route: !routeTouched.current ? '' : f.route });
              }} placeholder="например, Маропитант или Серения" />
              {suggestions.length > 0 && (
                <div className="ref-suggest" style={{ marginTop: 4, border: '1px solid var(--line)', borderRadius: 8, overflow: 'hidden', background: 'var(--bg)' }}>
                  {suggestions.map(d => {
                    const syn = matchedSynonym(d, f.drug);
                    return (
                      <button key={d.name} type="button" onMouseDown={e => { e.preventDefault(); selectDrug(d); }}
                        style={{ display: 'flex', justifyContent: 'space-between', width: '100%', padding: '8px 10px', border: 'none', borderBottom: '1px solid var(--line)', background: 'transparent', color: 'inherit', textAlign: 'left', cursor: 'pointer' }}>
                        <span><b>{d.name}</b>{syn ? <span className="muted small"> · {syn}</span> : null}</span>
                        <span className="muted small">{[d.concentration ? `${d.concentration} ${d.concUnit}` : d.concUnit, d.defaultRoute].filter(Boolean).join(' · ')}</span>
                      </button>
                    );
                  })}
                </div>
              )}
              {addedToRef ? <div className="info w" style={{ marginTop: 6 }}>{addedToRef}</div> : null}
              {!addedToRef && isOffFormularyName(f.drug, drugs) ? (
                <div className="info w" style={{ marginTop: 6, display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
                  <span>Нет в справочнике (сохранится с меткой «{OFF_FORMULARY_LABEL}»).</span>
                  <button type="button" className="btn sec sm" disabled={!me} onClick={addOffFormularyToRef}>+ Добавить в справочник</button>
                </div>
              ) : null}
            </div>
            <div className="w">
              <div className="muted small" style={{ margin: '0 2px 6px' }}>Форма дозирования</div>
              <div className="seg">
                <button type="button" className={!dosingTab && !dosingFixedMl ? 'on' : ''} onClick={() => setF({ ...f, concUnit: dosingTab || dosingFixedMl ? 'мг/мл' : f.concUnit })}>По весу (мг/мл)</button>
                <button type="button" className={dosingTab ? 'on' : ''} onClick={() => setF({ ...f, concUnit: TABLET_UNIT })}>Таблетки (мг/таб)</button>
                <button type="button" className={dosingFixedMl ? 'on' : ''} onClick={() => setF({ ...f, concUnit: FIXED_ML_UNIT })}>Фикс. объём (мл)</button>
              </div>
            </div>
            {!dosingFixedMl && <>
              <Field label="Концентрация" value={f.concentration} inputMode="decimal" onChange={s('concentration')} />
              <div className="field"><label>Единица</label><select value={f.concUnit} onChange={e => s('concUnit')(e.target.value)}>{[...CONC_UNITS, ...(f.concUnit && !(CONC_UNITS as readonly string[]).includes(f.concUnit) ? [f.concUnit] : [])].map(u => <option key={u}>{u}</option>)}</select></div>
            </>}
            {dosingTab ? (() => {
              const q = parseTabQty(f.tabQty), calc = tabMg(f);
              return <>
                <Field label="Доза, мг на приём" value={f.doseMg} inputMode="decimal" onChange={s('doseMg')} placeholder={!f.doseMg && calc ? `${calc} (по таблеткам)` : ''} />
                <Field label="Таблеток на приём" value={f.tabQty} onChange={s('tabQty')} placeholder="½, 1, 1½…" />
                <div className="w"><div className="seg">{TAB_FRACTIONS.map(t => <button key={t} className={q != null && formatTabQty(q) === t ? 'on' : ''} onClick={() => s('tabQty')(f.tabQty === t ? '' : t)}>{t}</button>)}</div></div>
                {f.tabQty.trim() && q == null ? <div className="err w">Таблеток — число или доля: ½, 1½, 0,5</div> : null}
                {tabMismatch(f) ? <div className="info w">Мг и число таблеток не сходятся с {f.concentration} мг/таб — проверьте.</div> : null}
                {hint ? <div className="info w" style={{ alignSelf: 'center' }}>{hint}</div> : null}
              </>;
            })() : dosingFixedMl ? <>
              <Field label="Объём на приём, мл" value={f.doseMgKg} inputMode="decimal" onChange={s('doseMgKg')} placeholder="например, 5" />
              {hint ? <div className="info w" style={{ alignSelf: 'center' }}>{hint}</div> : null}
            </> : (() => {
              const vol = doseVolume({ dose: f.doseMgKg, doseUnit: unit, weightKg, concentration: f.concentration, concUnit: f.concUnit });
              return <>
                <Field label={unit ? `Доза, ${unit}` : 'Доза'} value={f.doseMgKg} inputMode="decimal" onChange={s('doseMgKg')} />
                <VolumeLine vol={vol} emptyUnit={kind === 'cri' && !unit && !!f.doseMgKg.trim()} />
                {hint ? <div className="info w" style={{ alignSelf: 'center' }}>{hint}</div> : null}
              </>;
            })()}
            {routes.length > 0
              ? <div className="w"><div className="muted small" style={{ margin: '4px 2px 6px' }}>Путь введения{allowed.length ? ' (сначала разрешённые для препарата)' : ''}</div><div className="seg">{vis.shown.map(r => <button key={r} className={f.route === r ? 'on' : ''} onClick={() => { routeTouched.current = true; s('route')(f.route === r ? '' : r); }}>{r}</button>)}
                {vis.hasMore && !moreRoutes && <button onClick={() => setMoreRoutes(true)}>ещё…</button>}</div></div>
              : <Field label="Путь" value={f.route} onChange={s('route')} placeholder="список путей — Настройки → Справочники" />}
          </>;
        })()}
        <Field label="Окно, ± мин" value={f.windowMin} inputMode="numeric" onChange={x => s('windowMin')(x.replace(/\D/g, ''))} placeholder="из настроек" />
        <Field label="Кто назначил" value={f.prescribedBy} onChange={s('prescribedBy')} wide />
        <StaffPick value={f.prescribedBy} onPick={s('prescribedBy')} />
      </div>
      <div className="muted small" style={{ margin: '14px 2px 6px' }}>Кратность</div>
      <div className="seg">{freqs.filter(fr => fr.kind === 'timed').map(fr => <button key={fr.label} className={f.frequency === fr.label ? 'on' : ''} onClick={() => pickFreq(fr, firstHour)}>{fr.label}</button>)}</div>
      <div className="muted small" style={{ margin: '10px 2px 6px' }}>Разово, по требованию и постоянная инфузия</div>
      <div className="seg">{freqs.filter(fr => fr.kind !== 'timed').map(fr => <button key={fr.label} className={f.frequency === fr.label ? 'on' : ''} onClick={() => pickFreq(fr, firstHour)}>{fr.label}</button>)}</div>
      {curFreq && <div className="muted small" style={{ marginTop: 6 }}>{FREQ_KIND_LABEL[curFreq.kind]}{curFreq.fixedHours.length ? ` · часы клиники: ${curFreq.fixedHours.join(', ')}` : ''}</div>}
      {!noSlots && <>
        <div className="muted small" style={{ margin: '12px 2px 6px' }}>{maxSlots === 1 ? 'Выберите один час введения (касание другого часа заменит текущий).' : curFreq?.fixedHours.length ? 'Часы клиники уже расставлены. Чтобы сдвинуть час, сначала снимите лишний.' : 'Касание первого часа расставит остальные. Чтобы сдвинуть один час, сначала снимите лишний.'}</div>
        <div className="seg">{HOURS.map((h, i) => <button key={h} className={slots.includes(i) ? 'on' : ''} onClick={() => {
          if (curFreq) { const r = tapHour(slots, curFreq, h); setFirstHour(r.firstHour); setSlots(r.slots); }
          else toggle(i);
        }}>{hourLabel(i)}</button>)}</div>
        {tooManySlots && <div className="err">Для {curFreq!.label} — не более {maxSlots} введений в сутки. Уберите лишние часы.</div>}
      </>}
      {noSlots && <div className="info" style={{ marginTop: 10 }}>{kind === 'prn' ? 'По требованию: кружков нет, каждое введение отмечается в сетке с временем.' : 'Постоянная инфузия: кружков нет, строка показывает полосу «CRI — см. инфузию».'}</div>}
      <div className="muted small" style={{ margin: '14px 2px 6px' }}>Курс</div>
      <div className="seg wrap">
        {COURSE_PRESETS.map(n => <button key={n} className={coursePreset === n ? 'on' : ''} onClick={() => setCoursePreset(n)}>{n}</button>)}
        <button className={coursePreset === 'until' ? 'on' : ''} onClick={() => setCoursePreset('until')}>до отмены</button>
        <button className={coursePreset === 'other' ? 'on' : ''} onClick={() => setCoursePreset('other')}>другое</button>
      </div>
      {coursePreset === 'other' && <Field label="Суток курса" value={courseOther} inputMode="numeric" onChange={v => setCourseOther(v.replace(/\D/g, '').slice(0, 2))} placeholder={`2–${COURSE_MAX}`} />}
      <div className="muted small" style={{ marginTop: 6 }}>{
        coursePreset === 'until' ? 'Будет переноситься на новые сутки, пока не отмените или пока карту не закроет исход.'
        : (coursePreset === 'other' ? (parseCourseInput({ preset: 'other', other: courseOther }).courseLen ?? 1) : coursePreset) === 1
          ? 'Только эти сутки — как раньше.'
          : 'На новые сутки (с 12:00) назначение переносится само с той же дозой, путём и кратностью. Дозу по новому весу не пересчитываем.'
      }</div>
      {(() => {
        const isMultiNow = coursePreset === 'until' || (coursePreset === 'other' ? (parseCourseInput({ preset: 'other', other: courseOther }).courseLen ?? 1) > 1 : coursePreset > 1);
        return isMultiNow ? (
          <label className="rx-flag-row">
            <input type="checkbox" checked={requireDoctorConfirm} onChange={e => setRequireDoctorConfirm(e.target.checked)} />
            <span><b>Перенести, но ждать врача</b><small className="muted">На новых сутках строка в янтарной рамке; выполнять нельзя до подтверждения врачом.</small></span>
          </label>
        ) : null;
      })()}
      {rx && isMultiDayCourse(rx) && courseCounterText(rx, day.date, day.date) ? <div className="info" style={{ marginTop: 8 }}>{courseCounterText(rx, day.date, day.date)}</div> : null}
      <label className="rx-flag-row">
        <input type="checkbox" checked={ownerSupply} onChange={e => { const v = e.target.checked; setOwnerSupply(v); if (v) setBilled(false); }} />
        <span><b>Свой препарат (принесли владельцы — не списывать)</b><small className="muted">На строке появится бейдж «Свой»; переносится на следующие сутки курса.</small></span>
      </label>
      {rx && !rx.cancelledAt && !ownerSupply && (
        <label className="rx-flag-row">
          <input type="checkbox" checked={billed} onChange={e => setBilled(e.target.checked)} />
          <span><b>Списан (за эти сутки)</b><small className="muted">{rx.billed && rx.billedAt ? `Списан · ${hhmm(rx.billedAt)} · ${rx.billedBy ?? ''}` : 'Только за эти сутки — на следующий день списание начинается заново.'}</small></span>
        </label>
      )}
      <MeLine />
      <div className="actions sticky-actions">
        {rx && !rx.cancelledAt && (confirmCancel
          ? <button className="btn danger" disabled={!me} onClick={cancelRx}>Точно отменить</button>
          : <button className="btn danger" onClick={() => setConfirmCancel(true)}>{rx && isMultiDayCourse(rx) ? "Отменить с этих суток" : "Отменить назначение"}</button>)}
        {!rx?.cancelledAt && <button className="btn pri" disabled={!ok || !!requireDayWeight(weightKg)} onClick={save}>Сохранить</button>}
      </div>
    </Sheet>
  );
}

function UrineInput({ value, onChange, slot, weightKg, events, autoFocus }: {
  value: string; onChange: (v: string) => void; slot: number; weightKg?: number | null; events: MarkEvent[]; autoFocus?: boolean;
}) {
  const parsed = parseUrine(value);
  const [mode, setMode] = useState<'none' | 'no' | 'yes' | 'ml'>(() => parsed ? parsed.kind : 'none');
  const [mlStr, setMlStr] = useState(() => parsed?.kind === 'ml' && parsed.ml != null ? String(parsed.ml).replace('.', ',') : '');
  const [hStr, setHStr] = useState(() => parsed?.kind === 'ml' && parsed.hours != null ? String(parsed.hours).replace('.', ',') : '');
  const prevSlot = useMemo(() => prevUrineSlot(events, slot), [events, slot]);
  const autoH = prevSlot != null ? slot - prevSlot : null;

  const emitMl = (m: string, h: string) => {
    setMlStr(m); setHStr(h);
    const mn = Number(m.trim().replace(',', '.'));
    const hn = Number(h.trim().replace(',', '.'));
    if (m.trim() === '' || !Number.isFinite(mn) || mn < 0) { onChange(''); return; }
    onChange(formatUrineValue({ kind: 'ml', ml: mn, ...(h.trim() && Number.isFinite(hn) && hn > 0 ? { hours: hn } : {}) }));
  };
  const pick = (k: 'no' | 'yes' | 'ml') => {
    if (mode === k && k !== 'ml') { setMode('none'); onChange(''); return; }
    setMode(k);
    if (k === 'no') onChange('−');
    else if (k === 'yes') onChange('+');
    else emitMl(mlStr, hStr);
  };
  const mn = Number(mlStr.trim().replace(',', '.'));
  const hn = Number(hStr.trim().replace(',', '.'));
  const effH = hStr.trim() && Number.isFinite(hn) && hn > 0 ? hn : autoH;
  const rate = mode === 'ml' && mlStr.trim() !== '' && Number.isFinite(mn) && mn >= 0 ? calcDiuresisMlKgH(mn, weightKg, effH) : null;
  return (
    <div>
      <div className="seg">
        <button type="button" className={mode === 'no' ? 'on' : ''} onClick={() => pick('no')}>− нет</button>
        <button type="button" className={mode === 'yes' ? 'on' : ''} onClick={() => pick('yes')}>+ было</button>
        <button type="button" className={mode === 'ml' ? 'on' : ''} onClick={() => pick('ml')}>мл</button>
      </div>
      {mode === 'ml' && (
        <div className="urine-ml">
          <Field label="Объём, мл" value={mlStr} inputMode="decimal" placeholder="например, 45" autoFocus={autoFocus} onChange={x => emitMl(x, hStr)} />
          <Field label="За, ч" value={hStr} inputMode="decimal" placeholder={autoH != null ? `авто: ${autoH}` : 'необяз.'} onChange={x => emitMl(mlStr, x)} />
        </div>
      )}
      {mode === 'ml' && mlStr.trim() !== '' && Number.isFinite(mn) && mn >= 0 && (
        <div className="muted small" style={{ marginTop: 6 }}>
          {rate != null
            ? `Диурез: ${(rate < 10 ? rate.toFixed(1).replace('.', ',') : String(Math.round(rate)))} мл/кг/ч (за ${effH} ч, вес ${String(weightKg).replace('.', ',')} кг)`
            : !weightKg ? 'Укажите вес дня для расчёта мл/кг/ч'
            : 'Укажите интервал «За, ч» (или запишите предыдущее мочеиспускание) для мл/кг/ч'}
        </div>
      )}
    </div>
  );
}

/** Ввод одного параметра мониторинга в клетке: без переноса прошлых значений и без касания соседних строк. */
export function MonCellSheet({ day, rowId, slot, events, feedEvents, species, weightKg, onClose, onFreq }: {
  day: PatientDay; rowId: string; slot: number; events: MarkEvent[]; feedEvents?: MarkEvent[]; species?: string; weightKg?: number | null; onClose: () => void; onFreq: () => void;
}) {
  const [me] = useInitials();
  const row = MON_ROW_BY_ID[rowId];
  const mucosaList = useRefList('mucosa'); const stoolL = useRefList('stool'); const vomitL = useRefList('vomit'); const mentalL = useRefList('mental');
  const simple: Record<string, string[]> = { stool: stoolL, vomit: vomitL, mental: mentalL };
  const existing = useMemo(() => {
    let best: MarkEvent | null = null;
    for (const e of events) {
      if (e.kind === 'mon' && e.rowId === rowId && e.slot === slot && (!best || e.createdAt > best.createdAt)) best = e;
    }
    return best && best.status !== 'void' ? best : null;
  }, [events, rowId, slot]);
  const [val, setVal] = useState<MonValue | undefined>(() => existing?.value ?? undefined);
  const [note, setNote] = useState<string>(() => existing?.note ?? '');
  if (!row) return null;
  const sv = typeof val === 'string' ? val : '';
  const opts = simple[rowId] ?? [];

  const feed = rowId === FEED_MON_ROW;
  const slotBan = feed ? feedBanInSlot(feedEvents ?? [], day.date, slot) : null;
  const activeBan = feed ? feedBanAt(feedEvents ?? [], clockNow()) : null;
  const [reason, setReason] = useState('');
  const [askOverride, setAskOverride] = useState(false);
  const save = async () => {
    if (!me || isEmptyValue(val)) return;
    if (slotBan && !askOverride) { setAskOverride(true); return; }
    const n = slotBan ? [FEED_OVERRIDE_NOTE, note.trim()].filter(Boolean).join(' · ') : note;
    await saveSingleMon({ day, rowId, slot, value: val!, authorInitials: me, species, note: n });
    onClose();
  };
  const banFrom = slotStart(day.date, slot);
  const startBan = async () => { if (!me) return; await setFeedBan(day.id, banFrom, me, reason); onClose(); };
  const stopBan = async () => { if (!me) return; await liftFeedBan(day.id, clockNow(), me); onClose(); };
  const remove = async () => {
    if (!me || !existing) return;
    await voidSingleMon(day.id, rowId, slot, me);
    if (rowId === FEED_MON_ROW && hasLegacyFeeding(events, slot)) await voidSingleMon(day.id, FEED_LEGACY_ROW, slot, me);
    onClose();
  };

  return (
    <Sheet title={`${row.label} · ${hourLabel(slot)}:00`} onClose={onClose}
      right={<button className="link" onClick={onFreq}>Кратность</button>}>
      <NeedInitials />
      {row.id === 'urine' ? (
        <UrineInput value={sv} onChange={x => setVal(x)} slot={slot} weightKg={weightKg} events={events} autoFocus />
      ) : row.kind === 'bp' ? (() => {
        const bp = (typeof val === 'object' && val) ? val : { sys: '', dia: '', map: '', mapManual: false };
        const upd = (k: 'sys' | 'dia' | 'map', x: string) => { const n = { ...bp, [k]: x }; setVal(makeBp(n.sys, n.dia, k === 'map' ? x : (bp.mapManual ? bp.map : ''))); };
        const auto = calcMap(bp.sys, bp.dia);
        return <div className="bp3">
          <Field label="САД" value={bp.sys} inputMode="numeric" autoFocus onChange={x => upd('sys', x)} />
          <Field label="ДАД" value={bp.dia} inputMode="numeric" onChange={x => upd('dia', x)} />
          <Field label={bp.mapManual ? 'МАД вручную' : 'МАД авто'} value={bp.mapManual ? bp.map : ''} inputMode="numeric" placeholder={auto != null ? String(auto) : ''} onChange={x => upd('map', x)} />
        </div>;
      })() : row.id === 'stool' ? (
        <div>
          <StoolPicker score={stoolScoreOf(sv)} onPick={n => setVal(n == null ? '' : stoolValue(n))} />
          <div className="seg" style={{ marginTop: 8 }}>
            <button type="button" className={isPmNo(sv) ? 'on' : ''} onClick={() => setVal(isPmNo(sv) ? '' : PM_NO)}>{PM_NO}</button>
            {opts.map(x => <button key={x} type="button" className={sv === x ? 'on' : ''} onClick={() => setVal(sv === x ? '' : x)}>{x}</button>)}
          </div>
        </div>
      ) : row.id === 'mucosa' ? (() => {
        const m = parseMucosa(sv);
        const setM = (mu: string, crt: string) => setVal(formatMucosa(mu, crt));
        return <div>
          <div className="muted small" style={{ marginBottom: 6 }}>Слизистые</div>
          <div className="swgrid">{mucosaList.map(x => <button key={x.name} type="button" className={`swb ${m.mucosa === x.name ? 'on' : ''}`} onClick={() => setM(m.mucosa === x.name ? '' : x.name, m.crt)}><i style={{ background: x.color }} />{x.name}</button>)}</div>
          {mucosaList.length === 0 && <Field label="Слизистые (текст)" value={m.mucosa} onChange={x => setM(x, m.crt)} />}
          <div className="muted small" style={{ margin: '12px 0 6px' }}>СНК (капиллярное наполнение)</div>
          <div className="crt">{CRT_OPTIONS.map(c => <button key={c} type="button" className={m.crt === c ? 'on' : ''} onClick={() => setM(m.mucosa, m.crt === c ? '' : c)}>{c}</button>)}</div>
        </div>;
      })() : row.kind === 'pm' || (row.id === 'mental' && opts.length > 0) ? (
        <div>
          <div className="seg">
            {row.kind === 'pm' && <>
              <button type="button" className={isPmYes(sv) ? 'on' : ''} onClick={() => setVal(isPmYes(sv) ? '' : PM_YES)}>{PM_YES}</button>
              <button type="button" className={isPmNo(sv) ? 'on' : ''} onClick={() => setVal(isPmNo(sv) ? '' : PM_NO)}>{PM_NO}</button>
            </>}
            {opts.map(x => <button key={x} type="button" className={sv === x ? 'on' : ''} onClick={() => setVal(sv === x ? '' : x)}>{x}</button>)}
          </div>
          {row.id === 'mental' && <div style={{ marginTop: 8 }}><Field label="Другое (текст)" value={opts.includes(sv) ? '' : sv} onChange={x => setVal(x)} /></div>}
        </div>
      ) : (
        <Field label={row.unit ? `${row.label}, ${row.unit}` : row.label} value={sv} inputMode={row.kind === 'num' ? (row.decimal ? 'decimal' : 'numeric') : 'text'} autoFocus onChange={x => setVal(x)} />
      )}
      <div style={{ marginTop: 10 }}>
        <Field label="Заметка (необязательно)" value={note} onChange={setNote} wide />
      </div>
      {feed && <div style={{ marginTop: 12 }}>
        {slotBan ? <div className="info">{feedBanLabel(slotBan, day.date)} · {slotBan.authorInitials}{typeof slotBan.note === 'string' && slotBan.note ? ` · ${slotBan.note}` : ''}</div>
          : <><Field label="Причина запрета (необязательно)" value={reason} onChange={setReason} placeholder="например, подготовка к анестезии" wide />
            <div className="actions"><button className="btn sec" disabled={!me} onClick={startBan}>Запрет на кормление с {hourLabel(slot)}:00</button></div></>}
        {activeBan && <div className="actions"><button className="btn sec" disabled={!me} onClick={stopBan}>Снять запрет на кормление</button></div>}
        {askOverride && slotBan && <div className="info" style={{ marginTop: 8 }}>Кормление запрещено с {hhmm(slotBan.time)}. Всё равно отметить? В записи останутся ваши инициалы и время.
          <div className="actions"><button className="btn pri" disabled={!me} onClick={save}>Всё равно отметить</button><button className="btn sec" onClick={() => setAskOverride(false)}>Отмена</button></div></div>}
      </div>}
      <MeLine />
      <div className="actions">
        {existing && <button className="btn sec" disabled={!me} onClick={remove}>Убрать запись</button>}
        <button className="btn pri" disabled={!me || isEmptyValue(val)} onClick={save}>Сохранить</button>
      </div>
    </Sheet>
  );
}

type Draft = Record<string, MonValue | undefined>;
export function QuickEntry({ day, slot, events, species, weightKg, onClose, onSlot }: { species?: string; weightKg?: number | null; day: PatientDay; slot: number; events: MarkEvent[]; onClose: () => void; onSlot: (s: number) => void }) {
  const [me] = useInitials();
  const norms = useLiveQuery(() => latestNorms(), []);
  const mucosaList = useRefList('mucosa'); const stoolL = useRefList('stool'); const vomitL = useRefList('vomit'); const mentalL = useRefList('mental');
  const simple: Record<string, string[]> = { stool: stoolL, vomit: vomitL, mental: mentalL };
  const mon = useMemo(() => events.filter(e => e.kind === 'mon'), [events]);
  const prev = useMemo(() => previousValues(mon, slot), [mon, slot]);
  const current = useMemo(() => { const c: Record<string, MarkEvent> = {}; for (const e of mon) if (e.slot === slot && (!c[e.rowId] || e.createdAt > c[e.rowId].createdAt)) c[e.rowId] = e; return c; }, [mon, slot]);
  const plannedRows = MON_ROWS.filter(r => monSlots(day, r.id).includes(slot));
  const [all, setAll] = useState(plannedRows.length === 0);
  const rows = all ? MON_ROWS : plannedRows;
  const [draft, setDraft] = useState<Draft>(() => { const d: Draft = {}; for (const [k, e] of Object.entries(current)) if (e.status !== 'void' && !e.carried) d[k] = e.value ?? undefined; return d; });
  const [cleared, setCleared] = useState<Set<string>>(new Set());
  const [voice, setVoice] = useState(false);
  const slotNote = mon.filter(e => e.slot === slot && e.note && e.status !== 'void').sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0]?.note
    ?? (current['note'] && current['note'].status !== 'void' ? String(current['note'].value ?? '') : '');
  const [note, setNote] = useState(slotNote || '');
  const set = (id: string, v: MonValue) => setDraft({ ...draft, [id]: v });
  const clear = (id: string) => { const n = new Set(cleared); n.add(id); setCleared(n); };
  const save = async (next: boolean) => {
    const results = applyCarryForward(rows.map(r => r.id).filter(id => !current[id] || current[id].carried || current[id].status === 'void' || !isEmptyValue(draft[id])), draft, prev, cleared);
    const at = clockNow();
    let wrote = 0;
    for (const r of results) {
      const c = current[r.rowId];
      if (c && JSON.stringify(c.value) === JSON.stringify(r.value) && !!c.carried === r.carried) continue;
      const group = groupOf(day, species);
      const flags = norms && group ? flagsFor(r.rowId, r.value, norms.data, group) : {};
      await addEvent({ patientDayId: day.id, kind: 'mon', rowId: r.rowId, slot, time: at.toISOString(), value: r.value, status: 'done', carried: r.carried, authorInitials: me,
        ...(note.trim() ? { note: note.trim() } : {}), ...(norms && group ? { normsVersionId: norms.id, flags } : {}) });
      wrote++;
    }
    if (note.trim() && !wrote && (!current['note'] || current['note'].value !== note.trim())) {
      await addEvent({ patientDayId: day.id, kind: 'mon', rowId: 'note', slot, time: at.toISOString(), value: note.trim(), status: 'done', authorInitials: me, note: note.trim() });
    }
    if (next && slot < SLOTS - 1) onSlot(slot + 1); else onClose();
  };
  if (voice) return <VoiceSheet day={day} slot={slot} events={events} species={species} onClose={onClose} onBack={() => setVoice(false)} />;
  const ph = (id: string) => cleared.has(id) ? '' : (() => { const v = prev[id]; return v == null ? '' : typeof v === 'string' ? v : `${v.sys}/${v.dia}`; })();
  return (
    <Sheet key={slot} title={`Мониторинг · ${hourLabel(slot)}:00`} onClose={onClose}
      right={plannedRows.length > 0 ? <button className="link" onClick={() => setAll(!all)}>{all ? 'По плану' : 'Все строки'}</button> : undefined}>
      <NeedInitials />
      <div className="actions" style={{ marginTop: 0, marginBottom: 10 }}><button className="btn sec" onClick={() => setVoice(true)}>🎙 Надиктовать</button></div>
      <div className="muted small" style={{ marginBottom: 10 }}>Серым — прошлое значение. Пустое поле перенесётся по «Далее», × — не переносить. Стул не переносится: балл выбирают заново.</div>
      <div className="qe">
        {rows.map(r => {
          const v = draft[r.id]; const p = ph(r.id); const canClear = !!p && isEmptyValue(v);
          if (r.kind === 'bp') {
            const bp = (typeof v === 'object' && v) ? v : { sys: '', dia: '', map: '', mapManual: false };
            const pv = cleared.has(r.id) ? null : (typeof prev[r.id] === 'object' ? prev[r.id] as Exclude<MonValue, string> : null);
            const upd = (k: 'sys' | 'dia' | 'map', x: string) => { const n = { ...bp, [k]: x }; set(r.id, makeBp(n.sys, n.dia, k === 'map' ? x : (bp.mapManual ? bp.map : ''))); };
            const auto = calcMap(bp.sys, bp.dia);
            return <div className="qrow" key={r.id}><div className="ql">{r.label}<small>{r.unit}</small></div><div className="bp3">
              <Field label="САД" value={bp.sys} inputMode="numeric" placeholder={pv?.sys} onChange={x => upd('sys', x)} />
              <Field label="ДАД" value={bp.dia} inputMode="numeric" placeholder={pv?.dia} onChange={x => upd('dia', x)} />
              <Field label={bp.mapManual ? 'МАД вручную' : 'МАД авто'} value={bp.mapManual ? bp.map : ''} inputMode="numeric" placeholder={auto != null ? String(auto) : pv?.map} onChange={x => upd('map', x)}
                onClear={canClear ? () => clear(r.id) : undefined} />
            </div></div>;
          }
          const sv = typeof v === 'string' ? v : '';
          const opts = simple[r.id] ?? [];
          if (r.id === 'urine') {
            return <div className="qrow col" key={r.id}><div className="ql">{r.label}</div><UrineInput value={sv} onChange={x => set(r.id, x)} slot={slot} weightKg={weightKg} events={events} /></div>;
          }
          if (r.id === 'stool') {
            return <div className="qrow col" key={r.id}><div className="ql">{r.label}</div><div>
              <StoolPicker score={stoolScoreOf(sv)} onPick={n => set(r.id, n == null ? '' : stoolValue(n))} />
              <div className="seg" style={{ marginTop: 8 }}>
                <button type="button" className={isPmNo(sv) ? 'on' : ''} onClick={() => set(r.id, isPmNo(sv) ? '' : PM_NO)}>{PM_NO}</button>
                {opts.map(x => <button key={x} type="button" className={sv === x ? 'on' : ''} onClick={() => set(r.id, sv === x ? '' : x)}>{x}</button>)}
              </div>
            </div></div>;
          }
          if (r.id === 'mucosa') {
            const m = parseMucosa(sv);
            const setM = (mu: string, crt: string) => set(r.id, formatMucosa(mu, crt));
            return <div className="qrow col" key={r.id}><div className="ql">{r.label}</div><div>
              <div className="muted small" style={{ marginBottom: 6 }}>Слизистые</div>
              <div className="swgrid">{mucosaList.map(x => <button key={x.name} className={`swb ${m.mucosa === x.name ? 'on' : ''}`} onClick={() => setM(m.mucosa === x.name ? '' : x.name, m.crt)}><i style={{ background: x.color }} />{x.name}</button>)}</div>
              {mucosaList.length === 0 && <Field label="Слизистые (текст)" value={m.mucosa} onChange={x => setM(x, m.crt)} />}
              <div className="muted small" style={{ margin: '12px 0 6px' }}>СНК (капиллярное наполнение)</div>
              <div className="crt">{CRT_OPTIONS.map(c => <button key={c} className={m.crt === c ? 'on' : ''} onClick={() => setM(m.mucosa, m.crt === c ? '' : c)}>{c}</button>)}</div>
              {canClear && <div className="muted small" style={{ marginTop: 8 }}>Прошлое: {p} <button className="link" style={{ minHeight: 0 }} onClick={() => clear(r.id)}>не переносить ×</button></div>}
              {!canClear && isEmptyValue(v) && p && <div className="muted small" style={{ marginTop: 8 }}>Прошлое: {p}</div>}
            </div></div>;
          }
          const pmOn = (yes: boolean) => r.kind === 'pm' && (yes ? isPmYes(sv) : isPmNo(sv));
          const chosen = r.kind === 'pm' ? (isPmYes(sv) || isPmNo(sv) || opts.includes(sv)) : opts.includes(sv);
          return <div className="qrow" key={r.id}><div className="ql">{r.label}{r.unit && <small>{r.unit}</small>}</div>
            {r.kind === 'pm' || (r.id === 'mental' && opts.length > 0)
              ? <div>
                  <div className="seg">{r.kind === 'pm' ? <>
                    <button className={pmOn(true) ? 'on' : ''} onClick={() => set(r.id, pmOn(true) ? '' : PM_YES)}>{PM_YES}</button>
                    <button className={pmOn(false) ? 'on' : ''} onClick={() => set(r.id, pmOn(false) ? '' : PM_NO)}>{PM_NO}</button>
                  </> : null}
                  {opts.map(x => <button key={x} className={sv === x ? 'on' : ''} onClick={() => set(r.id, sv === x ? '' : x)}>{x}</button>)}</div>
                  {sv && !chosen && <div className="muted small" style={{ marginTop: 6 }}>Сейчас: {showPm(sv)}</div>}
                  {canClear && <div className="muted small" style={{ marginTop: 6 }}>Прошлое: {showPm(p)} <button className="link" style={{ minHeight: 0 }} onClick={() => clear(r.id)}>не переносить ×</button></div>}
                </div>
              : <Field label={r.label} value={sv} placeholder={p} inputMode={r.kind === 'num' ? (r.decimal ? 'decimal' : 'numeric') : 'text'} onChange={x => set(r.id, x)} onClear={canClear ? () => clear(r.id) : undefined} />}
          </div>;
        })}
      </div>
      <Field label="Заметка к этому часу" value={note} onChange={setNote} wide />
      <MeLine />
      <div className="actions"><button className="btn sec" disabled={!me} onClick={() => save(true)}>Сохранить и след. час</button><button className="btn pri" disabled={!me} onClick={() => save(false)}>Сохранить</button></div>
    </Sheet>
  );
}

function VolumeLine({ vol, emptyUnit }: { vol: Volume | null; emptyUnit?: boolean }) {
  if (emptyUnit) return <div className="muted small w">Единица CRI в справочнике не указана — объём не считаю.</div>;
  if (!vol) return null;
  if (!vol.ok) return <div className="muted small w">{vol.reason}</div>;
  return <div className="info w dose-vol">Объём: <b>{vol.text}</b></div>;
}

export function MarkSheet({ day, task, rxs, events, weightKg, now, win, onClose, onNext }: { day: PatientDay; task: Task; rxs: Prescription[]; events: MarkEvent[]; weightKg: number | null; now: Date; win: number | null; onClose: () => void; onNext: (t: Task) => void }) {
  const [me] = useInitials();
  const drugs = useRefList('drugs');
  const rx = rxs.find(r => r.id === task.rowId)!;
  const st = stateOf(task, day, rxs, events, now, win);
  const last = events.filter(e => e.kind === 'rx' && e.rowId === task.rowId && e.slot === task.slot).sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
  const [mode, setMode] = useState<'done' | 'skipped'>('done');
  const [time, setTime] = useState(hhmm(now)); const [dose, setDose] = useState(''); const [unit, setUnit] = useState(isTabletUnit(rx.concUnit) ? 'таб' : 'мл'); const [reason, setReason] = useState('');
  const [err, setErr] = useState(''); const [toast, setToast] = useState('');
  const closed = st === 'done' || st === 'skipped';
  const drug = drugs.find(x => x.name.toLowerCase() === rx.drug.trim().toLowerCase());
  const prescribed = rxVolume(rx, weightKg, drug);
  const fact = mode === 'done' && unit !== 'мл' && unit !== 'таб' ? givenVolume(dose, unit, rx.concentration, rx.concUnit) : null;
  const confirm = async () => {
    const e = validateMark({ status: mode, reason, authorInitials: me, dose: doseWithUnit(dose, unit) }); if (e) { setErr(e); return; }
    if (mode === 'done' && !/^([01]?\d|2[0-3]):[0-5]\d$/.test(time)) { setErr('Время в формате ЧЧ:ММ'); return; }
    try {
      const ev = await addEvent({ patientDayId: day.id, kind: 'rx', rowId: rx.id, slot: task.slot, time: timeNearSlot(day.date, task.slot, time).toISOString(),
        value: mode === 'done' ? doseWithUnit(dose, unit) : null, status: mode, reason: mode === 'skipped' ? reason.trim() : undefined, authorInitials: me });
      const next = nextRxInHour(task, day, rxs, [...events, ev], now, win);
      if (next) { setToast(`Дальше: ${rxs.find(r => r.id === next.rowId)?.drug}`); setDose(''); setReason(''); setMode('done'); setErr(''); onNext(next); }
      else onClose();
    } catch (er) {
      setErr(er instanceof Error ? er.message : String(er));
    }
  };
  const voidMark = async () => {
    if (!me) { setErr('Выберите инициалы'); return; }
    try { await addEvent({ patientDayId: day.id, kind: 'rx', rowId: rx.id, slot: task.slot, time: clockIso(), value: null, status: 'void', authorInitials: me }); }
    catch (er) { setErr(er instanceof Error ? er.message : String(er)); }
  };
  return (
    <Sheet key={task.rowId + task.slot} title={`${rx.drug} · ${hourLabel(task.slot)}:00`} onClose={onClose}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 12 }}><Dot st={st} /><b style={{ fontSize: 17 }}>{STATE_LABEL[st] || 'не запланировано'}</b></div>
      <div className="info"><RxLine rx={rx} volume={prescribed?.ok ? prescribed.text : null} />
        <div className="muted small">Назначил: {rx.prescribedBy} · вес дня: {weightKg ? `${String(weightKg).replace('.', ',')} кг` : 'не внесён'}</div>
        {prescribed?.ok && <div style={{ marginTop: 6 }}>К введению: <b>{prescribed.text}</b></div>}
        {prescribed && !prescribed.ok && <div className="muted small" style={{ marginTop: 6 }}>{prescribed.reason}</div>}</div>
      {rx.awaitingDoctorConfirm && !rx.cancelledAt ? <>
        <div className="rx-confirm-box" style={{ marginTop: 12 }}>
          <div><b>Назначение ждёт подтверждения врача</b><div className="muted small">Перенесено с прошлого дня. Отметить выполнение нельзя, пока врач не подтвердит.</div></div>
        </div>
        <NeedInitials />
        {err && <div className="err">{err}</div>}
        <MeLine />
        <div className="actions"><button className="btn pri" disabled={!me} onClick={async () => { try { await confirmRxByDoctor(rx, day.id, me); setErr(''); } catch (e) { setErr(e instanceof Error ? e.message : String(e)); } }}>Подтвердить (врач)</button></div>
      </> : closed && last ? <>
        <div className="info" style={{ marginTop: 10 }}>
          {last.status === 'done' ? <>Сделано в <b>{hhmm(last.time)}</b> · <b>{last.authorInitials}</b>{last.value ? <> · {String(last.value)}</> : null}{last.rxGiven ? <div className="muted small" style={{ marginTop: 4 }}>{[last.rxGiven.drug, [last.rxGiven.dose, last.rxGiven.doseUnit].filter(Boolean).join(' '), last.rxGiven.route].filter(Boolean).join(' · ')}</div> : null}</>
            : <>Пропущено · <b>{last.authorInitials}</b> · причина: <b>{last.reason}</b></>}
        </div>
        <NeedInitials />
        {err && <div className="err">{err}</div>}
        <div className="actions"><button className="btn danger" disabled={!me} onClick={voidMark}>Отменить отметку</button></div>
      </> : <>
        <div className="seg status" style={{ marginTop: 14 }}>
          <button className={mode === 'done' ? 'on ok' : ''} onClick={() => setMode('done')}>✓ Сделано</button>
          <button className={mode === 'skipped' ? 'on skip' : ''} onClick={() => setMode('skipped')}>– Пропущено</button>
        </div>
        <div className="fields" style={{ marginTop: 12 }}>
          {mode === 'done' ? <>
            <Field label="Время, ЧЧ:ММ" value={time} inputMode="numeric" onChange={x => { setTime(normTime(x)); setErr(''); }} />
            <div className="field dosef"><label>Факт. доза (обязательно)</label><div className="dose"><input value={dose} inputMode="decimal" onChange={e => { setDose(e.target.value); setErr(''); }} placeholder={prescribed?.ok && prescribed.per === 'dose' && unit === 'мл' ? formatMl(prescribed.ml) : unit} /><span className="unit">{unit}</span></div></div>
            {prescribed?.ok && prescribed.per === 'dose' && <div className="w"><button type="button" className="link" onClick={() => { setUnit('мл'); setDose(formatMl(prescribed.ml)); setErr(''); }}>Вписать {prescribed.text}</button></div>}
            {fact?.ok && <div className="info w">По введённой дозе: <b>{fact.text}</b></div>}
            {fact && !fact.ok && <div className="muted small w">{fact.reason}</div>}
            <div className="w"><div className="seg">{['мл', 'мг', 'мкг', 'ЕД', 'таб'].map(u => <button key={u} className={unit === u ? 'on' : ''} onClick={() => setUnit(u)}>{u}</button>)}</div></div>
            {unit === 'таб' && <div className="w"><div className="seg">{TAB_FRACTIONS.map(t => <button key={t} className={dose.trim() === t ? 'on' : ''} onClick={() => { setDose(t); setErr(''); }}>{t}</button>)}</div></div>}
          </> : <Field label="Причина (обязательно)" value={reason} onChange={x => { setReason(x); setErr(''); }} wide autoFocus />}
        </div>
        <NeedInitials />
        {mode === 'done' && !dose.trim() && <div className="muted small" style={{ marginTop: 8 }}>Укажите фактическую дозу или объём</div>}
        {err && <div className="err">{err}</div>}
        <MeLine />
        <div className="actions"><button className={`btn ${mode === 'done' ? 'ok' : 'skip'}`} disabled={!me || (mode === 'done' && !dose.trim())} onClick={confirm}>Подтвердить</button></div>
      </>}
      {toast && <Toast text={toast} onDone={() => setToast('')} />}
    </Sheet>
  );
}

export function LabSheet({ day, slot, events, onClose }: { day: PatientDay; slot: number; events: MarkEvent[]; onClose: () => void }) {
  const [me] = useInitials();
  const cur = events.filter(e => e.kind === 'lab' && e.slot === slot).sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
  const [v, setV] = useState(cur && cur.status !== 'void' ? String(cur.value ?? '') : '');
  const [comment, setComment] = useState(cur && cur.status !== 'void' ? (cur.labComment ?? '') : '');
  const [photo, setPhoto] = useState(false);
  const panels = cur && cur.status !== 'void' ? cur.labs ?? [] : [];
  const patient = useLiveQuery(() => db.patients.get(day.patientId), [day.patientId]);
  const out = panels.some(p => labPanelOutOfRef(p, patient?.species));
  const save = async () => {
    await addEvent({
      patientDayId: day.id, kind: 'lab', rowId: 'labs', slot, time: clockIso(), value: v.trim(), status: v.trim() ? 'done' : 'void', authorInitials: me,
      ...(v.trim() && panels.length ? { labs: panels } : {}),
      ...(v.trim() && comment.trim() ? { labComment: comment.trim() } : {}),
    });
    onClose();
  };
  if (photo) return <LabPhotoSheet day={day} slot={slot} cur={cur} onClose={() => setPhoto(false)} onSaved={onClose} />;
  return (
    <Sheet title={`Анализы · ${hourLabel(slot)}:00`} onClose={onClose} wide={panels.length > 0}>
      <NeedInitials />
      <div className="actions" style={{ marginTop: 0, marginBottom: 12 }}><button className="btn pri" onClick={() => setPhoto(true)}>Анализы по фото</button></div>
      {panels.length > 0 && <div className="labsaved">{panels.map((p, i) => <div key={i} className={`lb-sheet-block ${labPanelOutOfRef(p, patient?.species) ? 'lab-oor' : ''}`}><LabBlank m={buildLabBlank(p, { patientName: patient?.name, species: patient?.species, age: ageText(patient, day.date), fallbackTime: cur?.time })} /></div>)}</div>}
      {out && <div className="banner" role="status">Есть результат за пределами референса. Напишите короткий комментарий врача. Без комментария запись сохранится, но останется помеченной.</div>}
      {cur && labEventNeedsComment(cur, patient?.species) && <div className="banner">Запись помечена: нет комментария к результату вне референса.</div>}
      <Field label="Что взято / результат" value={v} onChange={setV} autoFocus={!panels.length} />
      {out && <Field label="Комментарий врача (можно пропустить)" value={comment} onChange={setComment} wide />}
      {cur?.labComment && !out ? <div className="muted small">Комментарий: {cur.labComment}</div> : null}
      <MeLine />
      <div className="actions"><button className="btn pri" disabled={!me} onClick={save}>Сохранить</button></div>
    </Sheet>
  );
}

const BLOCKS = {
  infusion: { title: 'Инфузия', fields: [['solution', 'Раствор'], ['additives', 'Добавки']] },
  diet: { title: 'Диета', fields: [['diet', 'Диета'], ['dailyVolume', 'Сут. объём'], ['feedings', 'Кол-во кормлений'], ['portion', 'Порция'], ['percentRer', '% от сут. N'], ['water', 'Вода']] },
} as const;
export function BlockSheet({ day, block, weightKg, onClose }: { day: PatientDay; block: 'infusion' | 'diet'; weightKg: number | null; onClose: () => void }) {
  const [me] = useInitials(); const cfg = BLOCKS[block];
  const [f, setF] = useState<Record<string, string>>({ ...day[block] });
  const drugs = useRefList('drugs');
  const patient = useLiveQuery(() => db.patients.get(day.patientId), [day.patientId]);
  const rxs = useLiveQuery(() => db.prescriptions.where('patientDayId').equals(day.id).toArray(), [day.id]) ?? [];
  const [err, setErr] = useState('');
  const save = async () => {
    if (block === 'infusion' && (f.rate ?? '').trim()) {
      const miss = requireRateUnit(f.rateUnit);
      if (miss) { setErr(miss); return; }
    }
    await updateWithLog(db.days, cfg.title.toLowerCase(), day.id, day, { [block]: f } as Partial<PatientDay>, me); onClose();
  };
  const ml = block === 'infusion' ? infusionMlPerHour(f.rate ?? '', f.rateUnit ?? '', weightKg) : null;
  const criHints = block === 'infusion' ? [...new Set(rxs.filter(r => !r.cancelledAt && (r.freqKind === 'cri' || r.frequency.toLowerCase() === 'cri')).map(r => {
    const d = drugs.find(x => x.name.toLowerCase() === r.drug.trim().toLowerCase());
    return d ? drugDoseHint(d, 'cri', patient?.species, day.normGroup) : null;
  }).filter((x): x is string => !!x))] : [];
  return (
    <Sheet title={cfg.title} onClose={onClose}>
      <NeedInitials />
      <div className="fields">
        {block === 'infusion' && <>
          <Field label="Раствор" value={f.solution ?? ''} onChange={v => setF({ ...f, solution: v })} wide />
          <Field label="Скорость (число)" value={f.rate ?? ''} inputMode="decimal" className="big" onChange={v => setF({ ...f, rate: v.replace(/[^\d.,]/g, '') })} />
          <div className="field"><label>Единица скорости</label><div className="seg" style={{ marginTop: 4 }}>{INFUSION_UNITS.map(u => <button key={u} className={f.rateUnit === u ? 'on' : ''} onClick={() => setF({ ...f, rateUnit: f.rateUnit === u ? '' : u })}>{u}</button>)}</div></div>
          {ml != null && <div className="info w">≈ {String(ml).replace('.', ',')} мл/ч при весе дня {String(weightKg).replace('.', ',')} кг</div>}
          {criHints.map(h => <div key={h} className="info w">{h}</div>)}
          <Field label="Добавки" value={f.additives ?? ''} onChange={v => setF({ ...f, additives: v })} wide />
        </>}
        {block === 'diet' && cfg.fields.map(([k, l], i) => <Field key={k} label={l} value={f[k] ?? ''} onChange={v => setF({ ...f, [k]: v })} wide={i === 0} />)}
      </div>
      {err && <div className="err">{err}</div>}
      <MeLine />
      <div className="actions"><button className="btn pri" disabled={!me} onClick={save}>Сохранить</button></div>
    </Sheet>
  );
}

export function CloseDaySheet({ day, events, onClose }: { day: PatientDay; events: MarkEvent[]; onClose: () => void }) {
  const [me] = useInitials();
  const notes = statusNotesOf(events.filter(e => e.kind === 'note'));
  const gaps = dayCloseGaps(day, notes);
  const [err, setErr] = useState('');
  const close = async () => {
    if (!me) { setErr('Выберите инициалы'); return; }
    try { await closeDayDocs(day, me); onClose(); } catch (e) { setErr(e instanceof Error ? e.message : String(e)); }
  };
  return (
    <Sheet title="Закрыть сутки" onClose={onClose}>
      <NeedInitials />
      {day.docClosedAt ? <div className="info">Сутки уже закрыты по документации{day.docClosedBy ? ` · ${day.docClosedBy}` : ''}.</div> : null}
      {gaps.length ? (
        <div className="banner" role="status">
          Не хватает: {gaps.map(g => g.label).join(', ')}. Закрыть сутки можно и с пропусками — это только предупреждение.
        </div>
      ) : <div className="info">Дневник, диагноз, план и рекомендации заполнены.</div>}
      <div className="muted small" style={{ marginTop: 8 }}>Диагноз: {dayDiagnosisText(day) || '—'}</div>
      {err && <div className="err">{err}</div>}
      <MeLine />
      <div className="actions">
        <button className="btn sec" onClick={onClose}>Не закрывать</button>
        {!day.docClosedAt && <button className="btn pri" disabled={!me} onClick={() => void close()}>{gaps.length ? 'Закрыть с пропусками' : 'Закрыть сутки'}</button>}
      </div>
    </Sheet>
  );
}
