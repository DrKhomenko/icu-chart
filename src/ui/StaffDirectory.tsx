import { useState } from 'react';
import { applyReference, refList } from '../db/db';
import { parseReference, REF_FORMAT } from '../core/reference';
import { ACCESS_ROLE_LABEL, initialsOwner, initialsTakenText, suggestInitials, type Staff } from '../core/lists';
import { Field, InitialsPicker, useInitials } from './common';

const ROLES = ['Врач ОРИТ', 'Анестезиолог', 'Хирург', 'Терапевт', 'Ассистент'];
const key = (s: string) => s.trim().toUpperCase();
const ACCESS = [['', 'Не указана'], ['doctor', 'Врач'], ['assistant', 'Ассистент']] as const;

function Row({ m, onOpen }: { m: Staff; onOpen: () => void }) {
  return (
    <button className="srow" onClick={onOpen}>
      <span className="sbadge">{m.initials}</span>
      <span className="smain">
        <b>{m.fullName || 'Без ФИО'}</b>
        <small>{[m.role, m.accessRole ? ACCESS_ROLE_LABEL[m.accessRole] : ''].filter(Boolean).join(' · ') || '—'}</small>
      </span>
      <span className="schev" aria-hidden>›</span>
    </button>
  );
}

/** Справочник сотрудников: список → карточка. Сохранение — через тот же разбор и applyReference, что и остальные справочники. */
export function StaffDirectory({ saved, onDone }: { saved: Staff[]; onDone: (msg: string) => void }) {
  const [me] = useInitials();
  const [list, setList] = useState<Staff[]>(() => JSON.parse(JSON.stringify(saved)));
  const [open, setOpen] = useState<number | 'new' | null>(null);
  const [draft, setDraft] = useState<Staff>({ fullName: '', initials: '', role: '' });
  const [manual, setManual] = useState(false);
  const [q, setQ] = useState('');
  const [archOpen, setArchOpen] = useState(false);
  const [errs, setErrs] = useState<string[]>([]);

  const idx = open === 'new' ? -1 : open ?? -1;
  const others = list.filter((_, i) => i !== idx);
  const taken = others.map(m => m.initials);
  const openCard = (i: number | 'new') => {
    setErrs([]);
    setDraft(i === 'new' ? { fullName: '', initials: '', role: '' } : { ...list[i] });
    setManual(i !== 'new');
    setOpen(i);
  };
  const setName = (fullName: string) => setDraft(d => ({ ...d, fullName, ...(manual ? {} : { initials: suggestInitials(fullName, taken) }) }));
  const pick = () => { setManual(false); setDraft(d => ({ ...d, initials: suggestInitials(d.fullName, taken) })); };

  const ini = key(draft.initials);
  const owner = initialsOwner(others, ini);
  const base = suggestInitials(draft.fullName, []);
  const baseOwner = base && base !== ini ? initialsOwner(others, base) : null;
  const blocked = !ini || !!owner || !draft.fullName.trim();

  const saveCard = async () => {
    if (blocked || !me) return;
    const clean: Staff = { ...draft, fullName: draft.fullName.trim(), initials: ini, role: draft.role.trim() };
    for (const f of ['department', 'phone', 'note'] as const) { const v = (clean[f] ?? '').trim(); if (v) clean[f] = v; else delete clean[f]; }
    if (!clean.accessRole) delete clean.accessRole;
    if (!clean.archived) delete clean.archived;
    const next = open === 'new' ? [...list, clean] : list.map((m, i) => (i === idx ? clean : m));
    const r = parseReference(JSON.stringify({ format: REF_FORMAT, formatVersion: 1, staff: next }), open === 'new' ? next.length - 1 : idx);
    if (!r.ok || !r.data?.staff) { setErrs(r.errors); return; }
    const res = await applyReference(r.data, me);
    setList(JSON.parse(JSON.stringify(await refList('staff'))));
    onDone(res.changes ? `Сохранено: ${res.changes} изм. (записано в журнал правок)` : 'Изменений нет');
    setOpen(null);
  };

  if (open !== null) {
    const set = (p: Partial<Staff>) => setDraft(d => ({ ...d, ...p }));
    return (
      <div className="staffdir">
        <button className="btn sec back" onClick={() => setOpen(null)}>← К списку</button>
        <div className="fields" style={{ marginTop: 10 }}>
          <Field label="ФИО *" value={draft.fullName} onChange={setName} wide />
          <div className="field w">
            <label>Инициалы *</label>
            <div className="inirow">
              <input value={draft.initials} autoCapitalize="characters" onChange={e => { setManual(true); set({ initials: key(e.target.value) }); }} />
              <button className="btn sec" onClick={pick} disabled={!draft.fullName.trim()}>Подобрать</button>
            </div>
            {owner && <div className="banner neutral" style={{ marginTop: 8 }}>{initialsTakenText(ini, owner)}. Сохранить нельзя — выберите другие.</div>}
            {!owner && !ini && draft.fullName.trim() && <div className="banner neutral" style={{ marginTop: 8 }}>Укажите инициалы.</div>}
            {!owner && ini && baseOwner && !manual && <div className="muted small" style={{ marginTop: 6 }}>«{base}» уже заняты ({baseOwner.fullName.trim() || baseOwner.initials}{baseOwner.archived ? ', в архиве' : ''}) — предложили «{ini}»</div>}
          </div>
          <Field label="Должность" value={draft.role} onChange={v => set({ role: v })} wide />
          <div className="chips w">{ROLES.map(r => <button key={r} className={`chip${draft.role === r ? ' on' : ''}`} onClick={() => set({ role: r })}>{r}</button>)}</div>
          <div className="field w"><label>Роль в ОРИТ</label>
            <div className="seg">{ACCESS.map(([v, l]) => <button key={l} className={(draft.accessRole ?? '') === v ? 'on' : ''} onClick={() => set({ accessRole: v || undefined })}>{l}</button>)}</div>
          </div>
          <Field label="Отделение / смена" value={draft.department ?? ''} onChange={v => set({ department: v })} wide />
          <Field label="Телефон / контакт" value={draft.phone ?? ''} onChange={v => set({ phone: v })} wide />
          <Field label="Заметка" value={draft.note ?? ''} onChange={v => set({ note: v })} wide />
          {open !== 'new' && <div className="field w"><label>Статус</label>
            <button className="btn sec" onClick={() => set({ archived: !draft.archived })}>{draft.archived ? 'В архиве — вернуть в работу' : 'Работает — перевести в архив'}</button>
          </div>}
        </div>
        {errs.length > 0 && <div className="info" style={{ borderLeft: '4px solid var(--line2)', marginTop: 10 }}>{errs.map((e, i) => <div key={i}>{e}</div>)}</div>}
        {!me && <div style={{ marginTop: 12 }}><div className="banner neutral" style={{ marginBottom: 8 }}>Выберите, кто вносит</div><InitialsPicker compact /></div>}
        <div className="actions"><button className="btn pri" disabled={blocked || !me} onClick={saveCard}>Сохранить</button></div>
      </div>
    );
  }

  const t = q.trim().toLowerCase();
  const hit = (m: Staff) => !t || [m.fullName, m.initials, m.role, m.department ?? ''].some(x => x.toLowerCase().includes(t));
  const rows = list.map((m, i) => ({ m, i })).filter(({ m }) => hit(m));
  const active = rows.filter(({ m }) => !m.archived), arch = rows.filter(({ m }) => m.archived);
  return (
    <div className="staffdir">
      <div className="stafftop">
        <input className="staffsearch" value={q} onChange={e => setQ(e.target.value)} placeholder="Поиск: ФИО, инициалы, должность" aria-label="Поиск сотрудника" />
        <button className="btn sec" onClick={() => openCard('new')}>+ Сотрудник</button>
      </div>
      {active.map(({ m, i }) => <Row key={i} m={m} onOpen={() => openCard(i)} />)}
      {active.length === 0 && <div className="muted small" style={{ margin: '6px 2px' }}>{list.some(m => !m.archived) ? 'Никого не найдено.' : 'Сотрудников пока нет.'}</div>}
      {arch.length > 0 && <>
        <button className="btn sec archbtn" onClick={() => setArchOpen(!archOpen)}>{archOpen || t ? '▾' : '▸'} Архив ({arch.length})</button>
        {(archOpen || t) && arch.map(({ m, i }) => <Row key={i} m={m} onOpen={() => openCard(i)} />)}
      </>}
    </div>
  );
}
