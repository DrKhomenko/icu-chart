import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { AppUpdateBanner, startAppUpdates } from './appUpdate';

// Заглушка повторяет API vite-plugin-pwa: без onNeedReload новая версия перезагружает страницу.
type Opts = {
  immediate?: boolean;
  onNeedReload?: () => void;
  onRegisteredSW?: (url: string, registration?: ServiceWorkerRegistration) => void;
};

function setup() {
  const reg = Object.assign(new EventTarget(), {
    update: vi.fn(async () => {}), installing: null as EventTarget | null, waiting: null, active: {} as unknown,
  });
  let options: Opts = {};
  const stop = startAppUpdates(o => { options = o; o.onRegisteredSW?.('/sw.js', reg as unknown as ServiceWorkerRegistration); });
  const html = () => renderToStaticMarkup(createElement(AppUpdateBanner));
  return { reg, html, stop, options: () => options };
}

function env() {
  vi.useFakeTimers();
  const doc = Object.assign(new EventTarget(), { visibilityState: 'visible' });
  const win = Object.assign(new EventTarget(), { location: { reload: vi.fn() }, confirm: vi.fn(() => true) });
  vi.stubGlobal('document', Object.assign(doc, { querySelectorAll: () => [] }));
  vi.stubGlobal('window', win);
  return { doc, win };
}
function cleanup(stop: () => void) { stop(); vi.useRealTimers(); vi.unstubAllGlobals(); }

it('новая версия показывает плашку и перезагружает страницу только по кнопке', () => {
  const { doc, win } = env();
  const t = setup();
  try {
    expect(t.html()).not.toContain('Доступна новая версия');
    expect(t.options().immediate).toBe(true);
    vi.advanceTimersByTime(10 * 60 * 1000);
    expect(t.reg.update).toHaveBeenCalledTimes(1);
    doc.visibilityState = 'hidden'; doc.dispatchEvent(new Event('visibilitychange'));
    expect(t.reg.update).toHaveBeenCalledTimes(1);
    doc.visibilityState = 'visible'; doc.dispatchEvent(new Event('visibilitychange'));
    expect(t.reg.update).toHaveBeenCalledTimes(2);

    expect(t.options().onNeedReload).toBeTypeOf('function');
    t.options().onNeedReload!();
    const html = t.html();
    expect(html).toContain('Доступна новая версия — обновите страницу');
    expect(html).toContain('>Обновить</button>');
    expect(html.match(/<button/g)).toHaveLength(1);
    expect(win.location.reload).not.toHaveBeenCalled();
  } finally { cleanup(t.stop); }
});

it('плашка появляется, когда найденная новая версия установлена; первая установка её не показывает', () => {
  env();
  vi.stubGlobal('navigator', { serviceWorker: Object.assign(new EventTarget(), { controller: null }) });
  const t = setup();
  try {
    const worker = Object.assign(new EventTarget(), { state: 'installing' });
    t.reg.installing = worker;
    t.reg.active = null as unknown as object;
    t.reg.dispatchEvent(new Event('updatefound'));
    worker.state = 'installed'; worker.dispatchEvent(new Event('statechange'));
    expect(t.html()).not.toContain('Доступна новая версия');

    const next = Object.assign(new EventTarget(), { state: 'installing' });
    t.reg.installing = next;
    t.reg.active = {};
    t.reg.dispatchEvent(new Event('updatefound'));
    next.state = 'installed'; next.dispatchEvent(new Event('statechange'));
    expect(t.html()).toContain('Доступна новая версия — обновите страницу');
  } finally { cleanup(t.stop); }
});
