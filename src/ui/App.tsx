import { useEffect, useState } from 'react';
import { PatientList } from './PatientList';
import { DayScreen } from './DayScreen';
import { BoardScreen, HandoverScreen, PlanScreen } from './board';
import { Field, InitialsPicker, Sheet, useInitials } from './common';
import { getDefaultWindow, reportStorageError, seedApprovedReference, setDefaultWindow } from '../db/db';
import { NormsSheet } from './NormsSheet';
import { ApprovedOffer, ReferenceSheet } from './ReferenceSheet';
import { APPROVED_FILE, approvedText } from '../core/approved';
import { ListsSheet } from './ListsSheet';
import { AuditSheet } from './AuditSheet';
import { LabOcrLogSheet } from './LabOcrLogSheet';
import { BackupSection } from './BackupSection';
import { BackupBanner } from './BackupBanner';
import { StorageNotice, SyncIndicator, SyncSection } from './SyncSection';
import { FailedWritesPanel } from './FailedWrites';
import { startAutoSync } from '../sync/run';
import { BrandAbout } from './brand';
import { AnesReturnSheet } from './AnesthesiaSheets';
import { parseReturn, type ReturnImport } from '../core/anesLink';
import { PushSection } from './PushSection';
import { parseOpenTarget, type OpenTarget } from '../push/push';

function applyTheme(t: string) { document.documentElement.classList.toggle('dark', t === 'dark'); }

type FsDoc = Document & { webkitFullscreenEnabled?: boolean; webkitFullscreenElement?: Element | null; webkitExitFullscreen?: () => void };
type FsEl = HTMLElement & { webkitRequestFullscreen?: () => void };
function FullscreenToggle() {
  const d = document as FsDoc;
  const active = () => !!(d.fullscreenElement || d.webkitFullscreenElement);
  const [on, setOn] = useState(active);
  useEffect(() => {
    const f = () => setOn(active());
    d.addEventListener('fullscreenchange', f); d.addEventListener('webkitfullscreenchange', f);
    return () => { d.removeEventListener('fullscreenchange', f); d.removeEventListener('webkitfullscreenchange', f); };
  }, []);
  if (!d.fullscreenEnabled && !d.webkitFullscreenEnabled) return null;
  const toggle = () => {
    const r = d.documentElement as FsEl;
    if (active()) { if (d.exitFullscreen) void d.exitFullscreen().catch(() => {}); else d.webkitExitFullscreen?.(); }
    else if (r.requestFullscreen) void r.requestFullscreen().catch(() => {}); else r.webkitRequestFullscreen?.();
  };
  const label = on ? 'Выйти из полноэкранного режима' : 'Во весь экран';
  return <button type="button" className="icon fs-toggle" aria-label={label} title={label} aria-pressed={on} onClick={toggle}>
    <svg width="18" height="18" viewBox="0 0 18 18" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" style={{ verticalAlign: 'middle' }}>
      <path d={on ? 'M7 2v5H2M11 2v5h5M7 16v-5H2M11 16v-5h5' : 'M2 7V2h5M16 7V2h-5M2 11v5h5M16 11v5h-5'} />
    </svg></button>;
}

export function App() {
  const [dayId, setDayId] = useState<string | null>(() => { try { return sessionStorage.getItem('icu.open'); } catch { return null; } });
  const [home, setHome] = useState<'list' | 'board' | 'handover' | 'plan'>('list');
  const [me] = useInitials();
  const [sheet, setSheet] = useState<'' | 'me' | 'settings' | 'norms' | 'ref' | 'lists' | 'approved' | 'audit' | 'ocrlog'>('');
  const [theme, setTheme] = useState(() => { try { return localStorage.getItem('icu.theme') || 'light'; } catch { return 'light'; } });
  const [win, setWin] = useState(() => String(getDefaultWindow() ?? ''));
  useEffect(() => { applyTheme(theme); try { localStorage.setItem('icu.theme', theme); } catch (e) { reportStorageError(e); } }, [theme]);
  useEffect(() => { try { if (dayId) sessionStorage.setItem('icu.open', dayId); else sessionStorage.removeItem('icu.open'); } catch (e) { reportStorageError(e); } }, [dayId]);
  const [ret, setRet] = useState<ReturnImport | null>(() => parseReturn(location.hash));
  useEffect(() => { const f = () => { const r = parseReturn(location.hash); if (r) setRet(r); }; addEventListener('hashchange', f); return () => removeEventListener('hashchange', f); }, []);
  const closeRet = () => { setRet(null); history.replaceState(null, '', location.pathname + location.search); };
  useEffect(() => startAutoSync(), []);
  // Переход из уведомления: открыть лист пациента на нужном часе и строке.
  const [target, setTarget] = useState<OpenTarget | null>(() => parseOpenTarget(location.search));
  useEffect(() => {
    if (target) { setDayId(target.dayId); history.replaceState(null, '', location.pathname + location.hash); }
  }, [target]);
  useEffect(() => {
    if (!('serviceWorker' in navigator)) return;
    const f = (e: MessageEvent) => { const d = e.data; if (d?.type === 'icu-push-open' && d.dayId) setTarget({ dayId: String(d.dayId), slot: typeof d.slot === 'number' ? d.slot : null, row: d.row ? String(d.row) : null }); };
    navigator.serviceWorker.addEventListener('message', f);
    return () => navigator.serviceWorker.removeEventListener('message', f);
  }, []);
  useEffect(() => { void seedApprovedReference().then(r => { if (r === 'offered') setSheet(s => s || 'approved'); }); }, []);

  const meChip = <button className={`chip ${me ? '' : 'warn'}`} onClick={() => setSheet('me')}>{me || 'Инициалы'}</button>;
  const gear = <button className="icon" aria-label="Настройки" onClick={() => setSheet('settings')}>⚙︎</button>;
  const topRight = <><SyncIndicator /><FullscreenToggle />{meChip}{gear}</>;
  return (
    <>
      <StorageNotice initial />
      <FailedWritesPanel currentDayId={dayId} />
      <BackupBanner />
      {dayId
        ? <DayScreen target={target && target.dayId === dayId ? target : null} dayId={dayId} onBack={() => { setDayId(null); setTarget(null); }} onOpen={setDayId} topRight={topRight} />
        : home === 'plan'
          ? <PlanScreen onOpen={setDayId} onList={() => setHome('list')} topRight={topRight} />
        : home === 'board'
          ? <BoardScreen onOpen={setDayId} onList={() => setHome('list')} onHandover={() => setHome('handover')} topRight={topRight} />
          : home === 'handover'
            ? <HandoverScreen onOpen={setDayId} onBoard={() => setHome('board')} topRight={topRight} />
            : <PatientList onOpen={setDayId} onBoard={() => setHome('board')} onPlan={() => setHome('plan')} topRight={topRight} />}
      {ret && <AnesReturnSheet r={ret} onClose={closeRet} />}
      {sheet === 'me' && <Sheet title="Кто отмечает" onClose={() => setSheet('')}><InitialsPicker /></Sheet>}
      {sheet === 'ref' && <ReferenceSheet onClose={() => setSheet('')} />}
      {sheet === 'approved' && <ApprovedOffer onClose={() => setSheet('')} />}
      {sheet === 'lists' && <ListsSheet onClose={() => setSheet('')} />}
      {sheet === 'norms' && <NormsSheet onClose={() => setSheet('')} />}
      {sheet === 'ocrlog' && <LabOcrLogSheet onClose={() => setSheet('settings')} />}
      {sheet === 'audit' && <AuditSheet onOpen={id => { setSheet(''); setDayId(id); }} onClose={() => setSheet('')} />}
      {sheet === 'settings' && (
        <Sheet title="Настройки" onClose={() => setSheet('')}>
          <div className="qe">
            <Field label="Окно выполнения назначения, ± мин" value={win} inputMode="numeric" placeholder="пусто — весь час клетки"
              onChange={v => { const c = v.replace(/\D/g, ''); setWin(c); setDefaultWindow(c ? Number(c) : null); }} />
            <div className="muted small">Пока окно не задано, кружок «пора» горит весь час клетки, после — «просрочено». Значение выбирает клиника.</div>
            <button className="btn sec" onClick={() => setSheet('norms')}>Нормы…</button>
            <button className="btn sec" onClick={() => setSheet('lists')}>Справочники: препараты, пути, сотрудники…</button>
            <button className="btn sec" onClick={() => setSheet('ref')}>Справочники: импорт / экспорт…</button>
            <button className="btn sec" onClick={() => setSheet('audit')}>Проверка данных</button>
            <button className="btn sec" style={{ minHeight: 44, minWidth: 44 }} onClick={() => setSheet('ocrlog')}>Журнал распознавания анализов</button>
            <button className="btn sec" onClick={() => {
              const url = URL.createObjectURL(new Blob([approvedText()], { type: 'application/json' }));
              const a = document.createElement('a'); a.href = url; a.download = APPROVED_FILE; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 2000);
            }}>Скачать справочник (утверждён 22.12.2026, v2)</button>
            <BackupSection />
            <SyncSection />
            <PushSection />
            <div className="fl muted small" style={{ marginTop: 8 }}>Тема</div>
            <div className="seg">
              <button className={theme === 'light' ? 'on' : ''} onClick={() => setTheme('light')}>Светлая</button>
              <button className={theme === 'dark' ? 'on' : ''} onClick={() => setTheme('dark')}>Тёмная (ночь)</button>
            </div>
            <div className="muted small" style={{ marginTop: 8 }}>Данные хранятся на этом устройстве и работают без сети. Связи с МИС нет.</div>
            <BrandAbout />
          </div>
        </Sheet>
      )}
    </>
  );
}
