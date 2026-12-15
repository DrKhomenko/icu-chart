import { stoolOptions, stoolScoreOf } from '../core/stoolScore';

/** Свои схемы формы стула, не копии фотографий чарта Purina. */
export function StoolIcon({ score }: { score: number }) {
  const c = 'currentColor';
  if (score <= 1) return <svg viewBox="0 0 64 40" aria-hidden="true"><ellipse cx="14" cy="22" rx="7" ry="8" fill={c} /><ellipse cx="32" cy="18" rx="7" ry="8" fill={c} /><ellipse cx="50" cy="22" rx="7" ry="8" fill={c} /></svg>;
  if (score === 2) return <svg viewBox="0 0 64 40" aria-hidden="true"><path d="M6 22c0-6 6-10 12-10 4 0 6 2 8 2s4-2 8-2 6 2 8 2 4-2 8-2c6 0 12 4 12 10s-6 10-12 10c-4 0-6-2-8-2s-4 2-8 2-6-2-8-2-4 2-8 2c-6 0-12-4-12-10z" fill={c} /></svg>;
  if (score === 3) return <svg viewBox="0 0 64 40" aria-hidden="true"><rect x="6" y="12" width="52" height="16" rx="8" fill={c} /></svg>;
  if (score === 4) return <svg viewBox="0 0 64 40" aria-hidden="true"><path d="M6 16c8 2 14 8 26 8s18-6 26-8c2 8-2 16-10 18H16C8 32 4 24 6 16z" fill={c} /></svg>;
  if (score === 5) return <svg viewBox="0 0 64 40" aria-hidden="true"><ellipse cx="20" cy="22" rx="12" ry="8" fill={c} /><ellipse cx="42" cy="20" rx="14" ry="9" fill={c} /></svg>;
  if (score === 6) return <svg viewBox="0 0 64 40" aria-hidden="true"><path d="M10 22c2-8 12-12 20-8 6-6 18-4 22 4 6 2 8 12 2 16-8 6-20 8-32 4-10-2-16-8-12-16z" fill={c} /></svg>;
  return <svg viewBox="0 0 64 40" aria-hidden="true"><ellipse cx="32" cy="24" rx="26" ry="8" fill={c} /></svg>;
}

export function StoolPicker({ score, onPick }: { score: number | null; onPick: (n: number | null) => void }) {
  const opts = stoolOptions();
  return (
    <div className="stoolgrid" role="listbox" aria-label="Балл стула">
      {opts.map(o => {
        const on = score === o.score;
        return (
          <button key={o.score} type="button" role="option" aria-selected={on} className={`stoolbtn ${on ? 'on' : ''}`} title={o.text} onClick={() => onPick(on ? null : o.score)}>
            <StoolIcon score={o.score} />
            <b>{o.score}</b>
            <span>{o.caption}</span>
          </button>
        );
      })}
    </div>
  );
}
