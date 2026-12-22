import { useEffect, useRef, useState } from 'react';
import { applyApprovedReference, applyReference, currentReference, setApprovedRefFlag } from '../db/db';
import { emptyTemplate, exportReference, parseReference, previewImport, type ListDiff, type ParsedRef, type Preview } from '../core/reference';
import { APPROVED_FILE, APPROVED_TITLE, approvedText, parseApproved } from '../core/approved';
import { ymd } from '../core/day';
import { InitialsPicker, Sheet, useInitials } from './common';

function download(name: string, text: string) {
  const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
  const a = document.createElement('a'); a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 2000);
}
const list = (l: ListDiff | null, what: string) => l && (l.added.length + l.removed.length + l.changed.length > 0) ? <div>{what}: {l.added.length ? `добавится ${l.added.length}` : ''}{l.changed.length ? ` · изменится ${l.changed.length}` : ''}{l.removed.length ? ` · удалится ${l.removed.length}` : ''}</div> : null;

export function ReferenceSheet({ onClose }: { onClose: () => void }) {
  const [me] = useInitials();
  const file = useRef<HTMLInputElement>(null);
  const [state, setState] = useState<{ name: string; errors: string[]; warnings: string[]; data?: ParsedRef; preview?: Preview } | null>(null);
  const [done, setDone] = useState('');
  const exp = async () => { const c = await currentReference(); download(`icu-reference-${ymd(new Date())}.json`, exportReference(c, c.normsVersion, new Date().toISOString())); };
  const pick = async (f: File | undefined) => {
    if (!f) return; setDone('');
    const r = parseReference(await f.text());
    setState({ name: f.name, errors: r.errors, warnings: r.warnings, data: r.data, preview: r.ok && r.data ? previewImport(await currentReference(), r.data) : undefined });
  };
  const run = async () => {
    if (!state?.data || !me) return;
    const r = await applyReference(state.data, me);
    setDone(`Импортировано: ${r.changes} изм.${r.normsVersion ? `, нормы — версия ${r.normsVersion}` : ''}`); setState(null);
  };
  const p = state?.preview;
  return (
    <Sheet title="Справочники: файл" onClose={onClose}>
      <div className="muted small" style={{ marginBottom: 10 }}>Нормы, препараты, пути введения, кратности, сотрудники, слизистые, стул, рвота и сознание одним JSON-файлом. Формат описан в REFERENCE-FORMAT.md. Данные остаются на этом устройстве.</div>
      {!me && <div style={{ marginBottom: 12 }}><div className="err" style={{ marginBottom: 8 }}>Для импорта выберите, кто вносит</div><InitialsPicker compact /></div>}
      <div className="actions" style={{ marginTop: 0 }}>
        <button className="btn sec" onClick={exp}>Экспорт</button>
        <button className="btn sec" onClick={() => download('icu-reference-template.json', emptyTemplate())}>Пустой шаблон</button>
        <button className="btn sec" onClick={() => download(APPROVED_FILE, approvedText())}>Скачать справочник (утверждён 22.12.2026, v2)</button>
        <button className="btn sec" onClick={() => file.current?.click()}>Импорт…</button>
      </div>
      <input ref={file} type="file" accept="application/json,.json" style={{ display: 'none' }} onChange={e => { void pick(e.target.files?.[0]); e.target.value = ''; }} />
      {done && <div className="info" style={{ marginTop: 12 }}>{done}</div>}
      {state && (
        <div style={{ marginTop: 14 }}>
          <div className="h" style={{ margin: '0 0 8px' }}><span>Предпросмотр · {state.name}</span></div>
          {state.errors.length > 0 && <div className="info" style={{ borderLeft: '4px solid var(--oor)' }}>{state.errors.map((e, i) => <div key={i}>{e}</div>)}<div className="muted small">Исправьте файл и выберите снова.</div></div>}
          {state.warnings.map((w, i) => <div key={i} className="muted small">{w}</div>)}
          {p && <div className="info">
            {p.total === 0 ? 'Изменений нет: файл совпадает с текущими справочниками.' : <>
              {p.normChanges > 0 && <div>Нормы: изменится полей {p.normChanges} (будет новая версия)</div>}
              {list(p.drugs, 'Препараты')}{list(p.routes, 'Пути введения')}{list(p.freqs, 'Кратности')}{list(p.staff, 'Сотрудники')}{list(p.mucosa, 'Слизистые')}{list(p.stool, 'Стул')}{list(p.vomit, 'Рвота')}{list(p.mental, 'Сознание / боль')}
              <div className="muted small">Раздел из файла заменяет текущий целиком; группы норм, которых нет в файле, не меняются. Всё попадёт в журнал правок.</div></>}
          </div>}
          {p && p.total > 0 && <div className="actions"><button className="btn pri" disabled={!me} onClick={run}>Импортировать</button></div>}
        </div>
      )}
    </Sheet>
  );
}


/** Разовое предложение импортировать утверждённый справочник, если на устройстве уже есть свои данные. */
export function ApprovedOffer({ onClose }: { onClose: () => void }) {
  const [me] = useInitials();
  const [preview, setPreview] = useState<Preview | null>(null);
  const [done, setDone] = useState('');
  const [err, setErr] = useState('');
  useEffect(() => { void currentReference().then(cur => setPreview(previewImport(cur, parseApproved()))); }, []);
  const run = async () => {
    if (!me) return;
    const r = await applyApprovedReference();
    setDone(`Импортировано: ${r.changes} изм.${r.normsVersion ? `, нормы — версия ${r.normsVersion}` : ''}`);
  };
  const later = () => { setApprovedRefFlag('dismissed'); onClose(); };
  return (
    <Sheet title={`Доступен ${APPROVED_TITLE}`} onClose={later}>
      <div className="muted small" style={{ marginBottom: 10 }}>На этом устройстве уже есть справочники. Это обновление утверждённого справочника ОРИТ v2 от 22.12.2026 (А. Хоменко): 137 препаратов с торговыми синонимами из E-note, разрешёнными путями и формами выпуска. Разделы из файла (нормы, препараты, пути, кратности, слизистые) заменят текущие; сотрудники и списки стула, рвоты и сознания, которых в файле нет, не изменятся. Нужно подтверждение.</div>
      {!me && <div style={{ marginBottom: 12 }}><div className="err" style={{ marginBottom: 8 }}>Для импорта выберите, кто вносит</div><InitialsPicker compact /></div>}
      {err && <div className="err">{err}</div>}
      {done && <div className="info">{done}<div className="actions"><button className="btn pri" onClick={onClose}>Закрыть</button></div></div>}
      {!done && preview && <div className="info">
        {preview.total === 0 ? 'Файл совпадает с текущими справочниками.' : <>
          {preview.normChanges > 0 && <div>Нормы: изменится полей {preview.normChanges} (будет новая версия)</div>}
          {list(preview.drugs, 'Препараты')}{list(preview.routes, 'Пути введения')}{list(preview.freqs, 'Кратности')}{list(preview.mucosa, 'Слизистые')}
        </>}
      </div>}
      {!done && <div className="actions">
        <button className="btn pri" disabled={!me || !preview || preview.total === 0} onClick={run}>Импортировать</button>
        <button className="btn sec" onClick={later}>Позже</button>
      </div>}
    </Sheet>
  );
}
