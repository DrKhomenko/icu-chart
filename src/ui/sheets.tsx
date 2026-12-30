import { blockedForBilling, futureTimeText, futureTimeConfirmed, futureWarningFor } from '../core/futureTime';
import { DraftCancelledError } from '../db/failedWrites';
import { formatProcMarkValue, formatProcMl, isProcedure, PROCEDURE_PRESETS, procTotalMl } from '../core/procedures';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { applyReference, latestNorms, setLastRoute } from '../db/db';
import { CRT_OPTIONS, rxLine, doseWithUnit, formatMucosa, infusionMlPerHour, INFUSION_UNITS, initialRoute, isPmNo, isPmYes, parseMucosa, PM_NO, PM_YES, showPm, visibleRoutes } from '../core/lists';
import { FREQ_KIND_LABEL, freqByLabel, freqMaxSlots, freqSlots, tapHour, type Freq } from '../core/freq';
import { flagsFor, groupLabel, groupOf, NORM_GROUPS, defaultGroup, type NormGroup } from '../core/norms';
import { cancelFutureTimeConfirmation, confirmFutureTime, addEvent, addStatusNote, voidStatusNote, db, nowIso, saveSingleMon, updateWithLog, uuid, deviceId, voidSingleMon, voidMonSlot, type CancelReason, type MarkEvent, type Patient, type PatientDay, type Prescription } from '../db/db';
import { calcDiuresisMlKgH, formatUrineValue, parseUrine, prevUrineSlot } from '../core/urine';
import { applyCourseEdit, askManualBilling, rxsOnDay, cancelCourseFrom, confirmRxByDoctor, ensureCoursesForPatient, setRxBilled } from '../db/courseApply';
import { COURSE_MAX, COURSE_PRESETS, courseCounterText, isMultiDayCourse, parseCourseInput, slotsToClockHours } from '../core/course';
import { clinicNear, clinicLocale, HOURS, hhmm, hourLabel, SLOTS, slotStart, slotsEvery, slotIndexOf } from '../core/day';
import { MON_ROWS, MON_ROW_BY_ID, SPECIES, STATUSES } from '../core/rows';
import { isEmptyValue, previousValues, type MonValue } from '../core/carry';
import { errorText } from './errorText';
import { calcMap, makeBp } from '../core/vitals';
import { afterCancellation, FUTURE_MARK_ERR, futureMark, parseWeight, validateMark } from '../core/validate';
import { discontinuedDose, inactiveDose, monSlots, nextRxInHour, stateOf, type Task } from '../core/compute';
import { STATE_LABEL } from '../core/state';
import { clockIso, clockNow } from '../core/clock';
import { FEED_LEGACY_ROW, hasLegacyFeeding, FEED_MON_ROW, FEED_OVERRIDE_NOTE, feedBanAt, feedBanInSlot, feedBanLabel, liftFeedBan, setFeedBan } from '../core/feeding';
import { validateBirth } from '../core/age';
import { drugDoseHint, type Drug } from '../core/reference';
import { drugMatches, matchedSynonym } from '../core/drugAdded';
import { isOffFormularyName, normalizeDrugName, OFF_FORMULARY_LABEL } from '../core/formulary';
import { CONC_UNITS, FIXED_ML_UNIT, formatTabQty, isFixedMlUnit, isTabletUnit, parseTabQty, TAB_FRACTIONS, TABLET_UNIT, tabMg, tabMismatch } from '../core/tablets';
import { doseUnitForConc, doseUnitOf, doseVolume, formatMl, givenVolume, rxVolume, prescribedMarkDose, fractionalDoseInput, MARK_FRACTIONS, unitFitsConc, type Volume } from '../core/volume';
import { Field, InitialsPicker, Sheet, StaffPick, Toast, useInitials, useRefList, useSaveGuard } from './common';
import { Dot, RxLine } from './DayScreen';
import { LabFormSheet } from './LabFormSheet';
import { LAB_KINDS, type LabKind } from '../core/labCatalog';
import { buildEnoteLabsPayload, sendEnoteLabs } from '../core/enoteLabs';
import { patientAdmissionStatus, type PatientAdmissionStatus } from '../core/patientMeta';
import type { PatientCardDraft } from '../core/patientCardOcr';
import { PatientPhotoFill, photoFieldClass, type PhotoFieldKey, type PhotoFieldMap } from './PatientPhotoFill';
import { buildLabBlank } from '../core/labBlank';
import { ageText } from '../core/age';
import { LabBlank } from './LabBlank';
import { completeOrder } from '../db/orders';
import { hm, liveOrders, orderState } from '../core/orders';
import { ORDER_STATE_LABEL } from './OrderSheets';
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
  const [saving, guard] = useSaveGuard();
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
          <button type="button" className="btn" disabled={!me || !note.trim() || saving} onClick={guard(save)}>Добавить</button>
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
  return clinicNear(slotStart(dayKey, slot), hm);
}

export function HeaderSheet({ day, patient, onClose }: { day: PatientDay; patient?: Patient; onClose: () => void }) {
  const [me] = useInitials();
  const [f, setF] = useState({ date: day.date, hospitalDay: day.hospitalDay, doctor: day.doctor, problems: day.problems, status: day.status, attention: day.attention,
    normGroup: day.normGroup ?? '', cType: day.catheter.type, cSize: day.catheter.size, cPlaced: day.catheter.placedOn,
    cPlace: day.catheter.placement === 'new' || day.catheter.placement === 'replace' ? day.catheter.placement : '',
    cBy: day.catheter.placedBy ?? '', ward: (patient?.ward && (patient.ward === 'cats' || patient.ward === 'dogs' || patient.ward === 'infectious') ? patient.ward : '') as WardId | '',
    code: patient?.code ?? '', name: patient?.name ?? '', species: patient?.species ?? '',
    birthDate: patient?.birthDate ?? '', ageYears: patient?.ageYears ?? '', ageMonths: patient?.ageMonths ?? '', ownerName: patient?.ownerName ?? '', ownerPhone: patient?.ownerPhone ?? '', admissionStatus: patientAdmissionStatus(patient) as PatientAdmissionStatus, diet: day.diet.diet, chronic: day.chronic ?? '', allergies: day.allergies ?? '' });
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
      catheter }, me);
    if (patient) {
      // Дата рождения важнее приблизительного возраста; приблизительный хранится с датой ввода, чтобы возраст шёл дальше.
      const approx = f.birthDate ? { ageYears: '', ageMonths: '', ageAsOf: '' }
        : { ageYears: f.ageYears.trim(), ageMonths: f.ageMonths.trim(), ageAsOf: (f.ageYears.trim() || f.ageMonths.trim()) ? (f.ageYears.trim() === (patient.ageYears ?? '') && f.ageMonths.trim() === (patient.ageMonths ?? '') ? (patient.ageAsOf ?? f.date) : f.date) : '' };
      await updateWithLog(db.patients, 'пациент', day.id, patient, { code: f.code, name: f.name, species: f.species, birthDate: f.birthDate, ownerName: f.ownerName.trim(), ownerPhone: f.ownerPhone.trim(), status: f.admissionStatus, ward: f.ward, ...approx }, me);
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
        <Field label="Внимание" value={f.attention} onChange={s('attention')} wide />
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
  const [saving, guard] = useSaveGuard();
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
      <div className="actions"><button className="btn pri" disabled={saving} onClick={guard(save)}>Сохранить вес</button></div>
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

function CancelReasonButtons({ disabled, onCancel }: { disabled?: boolean; onCancel: (reason: CancelReason) => void }) {
  return <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 220px), 1fr))', gridAutoRows: '1fr', gap: 10, flex: '1 1 100%' }}>
    {([
      ['entered_in_error', 'Назначено ошибочно', 'как будто не назначали'],
      ['discontinued', 'Отменено врачом', 'пропущенные дозы останутся видны'],
    ] as const).map(([reason, label, hint]) => (
      <div key={reason} style={{ display: 'flex', flexDirection: 'column', gap: 4, minWidth: 0 }}>
        <button className="btn sec" style={{ minWidth: 44, minHeight: 44, display: 'flex', justifyContent: 'center', textAlign: 'center', fontSize: 16, padding: '8px 12px', whiteSpace: 'normal' }} disabled={disabled} onClick={() => onCancel(reason)}>{label}</button>
        <span className="muted small" style={{ textAlign: 'center' }}>{hint}</span>
      </div>
    ))}
  </div>;
}

export function RxSheet({ day, rx, species, weightKg, onClose }: { day: PatientDay; rx?: Prescription; species?: string; weightKg?: number | null; onClose: () => void }) {
  const [saving, guard] = useSaveGuard();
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
  // null — не трогали: берём сохранённую единицу назначения (если есть).
  const [doseUnitPick, setDoseUnitPick] = useState<string | null>(null);
  const chosenUnit = doseUnitPick ?? rx?.doseUnit ?? '';
  const unitForKind = (u: string) => !u ? '' : kind === 'cri' ? (/\/(ч|мин|сут)$/.test(u) ? u : u + '/ч') : u.replace(/\/(ч|мин|сут)$/, '');
  const [ownerSupply, setOwnerSupply] = useState(!!rx?.ownerSupply);
  const [billed, setBilled] = useState(!!rx?.billed && !rx?.ownerSupply);
  const billingEvents = useLiveQuery(() => rx ? db.events.where('patientDayId').anyOf([...new Set([day.id, rx.patientDayId])]).toArray() : Promise.resolve([] as MarkEvent[]), [rx?.id, day.id], [] as MarkEvent[]);
  const billingWarning = rx ? futureWarningFor([rx], billingEvents ?? []) : '';
  const [requireDoctorConfirm, setRequireDoctorConfirm] = useState(!!rx?.courseRequireDoctorConfirm);
  const [confirmCancel, setConfirmCancel] = useState(false);
  const [moreRoutes, setMoreRoutes] = useState(false);
  const [duplicate, setDuplicate] = useState<{ rx: Prescription; resolve: (yes: boolean) => void } | null>(null);
  const [addedToRef, setAddedToRef] = useState('');
  const [drugFocus, setDrugFocus] = useState(false);
  const s = (k: keyof typeof f) => (v: string) => setF({ ...f, [k]: v });
  const noSlots = kind === 'prn' || kind === 'cri';
  const curFreq = freqByLabel(freqs, f.frequency);
  const maxSlots = curFreq ? freqMaxSlots(curFreq) : null;
  const tooManySlots = !noSlots && maxSlots != null && maxSlots > 0 && slots.length > maxSlots;
  const ok = f.drug.trim() && f.prescribedBy.trim() && (slots.length > 0 || noSlots) && !tooManySlots && me;
  const pickFreq = (fr: Freq, hour: number | null) => { setKind(fr.kind); setF(x => ({ ...x, frequency: fr.label })); setSlots(freqSlots(fr, hour)); };
  const toggle = (i: number) => setSlots(slots.includes(i) ? slots.filter(x => x !== i) : [...slots, i].sort((a, b) => a - b));
  const save = async () => {
    let billingApproval = '';
    if (rx && !ownerSupply && billed && !rx.billed) {
      const approval = await askManualBilling(rx, day.id);
      if (approval === null) return;
      billingApproval = approval;
    }
    setLastRoute(f.route);
    const tab = isTabletUnit(f.concUnit);
    // Таблетки: мг и число таблеток вместо мг/кг; остальные препараты — как раньше.
    const fixedMl = isFixedMlUnit(f.concUnit);
    const tab0 = isTabletUnit(f.concUnit) || isFixedMlUnit(f.concUnit);
    const pickedDrugNow = drugs.find(x => x.name.toLowerCase() === f.drug.trim().toLowerCase());
    const savedUnit = unitForKind(chosenUnit);
    const data = { ...f, drug: f.drug.trim(), doseUnit: tab0 ? undefined : (savedUnit || doseUnitOf({ freqKind: kind, frequency: f.frequency, concUnit: f.concUnit }, pickedDrugNow) || undefined), concentration: fixedMl ? '' : f.concentration, windowMin: Number(f.windowMin) || null, freqKind: kind, slots,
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
      if (!ownerSupply && billed !== !!rx.billed) await setRxBilled(rx, day.id, billed, me, billingApproval);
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
      const [allRxs, allDays] = await Promise.all([db.prescriptions.toArray(), db.days.toArray()]);
      const dose = (v: string | undefined) => {
        const x = (v ?? '').trim();
        const n = Number(x.replace(',', '.'));
        return x && Number.isFinite(n) ? String(n) : x;
      };
      const same = rxsOnDay(day, allRxs, allDays).find(r =>
        !r.cancelledAt && !isProcedure(r) &&
        new Date(rec.createdAt).getTime() - new Date(r.createdAt).getTime() <= 60000 &&
        normalizeDrugName(r.drug) === normalizeDrugName(rec.drug) &&
        r.route.trim().toLowerCase() === rec.route.trim().toLowerCase() &&
        dose(r.doseMgKg) === dose(rec.doseMgKg) && dose(r.doseMg) === dose(rec.doseMg) && dose(r.tabQty) === dose(rec.tabQty) &&
        (!rec.doseMgKg.trim() || doseUnitOf(r, pickedDrugNow) === doseUnitOf(rec, pickedDrugNow)) &&
        isFixedMlUnit(r.concUnit) === isFixedMlUnit(rec.concUnit) && isTabletUnit(r.concUnit) === isTabletUnit(rec.concUnit));
      if (same && !await new Promise<boolean>(resolve => setDuplicate({ rx: same, resolve }))) return;
      await db.prescriptions.add(rec);
      await db.edits.add({ id: uuid(), entity: 'назначение', entityId: rec.id, patientDayId: day.id, field: 'создано', oldValue: '', newValue: rec.drug, authorInitials: me, at: nowIso(), deviceId: deviceId() });
      if (isMultiDayCourse(rec)) await ensureCoursesForPatient(day.patientId, freqs);
    }
    onClose();
  };
  const cancelRx = async (reason: CancelReason) => { if (!rx) return; await cancelCourseFrom(rx, day, me, undefined, reason); onClose(); };
  return (
    <Sheet title={rx ? rx.drug : 'Новое назначение'} onClose={onClose}>
      {rx?.cancelledAt && <div className="info" style={{ marginBottom: 12 }}>Отменено {clinicLocale(new Date(rx.cancelledAt), { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })} · {rx.cancelledBy}</div>}
      {rx?.awaitingDoctorConfirm && !rx.cancelledAt && (
        <div className="rx-confirm-box" style={{ marginBottom: 12 }}>
          <div><b>Ждёт подтверждения врача</b><div className="muted small">Назначение перенесено с прошлого дня. Выполнение заблокировано до подтверждения.</div></div>
          <button type="button" className="btn pri sm" disabled={!me} onClick={async () => { await confirmRxByDoctor(rx, day.id, me); onClose(); }}>Подтвердить (врач)</button>
        </div>
      )}
      {rx?.confirmedAt && !rx.awaitingDoctorConfirm && (
        <div className="muted small" style={{ marginBottom: 8 }}>Подтверждено врачом · {hhmm(rx.confirmedAt)} · {rx.confirmedBy}</div>
      )}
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
            if (changed) setDoseUnitPick('');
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
          const unit = unitForKind(chosenUnit) || doseUnitOf({ freqKind: kind, frequency: f.frequency, concUnit: f.concUnit }, pickedDrug);
          const unitOpts: string[] = mode === 'cri' ? ['мг/кг/ч', 'мкг/кг/мин', 'мкг/кг/ч', 'Ед/кг/ч', 'мэкв/кг/ч', 'мл/кг/ч'] : ['мг/кг', 'мкг/кг', 'Ед/кг', 'мэкв/кг', 'мл/кг'];
          if (unit && !unitOpts.includes(unit)) unitOpts.push(unit);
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
              {!addedToRef && isOffFormularyName(f.drug, drugs, f) ? (
                <div className="info w" style={{ marginTop: 6, display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
                  <span>Нет в справочнике (сохранится с меткой «{OFF_FORMULARY_LABEL}»).</span>
                  <button type="button" className="btn sec sm" disabled={!me} onClick={addOffFormularyToRef}>+ Добавить в справочник</button>
                </div>
              ) : null}
            </div>
            <div className="w">
              <div className="muted small" style={{ margin: '0 2px 6px' }}>Форма дозирования</div>
              <div className="seg">
                <button type="button" className={!dosingTab && !dosingFixedMl ? 'on' : ''} onClick={() => setF({ ...f, concUnit: dosingTab || dosingFixedMl ? 'мг/мл' : f.concUnit })}>По весу</button>
                <button type="button" className={dosingTab ? 'on' : ''} onClick={() => setF({ ...f, concUnit: TABLET_UNIT })}>Таблетки (мг/таб)</button>
                <button type="button" className={dosingFixedMl ? 'on' : ''} onClick={() => setF({ ...f, concUnit: FIXED_ML_UNIT })}>Фикс. объём (мл)</button>
              </div>
            </div>
            {!dosingFixedMl && <>
              <Field label="Концентрация" value={f.concentration} inputMode="decimal" onChange={s('concentration')} />
              <div className="field"><label>Единица</label><select value={f.concUnit} onChange={e => {
                const cu = e.target.value;
                s('concUnit')(cu);
                const cur = unitForKind(chosenUnit) || doseUnitOf({ freqKind: kind, frequency: f.frequency, concUnit: f.concUnit }, pickedDrug);
                // Совместимую единицу (например, мкг/кг при мг/мл) оставляем, иначе — по новой концентрации.
                if (!unitFitsConc(cur, cu)) setDoseUnitPick(doseUnitForConc(cu, kind === 'cri'));
              }}>{[...CONC_UNITS, ...(f.concUnit && !(CONC_UNITS as readonly string[]).includes(f.concUnit) ? [f.concUnit] : [])].map(u => <option key={u}>{u}</option>)}</select></div>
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
                <div className="field"><label>Единица дозы</label><select style={{ fontSize: 16 }} value={unit} onChange={e => setDoseUnitPick(e.target.value)}>{!unit && <option value="">—</option>}{unitOpts.map(u => <option key={u}>{u}</option>)}</select></div>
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
      {rx && !rx.cancelledAt && !ownerSupply && billingWarning && <div className="banner" role="alert"><b>{billingWarning}</b><div>Ручное списание потребует подтверждения.</div></div>}
      <MeLine />
      <div className="actions sticky-actions">
        {rx && !rx.cancelledAt && (confirmCancel
          ? <CancelReasonButtons disabled={!me} onCancel={cancelRx} />
          : <button className="btn danger" onClick={() => setConfirmCancel(true)}>{rx && isMultiDayCourse(rx) ? "Отменить с этих суток" : "Отменить назначение"}</button>)}
        {duplicate && <div className="info" role="alert" style={{ flexBasis: '100%' }}>
          <div style={{ marginBottom: 8 }}>Уже назначено: {duplicate.rx.drug} · {rxLine(duplicate.rx)} — в {hhmm(duplicate.rx.createdAt)}, {duplicate.rx.prescribedBy}. Добавить ещё одно?</div>
          <div className="actions" style={{ marginTop: 0 }}>
            <button type="button" className="btn pri" onClick={() => { setDuplicate(null); duplicate.resolve(false); }}>Не добавлять</button>
            <button type="button" className="btn sec" onClick={() => { setDuplicate(null); duplicate.resolve(true); }}>Добавить ещё одно</button>
          </div>
        </div>}
        {!rx?.cancelledAt && <button className="btn pri" disabled={!ok || saving} onClick={guard(save)}>Сохранить</button>}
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
  const [saving, guard] = useSaveGuard();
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
    if (!me) return;
    if (isEmptyValue(val)) { if (existing) await remove(); return; }
    if (slotBan && !askOverride) { setAskOverride(true); return; }
    const n = slotBan ? [FEED_OVERRIDE_NOTE, note.trim()].filter(Boolean).join(' · ') : note;
    try {
      await saveSingleMon({ day, rowId, slot, value: val!, authorInitials: me, species, note: n });
    } catch (e) {
      if (e instanceof DraftCancelledError) return;
      throw e;
    }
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
            <div className="actions"><button className="btn sec" disabled={!me || saving} onClick={guard(startBan)}>Запрет на кормление с {hourLabel(slot)}:00</button></div></>}
        {activeBan && <div className="actions"><button className="btn sec" disabled={!me} onClick={stopBan}>Снять запрет на кормление</button></div>}
        {askOverride && slotBan && <div className="info" style={{ marginTop: 8 }}>Кормление запрещено с {hhmm(slotBan.time)}. Всё равно отметить? В записи останутся ваши инициалы и время.
          <div className="actions"><button className="btn pri" disabled={!me || saving} onClick={guard(save)}>Всё равно отметить</button><button className="btn sec" onClick={() => setAskOverride(false)}>Отмена</button></div></div>}
      </div>}
      <MeLine />
      <div className="actions">
        {existing && <button className="btn sec" disabled={!me} onClick={remove}>Убрать запись</button>}
        <button className="btn pri" disabled={!me || (isEmptyValue(val) && !existing) || saving} onClick={guard(save)}>Сохранить</button>
      </div>
    </Sheet>
  );
}

type Draft = Record<string, MonValue | undefined>;

export function ProcSheet({ day, rx, onClose }: { day: PatientDay; rx?: Prescription; onClose: () => void }) {
  const [saving, guard] = useSaveGuard();
  const [me] = useInitials();
  const freqs: readonly Freq[] = useRefList('freqs');
  const initCourse: number | 'until' | 'other' = rx?.courseUntilCancel ? 'until' : (rx?.courseLen && !(COURSE_PRESETS as readonly number[]).includes(rx.courseLen) ? 'other' : (rx?.courseLen ?? 1));
  const [coursePreset, setCoursePreset] = useState<number | 'until' | 'other'>(initCourse);
  const [courseOther, setCourseOther] = useState(typeof initCourse === 'number' || initCourse === 'until' ? '' : String(rx?.courseLen ?? ''));
  const [name, setName] = useState(rx?.drug ?? '');
  const [note, setNote] = useState(rx?.route ?? '');
  const [trackVolume, setTrackVolume] = useState(!!rx?.trackVolume);
  const [frequency, setFrequency] = useState(rx?.frequency ?? '');
  const [prescribedBy, setPrescribedBy] = useState(rx?.prescribedBy ?? me ?? '');
  const [slots, setSlots] = useState<number[]>(rx?.slots ?? []);
  const [firstHour, setFirstHour] = useState<number | null>(rx?.courseFirstHour ?? (rx?.slots.length ? HOURS[rx.slots[0]] : null));
  const [kind, setKind] = useState<Prescription['freqKind']>(rx?.freqKind ?? 'timed');
  const [confirmCancel, setConfirmCancel] = useState(false);
  const noSlots = kind === 'prn';
  const curFreq = freqByLabel(freqs, frequency);
  const maxSlots = curFreq ? freqMaxSlots(curFreq) : null;
  const tooManySlots = !noSlots && maxSlots != null && maxSlots > 0 && slots.length > maxSlots;
  const ok = !!name.trim() && !!prescribedBy.trim() && (slots.length > 0 || noSlots) && !tooManySlots && !!me;
  const pickFreq = (fr: Freq, hour: number | null) => { setKind(fr.kind); setFrequency(fr.label); setSlots(freqSlots(fr, hour)); };
  const toggle = (i: number) => setSlots(slots.includes(i) ? slots.filter(x => x !== i) : [...slots, i].sort((a, b) => a - b));
  const save = async () => {
    const data = {
      drug: name.trim(),
      concentration: '', concUnit: '', doseMgKg: '', doseMg: '', tabQty: '',
      route: note.trim(),
      frequency,
      windowMin: null as number | null,
      prescribedBy: prescribedBy.trim(),
      freqKind: kind,
      slots,
      entryKind: 'proc' as const,
      trackVolume: trackVolume ? true : undefined,
    };
    const course = parseCourseInput({ preset: coursePreset, other: courseOther });
    const isMulti = !!(course.courseUntilCancel || (course.courseLen ?? 1) > 1);
    const custom = curFreq && JSON.stringify(slots) !== JSON.stringify(freqSlots(curFreq, firstHour)) ? slotsToClockHours(slots) : undefined;
    const courseFields = {
      courseLen: course.courseUntilCancel ? undefined : (course.courseLen ?? 1),
      courseUntilCancel: course.courseUntilCancel || undefined,
      courseFirstHour: firstHour,
      courseCustomHours: custom,
    };
    if (rx) {
      const editCourse = {
        ...courseFields,
        courseUntilCancel: !!course.courseUntilCancel,
        courseCustomHours: custom ?? [],
        courseOriginId: rx.courseOriginId ?? rx.id,
        courseStartDate: rx.courseStartDate ?? rx.courseDate ?? day.date,
        courseDate: rx.courseDate ?? day.date,
      };
      await applyCourseEdit(rx, day, { ...data, ...editCourse }, me, freqs);
      if (isMulti) await ensureCoursesForPatient(day.patientId, freqs);
    } else {
      const rec: Prescription = {
        id: uuid(), patientDayId: day.id, ...data, createdAt: nowIso(), deviceId: deviceId(), cancelledAt: null, cancelledBy: null,
        ...courseFields,
        courseStartDate: day.date, courseDate: day.date,
      };
      rec.courseOriginId = rec.id;
      if (!isMulti) {
        delete rec.courseLen; delete rec.courseUntilCancel; delete rec.courseOriginId; delete rec.courseStartDate; delete rec.courseDate;
        delete rec.courseFirstHour; delete rec.courseCustomHours;
      }
      await db.prescriptions.add(rec);
      await db.edits.add({ id: uuid(), entity: 'манипуляция', entityId: rec.id, patientDayId: day.id, field: 'создано', oldValue: '', newValue: rec.drug, authorInitials: me, at: nowIso(), deviceId: deviceId() });
      if (isMultiDayCourse(rec)) await ensureCoursesForPatient(day.patientId, freqs);
    }
    onClose();
  };
  const cancelProc = async (reason: CancelReason) => { if (!rx) return; await cancelCourseFrom(rx, day, me, undefined, reason); onClose(); };
  return (
    <Sheet title={rx ? rx.drug : 'Новая манипуляция'} onClose={onClose}>
      {rx?.cancelledAt && <div className="info" style={{ marginBottom: 12 }}>Отменено {clinicLocale(new Date(rx.cancelledAt), { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })} · {rx.cancelledBy}</div>}
      <div className="muted small" style={{ margin: '0 2px 6px' }}>Быстрый выбор</div>
      <div className="seg wrap" style={{ marginBottom: 12 }}>
        {PROCEDURE_PRESETS.map(p => (
          <button key={p.label} type="button" className={name.trim() === p.label ? 'on' : ''} onClick={() => { setName(p.label); setTrackVolume(p.trackVolume); }}>{p.label}</button>
        ))}
      </div>
      <div className="fields">
        <Field label="Название манипуляции" value={name} onChange={setName} placeholder="Например: Отбор из дренажа (грудной левый)" wide />
        <Field label="Локализация / заметка (необязательно)" value={note} onChange={setNote} placeholder="Например: левый дренаж, NaCl 0,9% 5 мл…" wide />
        <Field label="Назначил (инициалы)" value={prescribedBy} onChange={setPrescribedBy} />
      </div>
      <label className="rx-flag-row">
        <input type="checkbox" checked={trackVolume} onChange={e => setTrackVolume(e.target.checked)} />
        <span><b>Учитывать объём (мл)</b><small className="muted">При отметке спросит количество мл и характер; сумма за сутки и смену посчитается сама.</small></span>
      </label>
      <div className="muted small" style={{ margin: '14px 2px 6px' }}>Кратность</div>
      <div className="seg">{freqs.filter(fr => fr.kind === 'timed').map(fr => <button key={fr.label} type="button" className={frequency === fr.label ? 'on' : ''} onClick={() => pickFreq(fr, firstHour)}>{fr.label}</button>)}</div>
      <div className="muted small" style={{ margin: '10px 2px 6px' }}>Разово или по требованию</div>
      <div className="seg">{freqs.filter(fr => fr.kind === 'once' || fr.kind === 'prn').map(fr => <button key={fr.label} type="button" className={frequency === fr.label ? 'on' : ''} onClick={() => pickFreq(fr, firstHour)}>{fr.label}</button>)}</div>
      {!noSlots && <>
        <div className="muted small" style={{ margin: '12px 2px 6px' }}>Часы выполнения</div>
        <div className="seg">{HOURS.map((h, i) => <button key={h} type="button" className={slots.includes(i) ? 'on' : ''} onClick={() => {
          if (curFreq) { const r = tapHour(slots, curFreq, h); setFirstHour(r.firstHour); setSlots(r.slots); }
          else toggle(i);
        }}>{hourLabel(i)}</button>)}</div>
        {tooManySlots && <div className="err">Для {curFreq!.label} — не более {maxSlots} раз в сутки. Уберите лишние часы.</div>}
      </>}
      {noSlots && <div className="info" style={{ marginTop: 10 }}>По требованию: кружков нет, каждое выполнение отмечается в нужный час.</div>}
      <div className="muted small" style={{ margin: '14px 2px 6px' }}>Курс</div>
      <div className="seg wrap">
        {COURSE_PRESETS.map(n => <button key={n} type="button" className={coursePreset === n ? 'on' : ''} onClick={() => setCoursePreset(n)}>{n}</button>)}
        <button type="button" className={coursePreset === 'until' ? 'on' : ''} onClick={() => setCoursePreset('until')}>до отмены</button>
        <button type="button" className={coursePreset === 'other' ? 'on' : ''} onClick={() => setCoursePreset('other')}>другое</button>
      </div>
      {coursePreset === 'other' && <Field label="Суток курса" value={courseOther} inputMode="numeric" onChange={v => setCourseOther(v.replace(/\D/g, '').slice(0, 2))} placeholder={`2–${COURSE_MAX}`} />}
      <NeedInitials />
      <MeLine />
      <div className="actions sticky-actions">
        {rx && !rx.cancelledAt && (confirmCancel
          ? <><CancelReasonButtons onCancel={cancelProc} /><button className="btn" onClick={() => setConfirmCancel(false)}>Не отменять</button></>
          : <button className="btn danger" onClick={() => setConfirmCancel(true)}>Отменить</button>)}
        <button className="btn pri" disabled={!ok || saving} onClick={guard(save)}>{rx ? 'Сохранить' : 'Добавить'}</button>
      </div>
    </Sheet>
  );
}

export function QuickEntry({ day, slot, events, feedEvents, species, weightKg, onClose, onSlot }: { species?: string; weightKg?: number | null; day: PatientDay; slot: number; events: MarkEvent[]; feedEvents?: MarkEvent[]; onClose: () => void; onSlot: (s: number) => void }) {
  const [me] = useInitials();
  const norms = useLiveQuery(() => latestNorms(), []);
  const mucosaList = useRefList('mucosa'); const stoolL = useRefList('stool'); const vomitL = useRefList('vomit'); const mentalL = useRefList('mental');
  const simple: Record<string, string[]> = { stool: stoolL, vomit: vomitL, mental: mentalL };
  const mon = useMemo(() => events.filter(e => e.kind === 'mon'), [events]);
  const prev = useMemo(() => previousValues(mon, slot), [mon, slot]);
  const current = useMemo(() => { const c: Record<string, MarkEvent> = {}; for (const e of mon) if (e.slot === slot && (!c[e.rowId] || e.createdAt > c[e.rowId].createdAt)) c[e.rowId] = e; return c; }, [mon, slot]);
  const plannedRows = MON_ROWS.filter(r => monSlots(day, r.id).includes(slot));
  const [all, setAll] = useState(plannedRows.length === 0);
  const activeMon = Object.values(current).filter(e => e.status !== 'void');
  const slotNote = activeMon.filter(e => e.note).sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0]?.note
    ?? (current['note'] && current['note'].status !== 'void' ? String(current['note'].value ?? '') : '');
  const [initial] = useState(() => ({ current, note: slotNote }));
  const rows = all ? MON_ROWS : MON_ROWS.filter(r => plannedRows.includes(r) || (initial.current[r.id] && initial.current[r.id].status !== 'void'));
  const [draft, setDraft] = useState<Draft>(() => { const d: Draft = {}; for (const [k, e] of Object.entries(current)) if (e.status !== 'void') d[k] = e.value ?? undefined; return d; });
  const [cleared, setCleared] = useState<Set<string>>(new Set());
  const [urineReset, setUrineReset] = useState(0);
  const [voice, setVoice] = useState(false);
  const [note, setNote] = useState(slotNote || '');
  const set = (id: string, v: MonValue) => setDraft({ ...draft, [id]: v });
  const clear = (id: string) => {
    setDraft({ ...draft, [id]: '' });
    setCleared(new Set(cleared).add(id));
    if (id === 'urine') setUrineReset(n => n + 1);
  };
  const slotBan = feedBanInSlot(feedEvents ?? [], day.date, slot);
  const [askOverride, setAskOverride] = useState(false);
  const [pendingNext, setPendingNext] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);
  const [error, setError] = useState('');
  const busy = useRef(false);
  const [saving, setSaving] = useState(false);

  const run = async (fn: () => Promise<void>) => {
    if (!me || busy.current) return;
    busy.current = true; setSaving(true); setError('');
    try { await fn(); } catch (e) { setError(errorText(e)); }
    finally { busy.current = false; setSaving(false); }
  };

  const save = async (next: boolean) => run(async () => {
    const results = rows.filter(r => !isEmptyValue(draft[r.id])).map(r => ({ rowId: r.id, value: draft[r.id]!, carried: false }))
      .filter(r => {
        const before = initial.current[r.rowId];
        return !(before && before.status !== 'void' && JSON.stringify(before.value) === JSON.stringify(r.value));
      });
    const removals = MON_ROWS.filter(r => {
      const before = initial.current[r.id];
      return before && before.status !== 'void' && isEmptyValue(draft[r.id]) && (!isEmptyValue(before.value) || cleared.has(r.id));
    }).map(r => r.id);
    const appetite = results.find(r => r.rowId === FEED_MON_ROW);
    if (slotBan && appetite && !askOverride) { setPendingNext(next); setAskOverride(true); return; }
    const at = clockNow();
    const newNote = note.trim();
    const oldNote = initial.note.trim();
    await db.transaction('rw', db.days, db.events, async () => {
      for (const id of removals) {
        await voidSingleMon(day.id, id, slot, me);
        if (id === FEED_MON_ROW && hasLegacyFeeding(events, slot)) await voidSingleMon(day.id, FEED_LEGACY_ROW, slot, me);
      }
      for (const r of results) {
        const before = initial.current[r.rowId];
        // Отдельная заметка показателя сохраняется, если общую заметку часа не меняли.
        const ownNote = before && before.status !== 'void' && before.note && newNote === oldNote ? before.note : newNote;
        const banNote = slotBan && r.rowId === FEED_MON_ROW ? [...new Set([FEED_OVERRIDE_NOTE, ownNote].filter(Boolean))].join(' · ') : ownNote;
        const group = groupOf(day, species);
        const flags = norms && group ? flagsFor(r.rowId, r.value, norms.data, group) : {};
        await addEvent({ patientDayId: day.id, kind: 'mon', rowId: r.rowId, slot, time: at.toISOString(), value: r.value, status: 'done', carried: false, authorInitials: me,
          ...(banNote ? { note: banNote } : {}), ...(norms && group ? { normsVersionId: norms.id, flags } : {}) });
      }

      const latest = new Map<string, MarkEvent>();
      for (const e of await db.events.where('[patientDayId+kind]').equals([day.id, 'mon']).toArray()) {
        if (e.slot !== slot) continue;
        const b = latest.get(e.rowId);
        if (!b || e.createdAt > b.createdAt) latest.set(e.rowId, e);
      }
      const active = [...latest.values()].filter(e => e.status !== 'void');
      const noteOf = (e: MarkEvent) => (e.note ?? (e.rowId === 'note' && typeof e.value === 'string' ? e.value : '')).trim();
      const remaining = new Set<string>();
      for (const e of active) {
        const n = noteOf(e);
        const changedNote = newNote !== oldNote && !!oldNote && (n === oldNote || n === `${FEED_OVERRIDE_NOTE} · ${oldNote}`);
        if (!changedNote) { if (n) remaining.add(n); continue; }
        if (e.rowId === 'note') { await voidSingleMon(day.id, 'note', slot, me); continue; }
        const { id: _id, createdAt: _created, deviceId: _device, updatedAt: _updated, lateEntry: _late, note: _note, ...rest } = e;
        const keepOverride = n.startsWith(FEED_OVERRIDE_NOTE) ? FEED_OVERRIDE_NOTE : '';
        const replacement = [keepOverride, newNote].filter(Boolean).join(' · ');
        await addEvent({ ...rest, authorInitials: me, ...(replacement ? { note: replacement } : {}) });
        if (replacement) remaining.add(replacement);
      }
      const hasNew = !newNote || [...remaining].some(n => n === newNote || n === `${FEED_OVERRIDE_NOTE} · ${newNote}`);
      if (!hasNew) {
        await addEvent({ patientDayId: day.id, kind: 'mon', rowId: 'note', slot, time: at.toISOString(), value: newNote, status: 'done', authorInitials: me, note: newNote });
      }
    });
    if (next && slot < SLOTS - 1) onSlot(slot + 1); else onClose();
  });

  const clearHour = () => run(async () => {
    await voidMonSlot(day.id, slot, me);
    onClose();
  });

  if (voice) return <VoiceSheet day={day} slot={slot} events={events} feedEvents={feedEvents} species={species} onClose={onClose} onBack={() => setVoice(false)} />;
  const ph = (id: string) => { const v = prev[id]; return v == null ? '' : typeof v === 'string' ? v : `${v.sys}/${v.dia}`; };
  const ql = (r: typeof MON_ROWS[number]) => {
    const before = initial.current[r.id];
    const saved = !!before && before.status !== 'void';
    const filled = !isEmptyValue(draft[r.id]);
    return <div className="ql">{r.label}{r.unit && <small>{r.unit}</small>}
      {saved && filled && <button type="button" className="link qclear" aria-label={`Убрать: ${r.label}`} onClick={() => clear(r.id)}>× Убрать</button>}
      {saved && !filled && (!isEmptyValue(before.value) || cleared.has(r.id)) && <small>Уберётся после сохранения</small>}
    </div>;
  };
  return (
    <Sheet key={slot} title={`Мониторинг · ${hourLabel(slot)}:00`} onClose={onClose}
      right={plannedRows.length > 0 ? <button className="link" onClick={() => setAll(!all)}>{all ? 'По плану' : 'Все строки'}</button> : undefined}>
      <NeedInitials />
      <div className="actions" style={{ marginTop: 0, marginBottom: 10 }}><button className="btn sec" onClick={() => setVoice(true)}>🎙 Надиктовать</button></div>
      <div className="muted small" style={{ marginBottom: 10 }}>Серым — прошлое значение, только для подсказки. Сохраняются только заполненные поля. Чтобы убрать сохранённое значение, очистите поле и нажмите «Сохранить».</div>
      <div className="qe">
        {rows.map(r => {
          const v = draft[r.id]; const p = ph(r.id);
          if (r.kind === 'bp') {
            const bp = (typeof v === 'object' && v) ? v : { sys: '', dia: '', map: '', mapManual: false };
            const pv = typeof prev[r.id] === 'object' ? prev[r.id] as Exclude<MonValue, string> : null;
            const upd = (k: 'sys' | 'dia' | 'map', x: string) => { const n = { ...bp, [k]: x }; set(r.id, makeBp(n.sys, n.dia, k === 'map' ? x : (bp.mapManual ? bp.map : ''))); };
            const auto = calcMap(bp.sys, bp.dia);
            return <div className="qrow" key={r.id}>{ql(r)}<div className="bp3">
              <Field label="САД" value={bp.sys} inputMode="numeric" placeholder={pv?.sys} onChange={x => upd('sys', x)} />
              <Field label="ДАД" value={bp.dia} inputMode="numeric" placeholder={pv?.dia} onChange={x => upd('dia', x)} />
              <Field label={bp.mapManual ? 'МАД вручную' : 'МАД авто'} value={bp.mapManual ? bp.map : ''} inputMode="numeric" placeholder={auto != null ? String(auto) : pv?.map} onChange={x => upd('map', x)} />
            </div></div>;
          }
          const sv = typeof v === 'string' ? v : '';
          const opts = simple[r.id] ?? [];
          if (r.id === 'urine') {
            return <div className="qrow col" key={r.id}>{ql(r)}<UrineInput key={urineReset} value={sv} onChange={x => set(r.id, x)} slot={slot} weightKg={weightKg} events={events} /></div>;
          }
          if (r.id === 'stool') {
            return <div className="qrow col" key={r.id}>{ql(r)}<div>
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
            return <div className="qrow col" key={r.id}>{ql(r)}<div>
              <div className="muted small" style={{ marginBottom: 6 }}>Слизистые</div>
              <div className="swgrid">{mucosaList.map(x => <button key={x.name} className={`swb ${m.mucosa === x.name ? 'on' : ''}`} onClick={() => setM(m.mucosa === x.name ? '' : x.name, m.crt)}><i style={{ background: x.color }} />{x.name}</button>)}</div>
              {mucosaList.length === 0 && <Field label="Слизистые (текст)" value={m.mucosa} onChange={x => setM(x, m.crt)} />}
              <div className="muted small" style={{ margin: '12px 0 6px' }}>СНК (капиллярное наполнение)</div>
              <div className="crt">{CRT_OPTIONS.map(c => <button key={c} className={m.crt === c ? 'on' : ''} onClick={() => setM(m.mucosa, m.crt === c ? '' : c)}>{c}</button>)}</div>
              {isEmptyValue(v) && p && <div className="muted small" style={{ marginTop: 8 }}>Прошлое: {p}</div>}
            </div></div>;
          }
          const pmOn = (yes: boolean) => r.kind === 'pm' && (yes ? isPmYes(sv) : isPmNo(sv));
          const chosen = r.kind === 'pm' ? (isPmYes(sv) || isPmNo(sv) || opts.includes(sv)) : opts.includes(sv);
          return <div className="qrow" key={r.id}>{ql(r)}
            {r.kind === 'pm' || (r.id === 'mental' && opts.length > 0)
              ? <div>
                  <div className="seg">{r.kind === 'pm' ? <>
                    <button className={pmOn(true) ? 'on' : ''} onClick={() => set(r.id, pmOn(true) ? '' : PM_YES)}>{PM_YES}</button>
                    <button className={pmOn(false) ? 'on' : ''} onClick={() => set(r.id, pmOn(false) ? '' : PM_NO)}>{PM_NO}</button>
                  </> : null}
                  {opts.map(x => <button key={x} className={sv === x ? 'on' : ''} onClick={() => set(r.id, sv === x ? '' : x)}>{x}</button>)}</div>
                  {sv && !chosen && <div className="muted small" style={{ marginTop: 6 }}>Сейчас: {showPm(sv)}</div>}
                  {isEmptyValue(v) && p && <div className="muted small" style={{ marginTop: 6 }}>Прошлое: {showPm(p)}</div>}
                </div>
              : <Field label={r.label} value={sv} placeholder={p} inputMode={r.kind === 'num' ? (r.decimal ? 'decimal' : 'numeric') : 'text'} onChange={x => set(r.id, x)} />}
          </div>;
        })}
      </div>
      <Field label="Заметка к этому часу" value={note} onChange={setNote} wide />
      {initial.note && note && <button type="button" className="link qclear" onClick={() => setNote('')}>× Убрать заметку</button>}
      {activeMon.length > 0 && (confirmClear
        ? <div className="info" style={{ marginTop: 12 }} role="alert">Убрать все показатели и заметки мониторинга за {hourLabel(slot)}:00? Отмена останется в истории с вашими инициалами.
            <div className="actions">
              <button type="button" className="btn sec" disabled={!me || saving} onClick={clearHour}>Подтвердить очистку</button>
              <button type="button" className="btn sec" disabled={saving} onClick={() => setConfirmClear(false)}>Не очищать</button>
            </div>
          </div>
        : <div className="actions"><button type="button" className="btn sec" disabled={!me || saving} onClick={() => setConfirmClear(true)}>Очистить этот час</button></div>)}
      {error && <div className="err" role="alert" style={{ marginTop: 8 }}>{error}</div>}
      {askOverride && slotBan && <div className="info" style={{ marginTop: 8 }}>Кормление запрещено с {hhmm(slotBan.time)}. Всё равно отметить? В записи останутся ваши инициалы и время.
        <div className="actions"><button className="btn pri" disabled={!me || saving} onClick={() => save(pendingNext)}>Всё равно отметить</button><button className="btn sec" onClick={() => setAskOverride(false)}>Отмена</button></div></div>}
      <MeLine />
      <div className="actions"><button className="btn sec" disabled={!me || saving} onClick={() => save(true)}>Сохранить и след. час</button><button className="btn pri" disabled={!me || saving} onClick={() => save(false)}>Сохранить</button></div>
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
  const [time, setTime] = useState(hhmm(now)); const [timeEdited, setTimeEdited] = useState(false);
  const [doseEdit, setDose] = useState<string | null>(null); const [unitEdit, setUnit] = useState<string | null>(null); const [reason, setReason] = useState('');
  const [procMl, setProcMl] = useState(''); const [procNote, setProcNote] = useState('');
  const proc = isProcedure(rx);
  const procDayMl = proc && rx.trackVolume ? procTotalMl(rx.id, events) : 0;
  const [err, setErr] = useState(''); const [toast, setToast] = useState('');
  const saving = useRef(false);
  const [manualFor, setManualFor] = useState<string | null>(null);
  const markKey = task.rowId + ':' + task.slot;
  const closed = st === 'done' || st === 'skipped';
  const discontinued = task.kind === 'rx' && discontinuedDose(rx, day.closedAt, st);
  const [givenFor, setGivenFor] = useState<string | null>(null);
  const enteringGiven = discontinued && givenFor === markKey;
  const drug = drugs.find(x => x.name.toLowerCase() === rx.drug.trim().toLowerCase());
  const prescribed = rxVolume(rx, weightKg, drug);
  const defaultDose = prescribedMarkDose(rx, weightKg, drug);
  const dose = doseEdit ?? defaultDose?.dose ?? '';
  const unit = unitEdit ?? defaultDose?.unit ?? (isTabletUnit(rx.concUnit) ? 'таб' : 'мл');
  const fractional = fractionalDoseInput(unit, rx);
  const mismatch = isTabletUnit(rx.concUnit) && tabMismatch(rx);
  const changed = (doseEdit !== null && doseEdit !== (defaultDose?.dose ?? '')) || (unitEdit !== null && unitEdit !== defaultDose?.unit) || timeEdited;
  const compact = !!defaultDose && !mismatch && mode === 'done' && !changed && manualFor !== markKey && !(last && last.status !== 'void');
  const fact = mode === 'done' && unit !== 'мл' && unit !== 'таб' ? givenVolume(dose, unit, rx.concentration, rx.concUnit) : null;
  const [afterCancelFor, setAfterCancelFor] = useState<string | null>(null);
  const validMarkTime = /^([01]?\d|2[0-3]):[0-5]\d$/.test(time);
  const enteredMs = validMarkTime ? timeNearSlot(day.date, task.slot, time).getTime() : NaN;
  const future = mode === 'done' && validMarkTime && futureMark(enteredMs, clockNow().getTime());
  const cancelKey = [markKey, time, rx.cancelledAt ?? ''].join('|');
  const afterConfirmed = afterCancelFor === cancelKey;
  const manualAfter = mode === 'done' && validMarkTime && afterCancellation(enteredMs, rx.cancelledAt);
  const quickAvailable = !discontinued && mode === 'done' && (proc
    ? !rx.trackVolume && !procNote.trim() && !timeEdited
    : !!defaultDose && !mismatch && !changed);
  const quickAfter = quickAvailable && afterCancellation(clockNow().getTime(), rx.cancelledAt);
  const manualBlocked = future || (manualAfter && !afterConfirmed);
  const quickBlocked = quickAfter && !afterConfirmed;
  const timeNotice = future || manualAfter || quickAfter ? (
    <div className="info" style={{ marginTop: 12 }} role="alert">
      {future && <div>{FUTURE_MARK_ERR}</div>}
      {(manualAfter || quickAfter) && <>
        <div>{manualAfter ? 'Время введения' : 'Кнопка «Выполнено» запишет текущее время, которое'} позже отмены назначения ({hhmm(rx.cancelledAt!)}). Сохранённое введение препарата попадёт в списание.</div>
        {!future && <label style={{ display: 'flex', alignItems: 'center', gap: 10, minHeight: 44, cursor: 'pointer' }}>
          <input type="checkbox" checked={afterConfirmed} onChange={e => setAfterCancelFor(e.target.checked ? cancelKey : null)} style={{ width: 24, height: 24, flexShrink: 0 }} />
          <span>Подтверждаю введение после отмены назначения</span>
        </label>}
      </>}
    </div>
  ) : null;
  const confirm = async (asPrescribed = false) => {
    if (saving.current) return;
    if (discontinued && (!enteringGiven || asPrescribed || mode !== 'done' || !/^([01]?\d|2[0-3]):[0-5]\d$/.test(time))) {
      setErr('Укажите время введения в формате ЧЧ:ММ'); return;
    }
    const saveMode = asPrescribed ? 'done' : mode;
    const saveTime = asPrescribed ? hhmm(clockNow()) : time;
    let saveVal: string;
    if (proc) {
      if (saveMode === 'done' && rx.trackVolume && !procMl.trim() && !procNote.trim()) {
        setErr('Укажите объём в мл (можно 0) или заметку'); return;
      }
      if (saveMode === 'done' && procMl.trim() && !/^\d+(?:[.,]\d+)?$/.test(procMl.trim())) {
        setErr('Объём в мл — число, например 12 или 12,5'); return;
      }
      saveVal = formatProcMarkValue(procMl, procNote);
    } else {
      const saveDose = asPrescribed && defaultDose ? defaultDose.dose : dose;
      const saveUnit = asPrescribed && defaultDose ? defaultDose.unit : unit;
      saveVal = doseWithUnit(saveDose, saveUnit);
    }
    const e = validateMark({ status: saveMode, reason, authorInitials: me, dose: saveVal }); if (e) { setErr(e); return; }
    if (saveMode === 'done' && !/^([01]?\d|2[0-3]):[0-5]\d$/.test(saveTime)) { setErr('Время в формате ЧЧ:ММ'); return; }
    saving.current = true;
    try {
      const at = asPrescribed ? clockIso() : timeNearSlot(day.date, task.slot, saveTime).toISOString();
      if (saveMode === 'done') {
        const ms = Date.parse(at);
        if (futureMark(ms, clockNow().getTime())) throw new Error(FUTURE_MARK_ERR);
        if (afterCancellation(ms, rx.cancelledAt) && !afterConfirmed)
          throw new Error('Время введения позже отмены назначения. Подтвердите введение после отмены.');
      }
      const ev = await addEvent({ patientDayId: day.id, kind: 'rx', rowId: rx.id, slot: task.slot, time: at,
        value: saveMode === 'done' ? saveVal : null, status: saveMode, reason: saveMode === 'skipped' ? reason.trim() : undefined, authorInitials: me },
        saveMode === 'done' && afterConfirmed && rx.cancelledAt ? rx.cancelledAt : undefined);
      const next = discontinued ? null : nextRxInHour(task, day, rxs, [...events, ev], now, win);
      if (next) { setToast(`Дальше: ${rxs.find(r => r.id === next.rowId)?.drug}`); setDose(null); setUnit(null); setProcMl(''); setProcNote(''); setTime(hhmm(clockNow())); setTimeEdited(false); setReason(''); setMode('done'); setErr(''); setManualFor(null); setAfterCancelFor(null); onNext(next); }
      else onClose();
    } catch (er) {
      setErr(er instanceof Error ? er.message : String(er));
    } finally { saving.current = false; }
  };
  const voidMark = async () => {
    if (!me) { setErr('Выберите инициалы'); return; }
    try { await addEvent({ patientDayId: day.id, kind: 'rx', rowId: rx.id, slot: task.slot, time: clockIso(), value: null, status: 'void', authorInitials: me }); }
    catch (er) { setErr(er instanceof Error ? er.message : String(er)); }
  };
  return (
    <Sheet key={task.rowId + task.slot} title={`${rx.drug} · ${hourLabel(task.slot)}:00`} onClose={onClose}>
      {discontinued ? <div className="muted" style={{ marginBottom: 12 }}>Отменено врачом в {hhmm(rx.cancelledAt!)} · доза не дана</div> :
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 12 }}>{inactiveDose(rx, day.closedAt, st) ? <b style={{ fontSize: 17 }}>Карта закрыта исходом — доза не дана</b> : last && blockedForBilling(last, events) ? <b style={{ fontSize: 17 }}>время в будущем, не подтверждено</b> : <><Dot st={st} /><b className={st === 'overdue' ? 'sum-late' : undefined} style={{ fontSize: 17 }}>{STATE_LABEL[st] || 'не запланировано'}</b></>}</div>}
      {proc ? <div className="info">
        <div>{[rx.route, rx.frequency].filter(Boolean).join(' · ') || 'Манипуляция'}</div>
        <div className="muted small">Назначил: {rx.prescribedBy}</div>
        {rx.trackVolume && procDayMl > 0 && <div style={{ marginTop: 6 }}>За сутки уже учтено: <b>{formatProcMl(procDayMl)}</b></div>}
      </div> : <div className="info"><RxLine rx={rx} volume={prescribed?.ok ? prescribed.text : null} />
        <div className="muted small">Назначил: {rx.prescribedBy} · вес дня: {weightKg ? `${String(weightKg).replace('.', ',')} кг` : 'не внесён'}</div>
        {prescribed?.ok && !discontinued && <div style={{ marginTop: 6 }}>К введению: <b>{prescribed.text}</b></div>}
        {prescribed && !prescribed.ok && <div className="muted small" style={{ marginTop: 6 }}>{prescribed.reason}</div>}</div>}
      {last && futureTimeText(last) && <div className="banner" role="alert" style={{ margin: '10px 0 0' }}>
        <b>{futureTimeText(last)}</b>
        {futureTimeConfirmed(last, events)
          ? <div>Подтверждено для списания · {futureTimeConfirmed(last, events)!.authorInitials}
            <div style={{ marginTop: 8 }}><button type="button" className="btn sec" disabled={!me} onClick={async () => {
              if (!me || saving.current) return;
              saving.current = true;
              try { await cancelFutureTimeConfirmation(last, me); onClose(); }
              catch (er) { setErr(er instanceof Error ? er.message : String(er)); }
              finally { saving.current = false; }
            }}>Отменить подтверждение</button></div>
          </div>
          : <>
            <div>Пока не учитывается как введённая доза при списании.</div>
            <button type="button" className="btn sec" disabled={!me} onClick={async () => {
              if (!me || saving.current) return;
              saving.current = true;
              try { await confirmFutureTime(last, me); onClose(); }
              catch (er) { setErr(er instanceof Error ? er.message : String(er)); }
              finally { saving.current = false; }
            }}>Подтвердить для списания</button>
          </>}
      </div>}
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
          {last.status === 'done' && blockedForBilling(last, events) ? <>Отметка с будущим временем <b>{hhmm(last.time)}</b> не подтверждена · <b>{last.authorInitials}</b>{last.value ? <> · {String(last.value)}</> : null}</>
            : last.status === 'done' ? <>Сделано в <b>{hhmm(last.time)}</b> · <b>{last.authorInitials}</b>{last.value ? <> · {String(last.value)}</> : null}</>
            : <>Пропущено · <b>{last.authorInitials}</b> · причина: <b>{last.reason}</b></>}
        </div>
        <NeedInitials />
        {err && <div className="err">{err}</div>}
        <div className="actions"><button className="btn danger" disabled={!me} onClick={voidMark}>Отменить отметку</button></div>
      </> : discontinued ? <>
        {enteringGiven ? <>
          <div className="fields" style={{ marginTop: 12 }}>
            <Field label="Время введения, ЧЧ:ММ" value={time} inputMode="numeric" autoFocus onChange={x => { setTime(normTime(x)); setTimeEdited(true); setErr(''); setAfterCancelFor(null); }} />
            {proc ? <>
              {rx.trackVolume && <Field label="Объём (мл)" value={procMl} inputMode="decimal" onChange={x => { setProcMl(x); setErr(''); }} />}
              <Field label={rx.trackVolume ? 'Характер / заметка' : 'Заметка (необязательно)'} value={procNote} onChange={x => { setProcNote(x); setErr(''); }} wide />
            </> : <>
              <div className="field dosef"><label>Факт. доза (обязательно)</label><div className="dose"><input aria-label="Факт. доза (обязательно)" value={dose} inputMode={fractional ? 'text' : 'decimal'} onChange={e => { setDose(e.target.value); setErr(''); }} /><span className="unit">{unit}</span></div></div>
              {fact?.ok && <div className="info w">По введённой дозе: <b>{fact.text}</b></div>}
              {fact && !fact.ok && <div className="muted small w">{fact.reason}</div>}
              <div className="w"><div className="seg">{['мл', 'мг', 'мкг', 'ЕД', 'таб'].map(u => <button key={u} type="button" aria-pressed={unit === u} style={unit === u ? { background: 'var(--card)', outline: '1.5px solid var(--txt)' } : undefined} onClick={() => setUnit(u)}>{u}</button>)}</div></div>
            </>}
          </div>
          <NeedInitials />
          {err && <div className="err">{err}</div>}
          <MeLine />
          {timeNotice}
          <div className="actions"><button type="button" className="btn sec" disabled={!me || manualBlocked || !/^([01]?\d|2[0-3]):[0-5]\d$/.test(time) || (!proc && !dose.trim())} onClick={() => void confirm()}>Подтвердить</button></div>
        </> : <>
          {err && <div className="err">{err}</div>}
          <div className="actions"><button type="button" className="link" style={{ color: 'var(--mut)', fontSize: 13, fontWeight: 400, textDecoration: 'underline' }} onClick={() => { setMode('done'); setTime(''); setTimeEdited(true); setErr(''); setGivenFor(markKey); }}>Всё же была дана…</button></div>
        </>}
      </> : <>
        {!proc && compact && timeNotice}
        {proc ? <>
          {!rx.trackVolume && mode === 'done' && !procNote.trim() && !timeEdited && <button type="button" className="btn ok full mark-quick" disabled={!me || quickBlocked} onClick={() => void confirm(true)}>✓ Выполнено</button>}
          <div className="seg status" style={{ marginTop: 14 }}>
            <button type="button" className={mode === 'done' ? 'on ok' : ''} onClick={() => setMode('done')}>✓ Выполнено</button>
            <button type="button" className={mode === 'skipped' ? 'on skip' : ''} onClick={() => setMode('skipped')}>– Пропущено</button>
          </div>
          <div className="fields" style={{ marginTop: 12 }}>
            {mode === 'done' ? <>
              <Field label="Время, ЧЧ:ММ" value={time} inputMode="numeric" onChange={x => { setTime(normTime(x)); setTimeEdited(true); setErr(''); setAfterCancelFor(null); }} />
              {rx.trackVolume && <div className="field dosef"><label>Объём (мл)</label><div className="dose"><input aria-label="Объём (мл)" value={procMl} inputMode="decimal" autoFocus onChange={e => { setProcMl(e.target.value); setErr(''); }} placeholder="0" /><span className="unit">мл</span></div></div>}
              <Field label={rx.trackVolume ? 'Характер / заметка' : 'Заметка (необязательно)'} value={procNote} onChange={x => { setProcNote(x); setErr(''); }} placeholder={rx.trackVolume ? 'серозн., геморр., мутн.…' : 'без особенностей…'} wide />
            </> : <Field label="Причина (обязательно)" value={reason} onChange={x => { setReason(x); setErr(''); }} wide autoFocus />}
          </div>
          <NeedInitials />
        </> : <>
          {defaultDose && !mismatch && mode === 'done' && !changed && <button type="button" className="btn ok full mark-quick" disabled={!me || quickBlocked} onClick={() => void confirm(true)}>✓ Выполнено · {doseWithUnit(defaultDose.dose, defaultDose.unit)}</button>}
          {mismatch && <div className="info" style={{ marginTop: 10 }}>Число таблеток и доза в мг в назначении не сходятся — проверьте дозу.</div>}
          {compact ? <div className="mark-secondary">
            <button type="button" className="link" onClick={() => setManualFor(markKey)}>Изменить дозу или время</button>
            <button type="button" className="btn skip" onClick={() => setMode('skipped')}>– Пропущено</button>
          </div> : <>
          <div className="seg status" style={{ marginTop: 14 }}>
            <button className={mode === 'done' ? 'on ok' : ''} onClick={() => setMode('done')}>✓ Сделано</button>
            <button className={mode === 'skipped' ? 'on skip' : ''} onClick={() => setMode('skipped')}>– Пропущено</button>
          </div>
          <div className="fields" style={{ marginTop: 12 }}>
            {mode === 'done' ? <>
              <Field label="Время, ЧЧ:ММ" value={time} inputMode="numeric" onChange={x => { setTime(normTime(x)); setTimeEdited(true); setErr(''); setAfterCancelFor(null); }} />
              <div className="field dosef"><label>Факт. доза (обязательно)</label><div className="dose"><input aria-label="Факт. доза (обязательно)" value={dose} inputMode={fractional ? 'text' : 'decimal'} onChange={e => { setDose(e.target.value); setErr(''); }} placeholder={prescribed?.ok && prescribed.per === 'dose' && unit === 'мл' ? formatMl(prescribed.ml) : unit} /><span className="unit">{unit}</span></div></div>
              {prescribed?.ok && prescribed.per === 'dose' && <div className="w"><button type="button" className="link" onClick={() => { setUnit('мл'); setDose(formatMl(prescribed.ml)); setErr(''); }}>Вписать {prescribed.text}</button></div>}
              {fact?.ok && <div className="info w">По введённой дозе: <b>{fact.text}</b></div>}
              {fact && !fact.ok && <div className="muted small w">{fact.reason}</div>}
              <div className="w"><div className="seg">{['мл', 'мг', 'мкг', 'ЕД', 'таб'].map(u => <button key={u} className={unit === u ? 'on' : ''} onClick={() => setUnit(u)}>{u}</button>)}</div></div>
              {fractional && <div className="w"><div className="seg mark-fractions" role="group" aria-label="Доли дозы">{MARK_FRACTIONS.map(t => <button type="button" key={t} className={dose.trim() === t ? 'on' : ''} onClick={() => { setDose(t); setErr(''); }}>{t}</button>)}</div></div>}
            </> : <Field label="Причина (обязательно)" value={reason} onChange={x => { setReason(x); setErr(''); }} wide autoFocus />}
          </div>
          </>}
          <NeedInitials />
          {mode === 'done' && !dose.trim() && <div className="muted small" style={{ marginTop: 8 }}>Укажите фактическую дозу или объём</div>}
        </>}
        {err && <div className="err">{err}</div>}
        <MeLine />
        {(proc || !compact) && timeNotice}
        {!compact && <div className="actions"><button className={`btn ${mode === 'done' ? 'ok' : 'skip'}`} disabled={!me || manualBlocked || (mode === 'done' && !dose.trim())} onClick={() => void confirm()}>Подтвердить</button></div>}
      </>}
      {toast && <Toast text={toast} onDone={() => setToast('')} />}
    </Sheet>
  );
}

export function LabSheet({ day, slot, events, onClose }: { day: PatientDay; slot: number; events: MarkEvent[]; onClose: () => void }) {
  const [saving, guard] = useSaveGuard();
  const [me] = useInitials();
  const cur = events.filter(e => e.kind === 'lab' && e.slot === slot).sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
  const [v, setV] = useState(cur && cur.status !== 'void' ? String(cur.value ?? '') : '');
  const [activeKind, setActiveKind] = useState<LabKind | null>(null);
  const [enoteMsg, setEnoteMsg] = useState<Record<number, string>>({});
  const [sendingIdx, setSendingIdx] = useState<number | null>(null);
  const panels = cur && cur.status !== 'void' ? cur.labs ?? [] : [];
  const patient = useLiveQuery(() => db.patients.get(day.patientId), [day.patientId]);
  // Назначения «Взять анализы»: на этот час — любые, с других часов — только открытые.
  const labOrders = liveOrders(events).filter(o => o.type === 'labs' && (o.slot === slot || o.status === 'open')).sort((a, b) => a.plannedAt.getTime() - b.plannedAt.getTime());
  const [ordErr, setOrdErr] = useState('');
  const save = async () => { await addEvent({ patientDayId: day.id, kind: 'lab', rowId: 'labs', slot, time: clockIso(), value: v.trim(), status: v.trim() ? 'done' : 'void', authorInitials: me, ...(v.trim() && panels.length ? { labs: panels } : {}) }); onClose(); };
  if (activeKind) return <LabFormSheet day={day} slot={slot} cur={cur} initialKind={activeKind} species={patient?.species} onClose={() => setActiveKind(null)} onSaved={onClose} />;
  return (
    <Sheet title={`Анализы · ${hourLabel(slot)}:00`} onClose={onClose} wide={panels.length > 0}>
      <NeedInitials />
      {labOrders.length > 0 && <div style={{ marginBottom: 14 }}>
        {labOrders.map(o => { const st = orderState(o, clockNow(), null); return (
          <div key={o.id} style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', padding: '6px 0', borderBottom: '1px solid var(--line2)' }}>
            <span style={{ flex: 1, minWidth: 140 }}>{hourLabel(o.slot)}:00 · {o.note.trim() || 'Взять анализы'} · <b className={st === 'overdue' ? 'sum-late' : undefined}>{st === 'overdue' ? '⏱ ' : ''}{ORDER_STATE_LABEL[st]}</b>{o.status === 'done' && o.doneBy ? ` ${hm(o.doneAt!)} ${o.doneBy}` : ''}{o.status === 'skipped' && o.reason ? ` · ${o.reason}` : ''}</span>
            {o.status === 'open' && <button type="button" className="btn sec" style={{ minHeight: 44 }} disabled={!me} onClick={async () => { try { await completeOrder(day, o, { time: hhmm(clockIso()), by: me }); setOrdErr(''); } catch (e) { setOrdErr(errorText(e)); } }}>Взято</button>}
          </div>
        ); })}
        {ordErr && <div className="err" role="alert">{ordErr}</div>}
      </div>}
      <div className="muted small" style={{ marginBottom: 6 }}>Добавить бланк (как в E-note)</div>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginBottom: 14 }}>
        {LAB_KINDS.map(k => (
          <button key={k.id} type="button" className="btn pri" style={{ minHeight: 44, padding: '8px 14px', fontSize: 15 }} onClick={() => setActiveKind(k.id)}>
            {k.short}
          </button>
        ))}
      </div>
      {panels.length > 0 && <div className="labsaved">{panels.map((p, i) => <div key={i} className="lb-sheet-block"><LabBlank m={buildLabBlank(p, { patientName: patient?.name, species: patient?.species, age: ageText(patient, day.date), fallbackTime: cur?.time })} /><div style={{ marginTop: 8, display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}><button type="button" className="btn sec" style={{ minHeight: 44 }} disabled={sendingIdx === i} onClick={() => { setSendingIdx(i); const payload = buildEnoteLabsPayload(p, { name: patient?.name ?? '', code: patient?.code, owner: patient?.ownerName, date: day.date }); sendEnoteLabs(payload, m => setEnoteMsg(prev => ({ ...prev, [i]: m })), () => setSendingIdx(null)); }}>Передать в E-note</button>{enoteMsg[i] && <span className="muted small" role="status">{enoteMsg[i]}</span>}</div></div>)}</div>}
      <Field label="Быстрая текстовая заметка (если без бланка)" value={v} onChange={setV} />
      <MeLine />
      <div className="actions"><button className="btn pri" style={{ minHeight: 44 }} disabled={!me || saving} onClick={guard(save)}>Сохранить</button></div>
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
  const save = async () => { await updateWithLog(db.days, cfg.title.toLowerCase(), day.id, day, { [block]: f } as Partial<PatientDay>, me); onClose(); };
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
      <MeLine />
      <div className="actions"><button className="btn pri" disabled={!me} onClick={save}>Сохранить</button></div>
    </Sheet>
  );
}
