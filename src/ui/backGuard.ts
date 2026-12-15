/**
 * Жест «назад» (свайп от края, кнопка «назад» браузера) при открытом листе закрывает лист, а не уходит со страницы.
 * Каждый открытый лист кладёт свою запись в историю; «назад» снимает верхнюю и закрывает этот лист. Черновик остаётся.
 */
type Guard = { id: number; close: () => void };
const stack: Guard[] = [];
let seq = 0;
let ignore = 0;
let installed = false;

function install() {
  if (installed || typeof window === 'undefined') return;
  installed = true;
  window.addEventListener('popstate', e => {
    if (ignore > 0) { ignore--; return; }
    const top = stack[stack.length - 1];
    if (!top) return;
    const cur = (e.state && typeof e.state === 'object' ? (e.state as { draftGuard?: number }).draftGuard : undefined);
    if (cur === top.id) return; // вернулись «вперёд» на запись листа
    stack.pop();
    top.close();
    // если «назад» перескочил через несколько записей (редко) — закрыть и остальные снятые
    while (stack.length && typeof cur === 'number' && stack[stack.length - 1].id > cur) { stack.pop()!.close(); }
  });
}

export function pushBackGuard(close: () => void): () => void {
  install();
  const id = ++seq;
  stack.push({ id, close });
  try { history.pushState({ ...(history.state && typeof history.state === 'object' ? history.state : {}), draftGuard: id }, ''); } catch { /* ignore */ }
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const i = stack.findIndex(g => g.id === id);
    if (i < 0) return; // уже снят жестом «назад»
    const wasTop = i === stack.length - 1;
    stack.splice(i, 1);
    if (wasTop && history.state && (history.state as { draftGuard?: number }).draftGuard === id) {
      ignore++;
      history.back();
    }
  };
}
