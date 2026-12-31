// Единая форма внесения анализов в ОРИТ, выровненная 1-в-1 со справочником E-note.
// ОАК и БХ поддерживают заполнение с фото (OCR) прямо в поля бланка без «придуманных» показателей.
import { useRef, useState } from 'react';
import { useLabOcrLog } from './labOcrLog';
import { clockNow } from '../core/clock';
import { clinicClock, hourLabel } from '../core/day';
import { mergeLabCell, parseLabText, stampToIso, type LabPanel } from '../core/lab';
import {
  BIOCHEM_FIELDS,
  BIOCHEM_GROUPS,
  EXTERNAL_LAB_PRESETS,
  FLUORO_FIELDS,
  LAB_KINDS,
  OAK_FIELDS,
  PCR_PANELS,
  URINE_FIELDS,
  buildPanelFromFields,
  labKindLabel,
  mapOcrToFields,
  speciesOfPatient,
  type LabFieldDef,
  type LabKind,
} from '../core/labCatalog';
import { addEvent, type MarkEvent, type PatientDay } from '../db/db';
import { Field, Sheet, useInitials, useSaveGuard } from './common';
import { labOcrAvailable, labOcrErrorText, recognizeFile } from './labOcr';
import { MeLine, NeedInitials } from './sheets';

const pad = (n: number) => String(n).padStart(2, '0');
const localNow = () => {
  const d = clockNow();
  return `${clinicClock(d).getFullYear()}-${pad(clinicClock(d).getMonth() + 1)}-${pad(clinicClock(d).getDate())}T${pad(clinicClock(d).getHours())}:${pad(clinicClock(d).getMinutes())}`;
};

type FieldState = { value: string; unit?: string; ref?: string; flag?: string; error?: boolean; ocrFrom?: string };

export function LabFormSheet({
  day, slot, cur, initialKind, species, onClose, onSaved,
}: {
  day: PatientDay;
  slot: number;
  cur: MarkEvent | undefined;
  initialKind: LabKind;
  species?: string;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [saveBusy, saveBusyGuard] = useSaveGuard();
  const [me] = useInitials();
  const ocrLog = useLabOcrLog(day);
  const [kind, setKind] = useState<LabKind>(initialKind);
  const [taken, setTaken] = useState(localNow());
  const [values, setValues] = useState<Record<string, FieldState>>({});
  const [biochemGroup, setBiochemGroup] = useState<(typeof BIOCHEM_GROUPS)[number]>('Все');
  const [showAllFluoro, setShowAllFluoro] = useState(false);

  const sp = speciesOfPatient(species);
  const defaultPcr = PCR_PANELS.find(p => p.species === sp)?.id ?? PCR_PANELS[0].id;
  const [pcrId, setPcrId] = useState(defaultPcr);
  const [extTitle, setExtTitle] = useState('');
  const [extPending, setExtPending] = useState(false);
  const [note, setNote] = useState('');

  // OCR state (только для ОАК и БХ)
  const [ocrBusy, setOcrBusy] = useState('');
  const [ocrErr, setOcrErr] = useState('');
  // Модели не загрузились: фото только распознаётся (не хранится), поэтому кнопки фото гасим до переоткрытия бланка.
  const [ocrDown, setOcrDown] = useState('');
  const [ocrPasteOpen, setOcrPasteOpen] = useState(false);
  const [ocrPaste, setOcrPaste] = useState('');
  const [unparsed, setUnparsed] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);
  const camRef = useRef<HTMLInputElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const canOcr = labOcrAvailable();

  const switchKind = (next: LabKind) => {
    if (next === kind) return;
    ocrLog.cancelAll();
    setKind(next);
    setValues({});
    setUnparsed([]);
    setOcrErr('');
    setOcrPasteOpen(false);
    setNote('');
  };

  const setVal = (code: string, value: string) =>
    setValues(prev => ({ ...prev, [code]: { ...(prev[code] ?? {}), value } }));

  const toggleCheckbox = (code: string, opt: string) => {
    const curList = (values[code]?.value ?? '').split(',').map(s => s.trim()).filter(Boolean);
    const next = curList.includes(opt) ? curList.filter(x => x !== opt) : [...curList, opt];
    setVal(code, next.join(', '));
  };

  const applyOcrText = (raw: string) => {
    const parsed = parseLabText(raw);
    const fields = kind === 'oak' ? OAK_FIELDS : BIOCHEM_FIELDS;
    const mapped = mapOcrToFields(fields, parsed);
    if (!Object.keys(mapped.values).length) {
      setOcrErr('Показатели для этого бланка не найдены. Проверьте выбранный тип (ОАК / БХ) или снимите бланк ровнее.');
      setUnparsed(mapped.unparsed);
      return;
    }
    setValues(prev => ({ ...prev, ...mapped.values }));
    setUnparsed(mapped.unparsed);
    if (mapped.takenAt) setTaken(mapped.takenAt);
    setOcrErr('');
    setOcrPasteOpen(false);
  };

  const onOcrFile = async (f: File | undefined) => {
    if (!f) return;
    setOcrErr('');
    setOcrBusy('Открываю фото…');
    const attempt = ocrLog.start(kind);
    try {
      const text = await recognizeFile(
        f,
        (d, t) => setOcrBusy(`Читаю строки: ${d} из ${t}`),
        s => setOcrBusy(s === 'load' ? 'Загружаю модели распознавания…' : 'Читаю строки…'),
      );
      ocrLog.result(attempt, text, kind === 'oak' ? OAK_FIELDS : BIOCHEM_FIELDS);
      applyOcrText(text);
    } catch (e) {
      ocrLog.fail(attempt, e);
      const t = labOcrErrorText(e);
      if (t.startsWith('загрузка моделей')) setOcrDown(t); else setOcrErr(t);
    } finally {
      setOcrBusy('');
      if (camRef.current) camRef.current.value = '';
      if (fileRef.current) fileRef.current.value = '';
    }
  };

  const pcrPanel = PCR_PANELS.find(p => p.id === pcrId) ?? PCR_PANELS[0];
  const pcrFields: LabFieldDef[] = pcrPanel.pathogens.map(p => ({
    code: p.code, label: p.code, unit: '', group: 'Возбудитель', input: 'radio',
    options: ['Отрицательный (норма)', 'Положительный'], guid: p.guid,
  }));

  const activeFields: readonly LabFieldDef[] =
    kind === 'oak' ? OAK_FIELDS
    : kind === 'biochem' ? BIOCHEM_FIELDS
    : kind === 'urine' ? URINE_FIELDS
    : kind === 'pcr' ? pcrFields
    : kind === 'fluoro' ? FLUORO_FIELDS
    : [];

  const filledCount = activeFields.filter(f => (values[f.code]?.value ?? '').trim() || values[f.code]?.error).length;
  const takenIso = stampToIso(taken);
  const canSave = !!me && !!takenIso && (
    kind === 'external'
      ? !!(extTitle.trim() && (extPending || note.trim()))
      : filledCount > 0 || !!note.trim()
  );

  const save = async () => {
    if (!canSave || !takenIso) return;
    setSaving(true);
    try {
      const panel: LabPanel = buildPanelFromFields({
        kind,
        fields: activeFields,
        values,
        takenAt: taken,
        confirmedBy: me,
        title: kind === 'pcr' ? pcrPanel.label : kind === 'external' ? extTitle : undefined,
        note,
        pending: kind === 'external' ? extPending : undefined,
      });
      ocrLog.attach(panel);
      const merged = mergeLabCell(cur && cur.status !== 'void' ? cur : undefined, panel);
      await addEvent({
        patientDayId: day.id,
        kind: 'lab',
        rowId: 'labs',
        slot,
        time: takenIso,
        value: merged.value,
        labs: merged.labs,
        status: 'done',
        authorInitials: me,
      });
      ocrLog.saved(panel);
      onSaved();
    } catch (e) {
      setOcrErr(labOcrErrorText(e));
      setSaving(false);
    }
  };

  const renderNumRow = (f: LabFieldDef) => {
    const st = values[f.code];
    return (
      <div key={f.code} style={{ marginBottom: 8 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <label style={{ flex: 1, fontSize: 14, lineHeight: 1.25 }}>
            {f.label}
            {f.unit && <span className="muted" style={{ marginLeft: 6, fontSize: 12 }}>{f.unit}</span>}
          </label>
          <input
            type="text"
            inputMode={f.input === 'text' ? 'text' : 'decimal'}
            value={st?.value ?? ''}
            placeholder="—"
            aria-label={f.label}
            onChange={e => setVal(f.code, e.target.value)}
            style={{
              width: f.input === 'text' ? 140 : 104,
              minHeight: 44,
              fontSize: 16,
              padding: '6px 10px',
              borderRadius: 8,
              border: st?.ocrFrom ? '1.5px solid #d97706' : '1px solid var(--bd, #cbd5e1)',
              background: st?.ocrFrom ? 'rgba(217,119,6,0.08)' : undefined,
            }}
          />
        </div>
        {st?.ocrFrom && (
          <div style={{ fontSize: 12, color: '#b45309', marginTop: 2 }}>
            OCR прочитал как «{st.ocrFrom}» — сверьте с бланком
          </div>
        )}
      </div>
    );
  };

  const oakCore = OAK_FIELDS.filter(f => f.group === 'Общие показатели');
  const oakDiff = OAK_FIELDS.filter(f => f.group === 'Лейкоформула');
  const oakDiffFilled = oakDiff.filter(f => (values[f.code]?.value ?? '').trim()).length;

  const biochemShown = biochemGroup === 'Все' ? BIOCHEM_FIELDS : BIOCHEM_FIELDS.filter(f => f.group === biochemGroup);

  const urineCore = URINE_FIELDS.filter(f => f.group === 'Физико-химия');
  const urineMicro = URINE_FIELDS.filter(f => f.group === 'Микроскопия осадка');
  const urineMicroFilled = urineMicro.filter(f => (values[f.code]?.value ?? '').trim()).length;

  const fluoroShown = showAllFluoro || !sp
    ? FLUORO_FIELDS
    : FLUORO_FIELDS.filter(f => !f.species || f.species === sp);

  return (
    <Sheet title={`${labKindLabel(kind)} · ${hourLabel(slot)}:00`} onClose={onClose} wide>
      <NeedInitials />

      {/* 6 разделов в точном порядке E-note: ОАК / БХ / ОАМ / ПЦР / Флуоро / Сторонняя */}
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginBottom: 12 }}>
        {LAB_KINDS.map(k => (
          <button
            key={k.id}
            type="button"
            className={kind === k.id ? 'btn pri' : 'btn sec'}
            style={{ minHeight: 44, padding: '8px 12px', fontSize: 14 }}
            onClick={() => switchKind(k.id)}
          >
            {k.short}
          </button>
        ))}
      </div>

      {/* OCR прямо в бланк для ОАК и БХ */}
      {(kind === 'oak' || kind === 'biochem') && (
        <div style={{ marginBottom: 12 }}>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
            <button type="button" className="btn sec" style={{ minHeight: 44 }} disabled={!canOcr || !!ocrBusy || !!ocrDown} onClick={() => camRef.current?.click()}>
              Снять фото
            </button>
            <button type="button" className="btn sec" style={{ minHeight: 44 }} disabled={!canOcr || !!ocrBusy || !!ocrDown} onClick={() => fileRef.current?.click()}>
              Из галереи
            </button>
            <button type="button" className="btn sec" style={{ minHeight: 44 }} disabled={!!ocrBusy} onClick={() => setOcrPasteOpen(x => !x)}>
              Вставить текст
            </button>
          </div>
          <input ref={camRef} type="file" accept="image/*" capture="environment" hidden onChange={e => onOcrFile(e.target.files?.[0])} />
          <input ref={fileRef} type="file" accept="image/*" hidden onChange={e => onOcrFile(e.target.files?.[0])} />
          {ocrBusy && <div className="info" style={{ marginTop: 8 }}>{ocrBusy}</div>}
          {ocrDown && (
            <details className="muted" style={{ marginTop: 8, fontSize: 14 }}>
              <summary>Распознавание фото сейчас недоступно, введите значения вручную или вставьте текст</summary>
              <div style={{ marginTop: 4, fontSize: 12, wordBreak: 'break-word' }}>{ocrDown}</div>
            </details>
          )}
          {ocrPasteOpen && (
            <div style={{ marginTop: 8 }}>
              <textarea
                rows={4}
                value={ocrPaste}
                onChange={e => setOcrPaste(e.target.value)}
                placeholder={kind === 'oak' ? 'WBC 12.4\nHCT 38.2%' : 'UREA 24\nCREA 1.1\nALT 62'}
                style={{ width: '100%', fontSize: 16, padding: 8, borderRadius: 8 }}
              />
              <button type="button" className="btn sec" style={{ minHeight: 44, marginTop: 6 }} disabled={!ocrPaste.trim()} onClick={() => applyOcrText(ocrPaste)}>
                Заполнить поля
              </button>
            </div>
          )}
          {ocrErr && <div className="err" style={{ marginTop: 8 }}>{ocrErr}</div>}
        </div>
      )}

      <div className="fields" style={{ marginBottom: 10 }}>
        <Field label="Время забора" type="datetime-local" value={taken} onChange={setTaken} wide />
      </div>

      {/* ОАК */}
      {kind === 'oak' && <>
        <div>{oakCore.map(renderNumRow)}</div>
        <details style={{ marginTop: 10 }} open={oakDiffFilled > 0}>
          <summary style={{ cursor: 'pointer', padding: '10px 0', fontWeight: 600 }}>
            Лейкоформула{oakDiffFilled > 0 ? ` (${oakDiffFilled})` : ''}
          </summary>
          <div style={{ marginTop: 6 }}>{oakDiff.map(renderNumRow)}</div>
        </details>
      </>}

      {/* БХ (включая общий Ca в Почках и ионизированный iCa в Электролитах) */}
      {kind === 'biochem' && <>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginBottom: 10 }}>
          {BIOCHEM_GROUPS.map(g => (
            <button
              key={g}
              type="button"
              className={biochemGroup === g ? 'btn pri' : 'btn sec'}
              style={{ minHeight: 44, padding: '6px 12px', fontSize: 14 }}
              onClick={() => setBiochemGroup(g)}
            >
              {g}
            </button>
          ))}
        </div>
        <div>{biochemShown.map(renderNumRow)}</div>
      </>}

      {/* ОАМ */}
      {kind === 'urine' && <>
        {urineCore.map(f => {
          if (f.input === 'radio' && f.options) {
            const curV = values[f.code]?.value ?? '';
            return (
              <div key={f.code} style={{ marginBottom: 10 }}>
                <div className="muted small" style={{ marginBottom: 4 }}>{f.label}</div>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                  {f.options.map(opt => (
                    <button
                      key={opt}
                      type="button"
                      className={curV === opt ? 'btn pri' : 'btn sec'}
                      style={{ minHeight: 44, padding: '6px 10px', fontSize: 13 }}
                      onClick={() => setVal(f.code, curV === opt ? '' : opt)}
                    >
                      {opt}
                    </button>
                  ))}
                </div>
              </div>
            );
          }
          if (f.input === 'checkbox' && f.options) {
            const curList = (values[f.code]?.value ?? '').split(',').map(s => s.trim()).filter(Boolean);
            return (
              <div key={f.code} style={{ marginBottom: 10 }}>
                <div className="muted small" style={{ marginBottom: 4 }}>{f.label}</div>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                  {f.options.map(opt => (
                    <button
                      key={opt}
                      type="button"
                      className={curList.includes(opt) ? 'btn pri' : 'btn sec'}
                      style={{ minHeight: 44, padding: '6px 10px', fontSize: 13 }}
                      onClick={() => toggleCheckbox(f.code, opt)}
                    >
                      {opt}
                    </button>
                  ))}
                </div>
              </div>
            );
          }
          return renderNumRow(f);
        })}
        <details style={{ marginTop: 10 }} open={urineMicroFilled > 0}>
          <summary style={{ cursor: 'pointer', padding: '10px 0', fontWeight: 600 }}>
            Микроскопия осадка{urineMicroFilled > 0 ? ` (${urineMicroFilled})` : ''}
          </summary>
          <div style={{ marginTop: 6 }}>{urineMicro.map(renderNumRow)}</div>
        </details>
      </>}

      {/* ПЦР */}
      {kind === 'pcr' && <>
        <div className="muted small" style={{ marginBottom: 6 }}>Панель ПЦР</div>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginBottom: 12 }}>
          {PCR_PANELS.map(p => (
            <button
              key={p.id}
              type="button"
              className={pcrId === p.id ? 'btn pri' : 'btn sec'}
              style={{ minHeight: 44, padding: '6px 10px', fontSize: 13 }}
              onClick={() => { setPcrId(p.id); setValues({}); }}
            >
              {p.label.replace(/^ПЦР /, '')}
            </button>
          ))}
        </div>
        {pcrPanel.pathogens.map(pathogen => {
          const curV = values[pathogen.code]?.value ?? '';
          return (
            <div key={pathogen.code} style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8 }}>
              <div style={{ flex: 1, fontSize: 14 }}>{pathogen.code}</div>
              <button
                type="button"
                className={curV === 'Отрицательный (норма)' ? 'btn pri' : 'btn sec'}
                style={{ minHeight: 44, minWidth: 64, fontSize: 14 }}
                onClick={() => setVal(pathogen.code, curV === 'Отрицательный (норма)' ? '' : 'Отрицательный (норма)')}
              >
                Отр
              </button>
              <button
                type="button"
                className={curV === 'Положительный' ? 'btn pri' : 'btn sec'}
                style={{ minHeight: 44, minWidth: 64, fontSize: 14, ...(curV === 'Положительный' ? { background: '#b3261e', borderColor: '#b3261e', color: '#fff' } : {}) }}
                onClick={() => setVal(pathogen.code, curV === 'Положительный' ? '' : 'Положительный')}
              >
                Пол
              </button>
            </div>
          );
        })}
      </>}

      {/* Флуориметрический (Vcheck) */}
      {kind === 'fluoro' && <>
        <div>{fluoroShown.map(renderNumRow)}</div>
        {sp && (
          <button
            type="button"
            className="btn sec"
            style={{ minHeight: 44, marginTop: 4 }}
            onClick={() => setShowAllFluoro(x => !x)}
          >
            {showAllFluoro ? 'Только по виду пациента' : 'Показать все 11 маркеров Vcheck'}
          </button>
        )}
      </>}

      {/* Сторонняя лаборатория (Инвитро и др.) */}
      {kind === 'external' && <>
        <div className="muted small" style={{ marginBottom: 6 }}>Быстрый выбор исследования</div>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginBottom: 10 }}>
          {EXTERNAL_LAB_PRESETS.map(p => (
            <button
              key={p}
              type="button"
              className={extTitle === p ? 'btn pri' : 'btn sec'}
              style={{ minHeight: 44, padding: '6px 10px', fontSize: 13 }}
              onClick={() => setExtTitle(p)}
            >
              {p}
            </button>
          ))}
        </div>
        <div className="fields">
          <Field label="Название исследования" value={extTitle} onChange={setExtTitle} wide />
        </div>
        <div style={{ display: 'flex', gap: 8, margin: '10px 0' }}>
          <button type="button" className={!extPending ? 'btn pri' : 'btn sec'} style={{ minHeight: 44 }} onClick={() => setExtPending(false)}>
            Готов
          </button>
          <button type="button" className={extPending ? 'btn pri' : 'btn sec'} style={{ minHeight: 44 }} onClick={() => setExtPending(true)}>
            Ожидается
          </button>
        </div>
      </>}

      {/* Примечание / результат */}
      <div className="field w" style={{ marginTop: 10 }}>
        <label>{kind === 'external' ? 'Результат / заключение' : 'Примечание (необязательно)'}</label>
        <textarea
          rows={kind === 'external' ? 4 : 2}
          value={note}
          onChange={e => setNote(e.target.value)}
          placeholder={kind === 'external' ? 'Вставьте текст результата или заключение лаборатории…' : 'Комментарий к бланку…'}
          style={{ width: '100%', fontSize: 16, padding: 8, borderRadius: 8 }}
        />
      </div>

      {/* Неразобранные строки OCR — всегда свёрнуты, никогда не плодят «придуманные» показатели */}
      {unparsed.length > 0 && (
        <details className="info" style={{ marginTop: 10 }}>
          <summary>Не разобрано строк с фото: {unparsed.length}</summary>
          <div className="small" style={{ marginTop: 6, whiteSpace: 'pre-wrap' }}>{unparsed.join('\n')}</div>
        </details>
      )}

      <MeLine />
      <div className="actions">
        <button type="button" className="btn ok" style={{ minHeight: 44 }} disabled={!canSave || saving || saveBusy} onClick={saveBusyGuard(save)}>
          Сохранить
        </button>
      </div>
    </Sheet>
  );
}
