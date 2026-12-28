import { clockIso } from '../core/clock';
import { useRef, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { applyReference, currentReference, refList } from '../db/db';
import { BOLUS_UNITS, CRI_UNITS, parseReference, REF_FORMAT, type Drug } from '../core/reference';
import { FREQ_KIND_LABEL, type Freq, type FreqKind } from '../core/freq';
import type { Mucosa, Staff } from '../core/lists';
import { Field, InitialsPicker, Sheet, useInitials } from './common';
import { INITIALS_REQUIRED, addedByCaption, drugKey, drugMatches, editedByCaption, initialsOk, stampEditedDrugs, stampNewDrugs } from '../core/drugAdded';
import { parseApproved } from '../core/approved';
import { StaffDirectory } from './StaffDirectory';
const APPROVED_NAMES = new Set((parseApproved().drugs ?? []).map(d => drugKey(d.name)));

type Key = 'drugs' | 'routes' | 'frequencies' | 'staff' | 'mucosa' | 'stool' | 'vomit' | 'mental';
const TABS: { k: Key; l: string; hint: string }[] = [
  { k: 'drugs', l: 'Препараты', hint: 'Название, концентрация и путь по умолчанию подставляются в назначение. Диапазоны болюса и CRI задаются отдельно для собаки и кошки. Щенку и котёнку взрослые диапазоны не переносятся.' },
  { k: 'routes', l: 'Пути введения', hint: 'Эти пути появятся кнопками в назначении.' },
  { k: 'frequencies', l: 'Кратности', hint: 'Кнопки кратности в назначении: число введений в сутки, интервал и необязательные фиксированные часы. BID по умолчанию — ровно каждые 12 часов.' },
  { k: 'staff', l: 'Сотрудники', hint: 'ФИО, инициалы и роль. Активные сотрудники — кнопки в «Кто отмечает». Ушедшего переведите в архив: из выбора он пропадёт, его старые отметки останутся.' },
  { k: 'mucosa', l: 'Слизистые', hint: 'Описание и цвет плашки в быстром вводе. Свой список можно менять.' },
  { k: 'stool', l: 'Стул', hint: 'Дополнительные варианты для строки «Стул». Пока пусто — кнопки «было» / «не было».' },
  { k: 'vomit', l: 'Рвота', hint: 'Дополнительные варианты для строки «Рвота». Пока пусто — кнопки «было» / «не было».' },
  { k: 'mental', l: 'Сознание / боль', hint: 'Варианты для кнопок строки «Сознание / боль». Пока пусто — только текст.' },
];
import { CONC_UNITS } from '../core/tablets';
const emptyDrug: Drug = { name: '', concentration: '', concUnit: 'мг/мл', defaultRoute: '', bolusUnit: 'мг/кг', bolusDogMin: '', bolusDogMax: '', bolusCatMin: '', bolusCatMax: '', bolusSource: '', criUnit: '', criDogMin: '', criDogMax: '', criCatMin: '', criCatMax: '', criSource: '', note: '' };
/** В редакторе общие старые поля показываем как диапазон обоих видов; щенку/котёнку их не подставляем. */
function showDrug(d: Drug): Drug {
  return { ...emptyDrug, ...d,
    bolusUnit: d.bolusUnit || 'мг/кг',
    bolusDogMin: d.bolusDogMin || d.doseMin || '', bolusDogMax: d.bolusDogMax || d.doseMax || '',
    bolusCatMin: d.bolusCatMin || d.doseMin || '', bolusCatMax: d.bolusCatMax || d.doseMax || '',
    criDogMin: d.criDogMin || d.criMin || '', criDogMax: d.criDogMax || d.criMax || '',
    criCatMin: d.criCatMin || d.criMin || '', criCatMax: d.criCatMax || d.criMax || '',
    doseMin: '', doseMax: '', criMin: '', criMax: '' };
}


function Del({ onClick }: { onClick: () => void }) { return <button className="btn danger rowdel" aria-label="Убрать строку" onClick={onClick}>Убрать</button>; }

function Editor({ k, saved, onDone }: { k: Key; saved: unknown[]; onDone: (msg: string) => void }) {
  const [me] = useInitials();
  const [items, setItems] = useState<unknown[]>(() => JSON.parse(JSON.stringify(k === 'drugs' ? (saved as Drug[]).map(showDrug) : saved)));
  const [errs, setErrs] = useState<string[]>([]);
  // Строки препаратов, добавленные кнопкой «+ Добавить» в этом редакторе → инициалы «кто добавил» (по умолчанию — выбранные на устройстве).
  const newBy = useRef(new WeakMap<object, string>());
  const touched = useRef(new WeakSet<object>());
  const [q, setQ] = useState('');
  const [open, setOpen] = useState<Set<number>>(new Set());
  const upd = (i: number, patch: object) => setItems(items.map((x, j) => {
    if (j !== i) return x;
    if (typeof x === 'string') return (patch as { v: string }).v;
    const next = { ...(x as object), ...patch };
    const nb = newBy.current.get(x as object); if (nb !== undefined) { newBy.current.delete(x as object); newBy.current.set(next, nb); }
    touched.current.add(next);
    return next;
  }));
  const rm = (i: number) => setItems(items.filter((_, j) => j !== i));
  const isNewRow = (x: unknown) => typeof x === 'object' && x !== null && newBy.current.has(x as object);
  const addRow = () => {
    const b = blank();
    if (k === 'drugs') { newBy.current.set(b as object, me); setQ(''); }
    setItems([...items, b]);
  };
  const setRowBy = (x: object, v: string) => { newBy.current.set(x, v); setItems([...items]); };
  const blank = (): unknown => k === 'drugs' ? { ...emptyDrug } : k === 'staff' ? { fullName: '', initials: '', role: '' } : k === 'mucosa' ? { name: '', color: '#CCCCCC' } : k === 'frequencies' ? { label: '', kind: 'timed', perDay: null, intervalH: null, fixedHours: [] } : '';
  const save = async () => {
    const cleaned = items.filter(x => typeof x === 'string' ? x.trim() : k === 'frequencies' ? !!(x as Freq).label.trim() : Object.values(x as object).some(v => String(v).trim() && v !== '#CCCCCC' && v !== 'мг/мл' && v !== 'мг/кг' && v !== 'timed'));
    const r = parseReference(JSON.stringify({ format: REF_FORMAT, formatVersion: 1, [k]: cleaned }));
    if (!r.ok || !r.data) { setErrs(r.errors); return; }
    if (k === 'drugs' && r.data.drugs) {
      const byName = new Map<string, string>();
      for (const x of cleaned) if (isNewRow(x)) byName.set(drugKey((x as Drug).name), newBy.current.get(x as object) ?? '');
      const st = stampNewDrugs(r.data.drugs, saved as Drug[], byName, clockIso());
      if (st.missing.length) { setErrs(st.missing.map(n => `Препарат «${n}»: ${INITIALS_REQUIRED.toLowerCase()}`)); return; }
      const edited = new Set(cleaned.filter(x => !isNewRow(x) && touched.current.has(x as object)).map(x => drugKey((x as Drug).name)));
      const ed = stampEditedDrugs(st.drugs, edited, me, clockIso());
      if (ed.missing.length) { setErrs([`Для правки препаратов ${INITIALS_REQUIRED.toLowerCase()}`]); return; }
      r.data.drugs = ed.drugs;
    }
    const res = await applyReference(r.data, me);
    if (k === 'drugs') { newBy.current = new WeakMap(); touched.current = new WeakSet(); setOpen(new Set()); setItems(JSON.parse(JSON.stringify(await refList('drugs'))).map(showDrug)); }
    onDone(res.changes ? `Сохранено: ${res.changes} изм. (записано в журнал правок)` : 'Изменений нет');
  };
  return (
    <div>
      {k === 'drugs' && <Field label="Поиск по названию" value={q} onChange={setQ} placeholder="например, мароп" />}
      {items.map((x, i) => k === 'drugs' && q.trim() && !isNewRow(x) && !drugMatches(x as Drug, q) ? null : k === 'drugs' && !isNewRow(x) && !open.has(i) ? (() => { const d = x as Drug; return (
        <button key={i} className="lrow" style={{ display: 'block', width: '100%', textAlign: 'left' }} onClick={() => setOpen(new Set(open).add(i))}>
          <div><b>{d.name || 'Без названия'}</b>{APPROVED_NAMES.has(drugKey(d.name)) && <small className="muted" style={{ marginLeft: 8 }}>формуляр 26.11</small>}</div>
          <div className="muted small">{[[d.concentration, d.concUnit].filter(Boolean).join(' '), d.defaultRoute].filter(Boolean).join(' · ') || '—'}</div>
          {(addedByCaption(d) || editedByCaption(d)) && <div className="muted" style={{ fontSize: 12 }}>{[addedByCaption(d), editedByCaption(d)].filter(Boolean).join(' · ')}</div>}
        </button>); })() : (
        <div className="lrow" key={i}>
          {k === 'drugs' && (() => { const d = x as Drug; return <div className="fields">
            <Field label="Название" value={d.name} onChange={v => upd(i, { name: v })} wide />
            <Field label="Концентрация" value={d.concentration} inputMode="decimal" onChange={v => upd(i, { concentration: v })} />
            <div className="field"><label>Единица</label><select value={d.concUnit} onChange={e => upd(i, { concUnit: e.target.value })}>{[...CONC_UNITS, ...(d.concUnit && !(CONC_UNITS as readonly string[]).includes(d.concUnit) ? [d.concUnit] : [])].map(u => <option key={u}>{u}</option>)}</select></div>
            <Field label="Путь по умолчанию" value={d.defaultRoute} onChange={v => upd(i, { defaultRoute: v })} wide />
            <div className="field"><label>Единица болюса / прерывисто</label><select value={d.bolusUnit || 'мг/кг'} onChange={e => upd(i, { bolusUnit: e.target.value })}>
              {BOLUS_UNITS.map(u => <option key={u} value={u}>{u}</option>)}
            </select></div>
            <Field label="Болюс, собака, от" value={d.bolusDogMin ?? ''} inputMode="decimal" onChange={v => upd(i, { bolusDogMin: v })} />
            <Field label="Болюс, собака, до" value={d.bolusDogMax ?? ''} inputMode="decimal" onChange={v => upd(i, { bolusDogMax: v })} />
            <Field label="Болюс, кошка, от" value={d.bolusCatMin ?? ''} inputMode="decimal" onChange={v => upd(i, { bolusCatMin: v })} />
            <Field label="Болюс, кошка, до" value={d.bolusCatMax ?? ''} inputMode="decimal" onChange={v => upd(i, { bolusCatMax: v })} />
            <Field label="Источник болюса" value={d.bolusSource ?? ''} onChange={v => upd(i, { bolusSource: v })} wide />
            <div className="field"><label>Единица CRI</label><select value={d.criUnit ?? ''} onChange={e => upd(i, { criUnit: e.target.value })}>
              <option value="">не задана</option>
              {CRI_UNITS.map(u => <option key={u} value={u}>{u}</option>)}
            </select></div>
            <Field label="CRI, собака, от" value={d.criDogMin ?? ''} inputMode="decimal" onChange={v => upd(i, { criDogMin: v })} />
            <Field label="CRI, собака, до" value={d.criDogMax ?? ''} inputMode="decimal" onChange={v => upd(i, { criDogMax: v })} />
            <Field label="CRI, кошка, от" value={d.criCatMin ?? ''} inputMode="decimal" onChange={v => upd(i, { criCatMin: v })} />
            <Field label="CRI, кошка, до" value={d.criCatMax ?? ''} inputMode="decimal" onChange={v => upd(i, { criCatMax: v })} />
            <Field label="Источник CRI" value={d.criSource ?? ''} onChange={v => upd(i, { criSource: v })} wide />
            <Field label="Заметка" value={d.note ?? ''} onChange={v => upd(i, { note: v })} wide />
            {isNewRow(x) && <div className="field w"><label>Инициалы (кто добавляет) *</label>
              <input value={newBy.current.get(x as object) ?? ''} placeholder="напр. АК" autoCapitalize="characters" onChange={e => setRowBy(x as object, e.target.value)} />
            </div>}
            {!isNewRow(x) && addedByCaption(d) && <div className="muted w" style={{ fontSize: 12 }}>{addedByCaption(d)}</div>}
          </div>; })()}
          {k === 'staff' && (() => { const d = x as Staff; return <div className="fields" style={d.archived ? { opacity: .55 } : undefined}>
            <Field label="ФИО" value={d.fullName} onChange={v => upd(i, { fullName: v })} wide />
            <Field label="Инициалы" value={d.initials} onChange={v => upd(i, { initials: v.toUpperCase() })} />
            <Field label="Роль" value={d.role} onChange={v => upd(i, { role: v })} />
            <div className="field"><label>Статус</label><button className="btn sec" onClick={() => upd(i, { archived: !d.archived })}>{d.archived ? 'В архиве — вернуть' : 'Работает — в архив'}</button></div>
          </div>; })()}
          {k === 'mucosa' && (() => { const d = x as Mucosa; return <div className="fields">
            <Field label="Описание" value={d.name} onChange={v => upd(i, { name: v })} />
            <div className="field"><label>Цвет плашки</label><input type="color" value={d.color} onChange={e => upd(i, { color: e.target.value.toUpperCase() })} style={{ height: 32 }} /></div>
          </div>; })()}

          {k === 'frequencies' && (() => { const d = x as Freq; const num = (v: string) => { const t = v.replace(',', '.').trim(); return t && isFinite(Number(t)) ? Number(t) : null; };
            return <div className="fields">
              <Field label="Название" value={d.label} onChange={v => upd(i, { label: v })} />
              <div className="field"><label>Тип</label><select value={d.kind} onChange={e => upd(i, { kind: e.target.value as FreqKind })}>
                {(Object.keys(FREQ_KIND_LABEL) as FreqKind[]).map(k => <option key={k} value={k}>{FREQ_KIND_LABEL[k]}</option>)}
              </select></div>
              <Field label="Раз в сутки" value={d.perDay == null ? '' : String(d.perDay)} inputMode="numeric" onChange={v => upd(i, { perDay: num(v) })} />
              <Field label="Интервал, ч" value={d.intervalH == null ? '' : String(d.intervalH)} inputMode="numeric" onChange={v => upd(i, { intervalH: num(v) })} />
              <Field label="Фиксированные часы, через запятую" value={d.fixedHours.join(', ')} onChange={v => upd(i, { fixedHours: v.split(/[\s,]+/).filter(Boolean).map(Number) })} wide />
            </div>; })()}
          {typeof x === 'string' && <Field label="Вариант" value={x} onChange={v => upd(i, { v })} />}
          <Del onClick={() => rm(i)} />
        </div>
      ))}
      {items.length === 0 && <div className="muted small" style={{ margin: '6px 2px' }}>Список пуст.</div>}
      {errs.length > 0 && <div className="info" style={{ borderLeft: '4px solid var(--oor)', marginTop: 10 }}>{errs.map((e, i) => <div key={i}>{e}</div>)}</div>}
      {!me && <div style={{ marginTop: 12 }}><div className="err" style={{ marginBottom: 8 }}>Выберите, кто вносит</div><InitialsPicker compact /></div>}
      <div className="actions"><button className="btn sec" onClick={addRow}>+ Добавить</button><button className="btn pri" disabled={!me} onClick={save}>Сохранить</button></div>
    </div>
  );
}

export function ListsSheet({ onClose }: { onClose: () => void }) {
  const [tab, setTab] = useState<Key>('drugs');
  const [msg, setMsg] = useState('');
  const cur = useLiveQuery(() => currentReference(), []);
  const t = TABS.find(x => x.k === tab)!;
  return (
    <Sheet title="Справочники" onClose={onClose}>
      <div className="seg">{TABS.map(x => <button key={x.k} className={tab === x.k ? 'on' : ''} onClick={() => { setTab(x.k); setMsg(''); }}>{x.l}</button>)}</div>
      <div className="muted small" style={{ margin: '10px 2px' }}>{t.hint} Каждое сохранение — новая версия списка; изменения попадают в журнал правок.</div>
      {msg && <div className="info" style={{ marginBottom: 10 }}>{msg}</div>}
      {cur && (tab === 'staff' ? <StaffDirectory saved={cur.staff} onDone={setMsg} /> : <Editor key={tab} k={tab} saved={cur[tab] as unknown[]} onDone={setMsg} />)}
    </Sheet>
  );
}
