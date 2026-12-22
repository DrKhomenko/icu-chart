// Заполнение карточки пациента/владельца по фото (локальный OCR-воркер) или вставкой Live Text.
// Ничего не сохраняется автоматически: подставленные поля подсвечиваются янтарной рамкой до проверки врачом.
import { useRef, useState } from 'react';
import { hasParsedFields, parsePatientCard, type FieldConfidence, type PatientCardDraft } from '../core/patientCardOcr';
import { labOcrAvailable, labOcrErrorText, recognizeFile } from './labOcr';

export type PhotoFieldKey = 'name' | 'code' | 'species' | 'ownerName' | 'ownerPhone' | 'birthDate' | 'ageYears' | 'ageMonths';
export type PhotoFieldMap = Partial<Record<PhotoFieldKey, FieldConfidence>>;

export function photoFieldClass(map: PhotoFieldMap, key: PhotoFieldKey): string {
  const c = map[key];
  return c ? (c === 'low' ? 'photo-check low' : 'photo-check') : '';
}

export function PatientPhotoFill({
  onApply,
  hasHighlights,
  onConfirmAll,
}: {
  onApply: (draft: PatientCardDraft) => void;
  hasHighlights: boolean;
  onConfirmAll: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState('');
  const [paste, setPaste] = useState('');
  const [note, setNote] = useState('');
  const [lastDraft, setLastDraft] = useState<PatientCardDraft | null>(null);
  const camRef = useRef<HTMLInputElement | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);
  const canOcr = labOcrAvailable();

  const applyText = (text: string, fromPhoto: boolean) => {
    const draft = parsePatientCard(text);
    setLastDraft(draft);
    if (!hasParsedFields(draft)) {
      setNote(
        fromPhoto && text.trim() && !/[А-Яа-яЁё]/.test(text)
          ? 'Локальный OCR прочитал только цифры/латиницу. Для кириллицы выделите текст на фото (Live Text на iPad/iPhone) и вставьте ниже.'
          : 'Поля карточки не определились. Можно вставить текст вручную ниже или заполнить форму.',
      );
      return;
    }
    onApply(draft);
    setNote(
      fromPhoto && !/[А-Яа-яЁё]/.test(text)
        ? 'С фото распознаны цифры/латиница. Для ФИО и клички на русском можно вставить Live Text ниже.'
        : '',
    );
  };

  const onFile = async (file?: File) => {
    if (!file) return;
    setNote('');
    setBusy('Загружаю модели…');
    try {
      const text = await recognizeFile(
        file,
        (d, t) => setBusy(`Читаю фото (${d}/${t})…`),
        s => setBusy(s === 'load' ? 'Загружаю модели…' : 'Читаю фото…'),
      );
      setPaste(text);
      applyText(text, true);
    } catch (e) {
      setNote('Не удалось прочитать фото: ' + labOcrErrorText(e) + '. Можно вставить текст с фото вручную.');
    } finally {
      setBusy('');
      if (camRef.current) camRef.current.value = '';
      if (fileRef.current) fileRef.current.value = '';
    }
  };

  return (
    <div className="photo-fill-wrap">
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
        <button className="btn sec" type="button" onClick={() => setOpen(v => !v)}>
          {open ? 'Скрыть фото-заполнение' : 'Заполнить с фото'}
        </button>
        {hasHighlights && (
          <button className="pill amber" type="button" onClick={onConfirmAll}>
            Подтвердить поля с фото
          </button>
        )}
      </div>

      {hasHighlights && (
        <div className="photo-review-box">
          <div style={{ fontSize: 13, fontWeight: 600 }}>Поля с фото отмечены янтарной рамкой — проверьте перед сохранением</div>
          <div className="muted small" style={{ marginTop: 2 }}>Автоматически ничего не сохраняется: поправьте нужное или нажмите «Подтвердить поля с фото».</div>
        </div>
      )}

      {open && (
        <div className="photo-fill-panel">
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <button className="btn pri" type="button" disabled={!canOcr || !!busy} onClick={() => camRef.current?.click()}>Снять фото</button>
            <button className="btn sec" type="button" disabled={!canOcr || !!busy} onClick={() => fileRef.current?.click()}>Из галереи</button>
          </div>
          <input ref={camRef} type="file" accept="image/*" capture="environment" hidden onChange={e => void onFile(e.target.files?.[0])} />
          <input ref={fileRef} type="file" accept="image/*" hidden onChange={e => void onFile(e.target.files?.[0])} />
          {!canOcr && <div className="muted small">На этом устройстве локальный OCR недоступен — скопируйте текст с фото через Live Text и вставьте ниже.</div>}
          {busy && <div className="muted small">{busy}</div>}
          <div className="field w" style={{ marginTop: 6 }}>
            <label>Текст с карточки / фото (Live Text)</label>
            <textarea
              rows={3}
              value={paste}
              onChange={e => setPaste(e.target.value)}
              placeholder={'Кличка: Барсик\nВид: кот\nВладелец: Иванов И.И.\nТел: +7 978 ...'}
              style={{ fontSize: 15 }}
            />
          </div>
          <div style={{ display: 'flex', gap: 8 }}>
            <button className="btn sec" type="button" disabled={!paste.trim() || !!busy} onClick={() => applyText(paste, false)}>
              Подставить в поля
            </button>
          </div>
          {note && <div className="photo-review-box small">{note}</div>}
          {lastDraft?.breed && (
            <div className="muted small">Порода с фото: <b>{lastDraft.breed.value}</b></div>
          )}
          {lastDraft && lastDraft.unrecognizedLines.length > 0 && (
            <div className="muted small">Не разобрано: {lastDraft.unrecognizedLines.slice(0, 4).join(' · ')}</div>
          )}
        </div>
      )}
    </div>
  );
}
