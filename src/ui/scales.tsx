import { clockNow } from '../core/clock';
import { useMemo, useState } from 'react';
import { addEvent, type MarkEvent, type PatientDay } from '../db/db';
import { clinicLocale, slotIndexOf } from '../core/day';
import {
  DOCTOR_DECIDES, FGS_ATTRIBUTION, MGCS_CAT_FOOTNOTE,
  eventSummary, formatTotal, patientSpecies, resultDetails, scaleById, scalesForSpecies, scoreAssessment, severityTone,
  sourceLine, sourceUrl,
  type ScaleAnswer, type ScaleAssessment, type ScaleDef,
} from '../core/scales';
import { STOOL_SCALE_ID, stoolOptions } from '../core/stoolScore';
import { Sheet, useInitials, useSaveGuard } from './common';
import { NeedInitials } from './sheets';
import { StoolPicker } from './stool';

function lines(text: string): string[] {
  return text.split('\n').map(s => s.trim()).filter(Boolean);
}

export function scaleEventsOnDay(events: readonly MarkEvent[]): MarkEvent[] {
  return events.filter(e => e.kind === 'scale').slice().sort((a, b) => b.time.localeCompare(a.time) || b.createdAt.localeCompare(a.createdAt));
}

export function ScaleListCard({ species, events, locked, onNew, onOpen }: {
  species?: string; events: readonly MarkEvent[]; locked: boolean;
  onNew: () => void; onOpen: (ev: MarkEvent) => void;
}) {
  const list = scaleEventsOnDay(events);
  const available = scalesForSpecies(species);
  return (
    <div className="card scalecard">
      <div className="h" style={{ margin: '0 0 8px' }}>
        <span>Шкалы</span>
        {!locked && <button className="link" onClick={onNew}>+ Оценка</button>}
      </div>
      {list.length === 0 && <div className="muted small">Оценок за эти сутки пока нет. {available.length} шкал по виду пациента.</div>}
      {list.map(e => {
        const voided = e.status === 'void';
        const sc = scaleById(e.rowId);
        return (
          <button key={e.id} className={`scaleitem ${voided ? 'cx' : ''}`} onClick={() => onOpen(e)}>
            <div className="row1">
              <b>{sc?.name_ru ?? e.rowId}</b>
              <span className="muted">{clinicLocale(new Date(e.time), { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })} · {e.authorInitials}</span>
            </div>
            <div className={voided ? 'muted' : ''}>{voided ? `отменено · ${typeof e.value === 'string' ? e.value : ''}` : (typeof e.value === 'string' ? e.value : '')}</div>
          </button>
        );
      })}
    </div>
  );
}

export function ScalePickSheet({ species, only, title, onPick, onClose }: { species?: string; only?: readonly string[]; title?: string; onPick: (id: string) => void; onClose: () => void }) {
  const list = scalesForSpecies(species).filter(s => !only || only.includes(s.id));
  return (
    <Sheet title={title || 'Выбор шкалы'} onClose={onClose}>
      <div className="muted small" style={{ marginBottom: 10 }}>Показаны шкалы для вида пациента. {DOCTOR_DECIDES}</div>
      <div className="scalepick">
        {list.length === 0 && <div className="empty">Для этого вида таких шкал нет.</div>}
        {list.map(s => (
          <button key={s.id} className="scalechoice" onClick={() => onPick(s.id)}>
            <b>{s.name_ru}</b>
            <span className="muted small">{s.species.map(x => x === 'dog' ? 'собака' : 'кошка').join(', ')} · {s.totalMin}–{s.totalMax}</span>
          </button>
        ))}
      </div>
    </Sheet>
  );
}

function SourceBlock({ scale }: { scale: ScaleDef }) {
  const url = sourceUrl(scale);
  return (
    <div className="scale-source">
      <div className="muted small"><b>Источник.</b> {sourceLine(scale)}</div>
      {scale.id === 'feline_grimace_scale' && <div className="muted small">{FGS_ATTRIBUTION}</div>}
      {url && <div className="muted small"><a href={url} target="_blank" rel="noreferrer">{url}</a></div>}
    </div>
  );
}

function SeverityBand({ scale, total }: { scale: ScaleDef; total: number | null }) {
  if (!scale.thresholds.length) return null;
  return (
    <div className={`sevband ${total == null ? '' : severityTone(scale, total)}`} aria-label={total == null ? 'Итог ещё не посчитан' : `Итог ${total} из ${scale.totalMax}`}>
      <div className="sevband-track">
        {scale.thresholds.map(t => {
          const on = total != null && total >= t.min && total <= t.max;
          return <div key={`${t.min}-${t.max}`} className={`sevband-seg ${on ? `on ${severityTone(scale, t.min)}` : ''}`} style={{ flex: Math.max(1, t.max - t.min + 1) }} />;
        })}
      </div>
      <div className="sevband-cap">{total == null ? 'Отметьте все пункты — итог посчитается сам' : <b>Итог {total}/{scale.totalMax}</b>}</div>
    </div>
  );
}

function ResultBlock({ scale, a, species }: { scale: ScaleDef; a: ScaleAssessment; species?: string }) {
  if (a.specialState) {
    const st = scale.special_states?.find(s => s.id === a.specialState);
    return <div className="info">{st?.text_ru}</div>;
  }
  if (a.total == null) return <div className="muted small">Чтобы получить итог, заполните все пункты.</div>;
  const { meaning, footnotes } = resultDetails(scale, a, species);
  return (
    <div className="info scale-result">
      <div><b>Итог: {formatTotal(scale, a)}</b></div>
      {meaning ? <div>{meaning}</div> : null}
      {footnotes.map(n => <div key={n} className="scale-fn">Сноска: {n}</div>)}
    </div>
  );
}

export function ScaleSheet({ day, species, scaleId, existing, locked, onClose }: {
  day: PatientDay; species?: string; scaleId?: string; existing?: MarkEvent; locked: boolean; onClose: () => void;
}) {
  const [saving, guard] = useSaveGuard();
  const [me] = useInitials();
  const scale = scaleById(existing?.rowId || scaleId || '');
  if (!scale) return null;
  const saved = existing?.scale;
  const [answers, setAnswers] = useState<Record<string, ScaleAnswer>>(saved?.answers ?? {});
  const [special, setSpecial] = useState<string | undefined>(saved?.specialState);
  const [confirmVoid, setConfirmVoid] = useState(false);
  const readonly = locked || (!!existing && existing.status !== 'void');
  const a = useMemo(() => scoreAssessment(scale, answers, special), [scale, answers, special]);
  const ok = !readonly && !!me && (a.total != null || !!special);

  const setScore = (itemId: string, score: ScaleAnswer) => {
    if (readonly) return;
    setSpecial(undefined);
    if (scale.scoring_mode === 'single_row_select') {
      const next: Record<string, ScaleAnswer> = {};
      for (const it of scale.items) next[it.id] = score;
      setAnswers(next);
    } else {
      setAnswers(x => ({ ...x, [itemId]: score }));
    }
  };
  const setState = (id: string) => {
    if (readonly) return;
    setSpecial(s => s === id ? undefined : id);
    setAnswers({});
  };

  const save = async () => {
    if (!ok || !me) return;
    const at = clockNow();
    await addEvent({
      patientDayId: day.id, kind: 'scale', rowId: scale.id,
      slot: slotIndexOf(day.date, at) ?? 0, time: at.toISOString(),
      value: eventSummary(scale, a, species), status: 'done', authorInitials: me, scale: a,
    });
    onClose();
  };
  const voidIt = async () => {
    if (!existing || !me) return;
    await addEvent({
      patientDayId: day.id, kind: 'scale', rowId: scale.id,
      slot: existing.slot, time: existing.time, value: existing.value, status: 'void',
      authorInitials: me, scale: existing.scale, reason: 'отмена оценки',
    });
    onClose();
  };

  const rowScore = scale.scoring_mode === 'single_row_select' ? scale.items.map(i => answers[i.id]).find(v => v !== undefined) : undefined;

  return (
    <Sheet title={scale.name_ru} onClose={onClose}>
      <NeedInitials />
      {existing?.status === 'void' && <div className="info" style={{ marginBottom: 10 }}>Эта оценка отменена.</div>}
      {scale.id === 'feline_grimace_scale' && <div className="scale-fn" style={{ marginBottom: 8 }}>{FGS_ATTRIBUTION}</div>}
      {scale.id === 'modified_glasgow_coma_scale' && patientSpecies(species) === 'cat' && <div className="scale-fn" style={{ marginBottom: 8 }}>Сноска: {MGCS_CAT_FOOTNOTE}</div>}
      {scale.selection_rule_ru && <div className="muted small" style={{ marginBottom: 8 }}>{scale.selection_rule_ru}</div>}
      {scale.scoring_rule_ru && <div className="muted small" style={{ marginBottom: 8 }}>{scale.scoring_rule_ru}</div>}
      {scale.species_note_ru && <div className="muted small" style={{ marginBottom: 8 }}>{scale.species_note_ru}</div>}
      {scale.scoring_mode === 'sum_of_items' && <SeverityBand scale={scale} total={special ? null : a.total} />}

      {scale.special_states && scale.special_states.length > 0 && (
        <div style={{ marginBottom: 12 }}>
          <div className="muted small" style={{ margin: '4px 2px 6px' }}>Особые состояния (вместо балла)</div>
          <div className="seg wrap">
            {scale.special_states.map(st => (
              <button key={st.id} className={special === st.id ? 'on' : ''} onClick={() => setState(st.id)}>{st.text_ru}</button>
            ))}
          </div>
        </div>
      )}

      {scale.scoring_mode === 'single_row_select' && (
        <div className="scalerows">
          {scale.items[0].options.filter(o => o.score != null).map(opt => {
            const on = !special && rowScore === opt.score;
            return (
              <button key={String(opt.score)} className={`scalerow ${on ? 'on' : ''}`} onClick={() => setScore(scale.items[0].id, opt.score)}>
                <b className="scorenum">{opt.score}</b>
                <div className="scalecols">
                  {scale.items.map(it => {
                    const cell = it.options.find(o => o.score === opt.score);
                    return (
                      <div key={it.id} className="scalecol">
                        <div className="muted small">{it.label_ru}</div>
                        {lines(cell?.text_ru ?? '').map((ln, i) => <div key={i}>{ln}</div>)}
                      </div>
                    );
                  })}
                </div>
              </button>
            );
          })}
        </div>
      )}

      {scale.scoring_mode === 'single_select' && scale.id === STOOL_SCALE_ID && (
        <div>
          <StoolPicker score={typeof answers[scale.items[0].id] === 'number' ? answers[scale.items[0].id] : null} onPick={n => setScore(scale.items[0].id, n)} />
          {typeof answers[scale.items[0].id] === 'number' && (
            <div className="muted small" style={{ marginTop: 8 }}>{stoolOptions().find(o => o.score === answers[scale.items[0].id])?.text}</div>
          )}
        </div>
      )}

      {scale.scoring_mode === 'single_select' && scale.id !== STOOL_SCALE_ID && (
        <div className="scalerows">
          {scale.items[0].options.filter(o => o.score != null).map(opt => {
            const on = answers[scale.items[0].id] === opt.score;
            const fn = scale.id === 'wsava_bcs_cat_9' && opt.score === 6;
            return (
              <button key={String(opt.score)} className={`scalerow ${on ? 'on' : ''}`} onClick={() => setScore(scale.items[0].id, opt.score)}>
                <b className="scorenum">{opt.score}</b>
                <div>
                  {lines(opt.text_ru).map((ln, i) => <div key={i}>{ln}</div>)}
                  {fn && scale.footnotes?.[0] && <div className="scale-fn">Сноска: {scale.footnotes[0].text_ru}</div>}
                </div>
              </button>
            );
          })}
        </div>
      )}

      {scale.scoring_mode === 'sum_of_items' && scale.items.map(it => (
        <div key={it.id} className="scaleitem-block">
          <div className="muted small" style={{ margin: '10px 2px 6px' }}>{it.label_ru}</div>
          {it.options.map((opt, i) => {
            const selected = !special && Object.prototype.hasOwnProperty.call(answers, it.id) && answers[it.id] === opt.score;
            const label = opt.score == null ? 'н/о' : String(opt.score);
            return (
              <button key={i} type="button" className={`tickrow ${selected ? 'on' : ''}`} onClick={() => setScore(it.id, opt.score)}>
                <span className="tickbox" aria-hidden="true">{selected ? '✓' : ''}</span>
                <b className="scorenum">{label}</b>
                <span>{lines(opt.text_ru).map((ln, n) => <div key={n}>{ln}</div>)}</span>
              </button>
            );
          })}
        </div>
      ))}

      <div style={{ marginTop: 14 }}>
        <ResultBlock scale={scale} a={existing && readonly ? (existing.scale ?? a) : a} species={species} />
      </div>
      <SourceBlock scale={scale} />
      <div className="muted small" style={{ marginTop: 8 }}>{DOCTOR_DECIDES}</div>
      <div className="actions sticky-actions">
        {existing && existing.status !== 'void' && !locked && (confirmVoid
          ? <button className="btn danger" disabled={!me} onClick={() => void voidIt()}>Точно отменить оценку</button>
          : <button className="btn danger" onClick={() => setConfirmVoid(true)}>Отменить оценку</button>)}
        {!readonly && <button className="btn pri" disabled={!ok || saving} onClick={guard(save)}>Сохранить оценку</button>}
      </div>
    </Sheet>
  );
}
