import { useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { applyReference, currentReference } from '../db/db';
import { CRI_UNITS, parseReference, REF_FORMAT, type Drug } from '../core/reference';
import { FREQ_KIND_LABEL, type Freq, type FreqKind } from '../core/freq';
import type { Mucosa, Staff } from '../core/lists';
import { Field, InitialsPicker, Sheet, useInitials } from './common';

type Key = 'drugs' | 'routes' | 'frequencies' | 'staff' | 'mucosa' | 'stool' | 'vomit' | 'mental';
const TABS: { k: Key; l: string; hint: string }[] = [
  { k: 'drugs', l: 'Препараты', hint: 'Название, концентрация и путь по умолчанию подставляются в назначение. Диапазон болюса (мг/кг) и диапазон CRI — по желанию, вносит клиника.' },
  { k: 'routes', l: 'Пути введения', hint: 'Эти пути появятся кнопками в назначении.' },
  { k: 'frequencies', l: 'Кратности', hint: 'Кнопки кратности в назначении: число введений в сутки, интервал и необязательные фиксированные часы. BID по умолчанию — ровно каждые 12 часов.' },
  { k: 'staff', l: 'Сотрудники', hint: 'ФИО, инициалы и роль. Инициалы выбираются кнопками при отметке.' },
  { k: 'mucosa', l: 'Слизистые', hint: 'Описание и цвет плашки в быстром вводе. Свой список можно менять.' },
  { k: 'stool', l: 'Стул', hint: 'Дополнительные варианты для строки «Стул». Пока пусто — кнопки «было» / «не было».' },
  { k: 'vomit', l: 'Рвота', hint: 'Дополнительные варианты для строки «Рвота». Пока пусто — кнопки «было» / «не было».' },
  { k: 'mental', l: 'Сознание / боль', hint: 'Варианты для кнопок строки «Сознание / боль». Пока пусто — только текст.' },
];
const emptyDrug: Drug = { name: '', concentration: '', concUnit: 'мг/мл', defaultRoute: '', doseMin: '', doseMax: '', criMin: '', criMax: '', criUnit: '', criSource: '', note: '' };

function Del({ onClick }: { onClick: () => void }) { return <button className="btn danger rowdel" aria-label="Убрать строку" onClick={onClick}>Убрать</button>; }

function Editor({ k, saved, onDone }: { k: Key; saved: unknown[]; onDone: (msg: string) => void }) {
  const [me] = useInitials();
  const [items, setItems] = useState<unknown[]>(() => JSON.parse(JSON.stringify(saved)));
  const [errs, setErrs] = useState<string[]>([]);
  const upd = (i: number, patch: object) => setItems(items.map((x, j) => (j === i ? (typeof x === 'string' ? (patch as { v: string }).v : { ...(x as object), ...patch }) : x)));
  const rm = (i: number) => setItems(items.filter((_, j) => j !== i));
  const blank = (): unknown => k === 'drugs' ? { ...emptyDrug } : k === 'staff' ? { fullName: '', initials: '', role: '' } : k === 'mucosa' ? { name: '', color: '#CCCCCC' } : k === 'frequencies' ? { label: '', kind: 'timed', perDay: null, intervalH: null, fixedHours: [] } : '';
  const save = async () => {
    const cleaned = items.filter(x => typeof x === 'string' ? x.trim() : k === 'frequencies' ? !!(x as Freq).label.trim() : Object.values(x as object).some(v => String(v).trim() && v !== '#CCCCCC' && v !== 'мг/мл' && v !== 'timed'));
    const r = parseReference(JSON.stringify({ format: REF_FORMAT, formatVersion: 1, [k]: cleaned }));
    if (!r.ok || !r.data) { setErrs(r.errors); return; }
    const res = await applyReference(r.data, me);
    onDone(res.changes ? `Сохранено: ${res.changes} изм. (записано в журнал правок)` : 'Изменений нет');
  };
  return (
    <div>
      {items.map((x, i) => (
        <div className="lrow" key={i}>
          {k === 'drugs' && (() => { const d = x as Drug; return <div className="fields">
            <Field label="Название" value={d.name} onChange={v => upd(i, { name: v })} wide />
            <Field label="Концентрация" value={d.concentration} inputMode="decimal" onChange={v => upd(i, { concentration: v })} />
            <div className="field"><label>Единица</label><select value={d.concUnit} onChange={e => upd(i, { concUnit: e.target.value })}><option>мг/мл</option><option>%</option><option>мкг/мл</option><option>ЕД/мл</option></select></div>
            <Field label="Путь по умолчанию" value={d.defaultRoute} onChange={v => upd(i, { defaultRoute: v })} wide />
            <Field label="Болюс / прерывисто, от, мг/кг" value={d.doseMin ?? ''} inputMode="decimal" onChange={v => upd(i, { doseMin: v })} />
            <Field label="Болюс / прерывисто, до, мг/кг" value={d.doseMax ?? ''} inputMode="decimal" onChange={v => upd(i, { doseMax: v })} />
            <Field label="CRI от" value={d.criMin ?? ''} inputMode="decimal" onChange={v => upd(i, { criMin: v })} />
            <Field label="CRI до" value={d.criMax ?? ''} inputMode="decimal" onChange={v => upd(i, { criMax: v })} />
            <div className="field"><label>Единица CRI</label><select value={d.criUnit ?? ''} onChange={e => upd(i, { criUnit: e.target.value })}>
              <option value="">не задана</option>
              {CRI_UNITS.map(u => <option key={u} value={u}>{u}</option>)}
            </select></div>
            <Field label="Источник CRI" value={d.criSource ?? ''} onChange={v => upd(i, { criSource: v })} wide />
            <Field label="Заметка" value={d.note ?? ''} onChange={v => upd(i, { note: v })} wide />
          </div>; })()}
          {k === 'staff' && (() => { const d = x as Staff; return <div className="fields">
            <Field label="ФИО" value={d.fullName} onChange={v => upd(i, { fullName: v })} wide />
            <Field label="Инициалы" value={d.initials} onChange={v => upd(i, { initials: v.toUpperCase() })} />
            <Field label="Роль" value={d.role} onChange={v => upd(i, { role: v })} />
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
      <div className="actions"><button className="btn sec" onClick={() => setItems([...items, blank()])}>+ Добавить</button><button className="btn pri" disabled={!me} onClick={save}>Сохранить</button></div>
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
      {cur && <Editor key={tab} k={tab} saved={cur[tab] as unknown[]} onDone={setMsg} />}
    </Sheet>
  );
}
