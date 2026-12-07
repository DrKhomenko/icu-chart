// Встроенное распознавание речи браузера (Safari: webkitSpeechRecognition). Никаких внешних сервисов от нас.
// Safari часто завершает сессию после паузы даже при continuous: true — перезапускаем, пока врач не нажал «Остановить».
/* eslint-disable @typescript-eslint/no-explicit-any */
export function speechAvailable(): boolean {
  const w = window as any; return !!(w.SpeechRecognition || w.webkitSpeechRecognition);
}
export interface SpeechHandle { stop: () => void }
export interface SpeechCallbacks { onText: (finalText: string, interim: string) => void; onEnd: () => void; onError: (msg: string) => void }
const ERR: Record<string, string> = {
  'not-allowed': 'Нет доступа к микрофону или диктовке. Разрешите микрофон для сайта (Настройки → Safari) и включите «Диктовку» в настройках клавиатуры.',
  'service-not-allowed': 'Диктовка выключена. Включите «Диктовку» в настройках клавиатуры iPad или диктуйте в поле текста.',
  'no-speech': 'Речь не слышно. Поднесите планшет ближе и повторите.',
  'audio-capture': 'Микрофон недоступен.',
  network: 'Распознаванию нужна связь. Можно диктовать в поле текста клавиатурой.',
  aborted: '',
};
const FATAL = new Set(['not-allowed', 'service-not-allowed', 'audio-capture']);
export function startSpeech(cb: SpeechCallbacks): SpeechHandle | null {
  const w = window as any; const SR = w.SpeechRecognition || w.webkitSpeechRecognition; if (!SR) return null;
  const r = new SR(); r.lang = 'ru-RU'; r.interimResults = true; r.continuous = true; r.maxAlternatives = 1;
  let stopped = false, fatal = false, kept = '', sessionFinal = '';
  r.onresult = (e: any) => {
    let fin = '', interim = '';
    for (let i = 0; i < e.results.length; i++) {
      const res = e.results[i]; const tx = res[0]?.transcript ?? '';
      if (res.isFinal) fin += tx + ' '; else interim += tx;
    }
    sessionFinal = fin.trim();
    cb.onText([kept, sessionFinal].filter(Boolean).join(' '), interim.trim());
  };
  r.onerror = (e: any) => {
    const err = e?.error as string;
    if (err === 'aborted' || err === 'no-speech') return; // пауза в Safari: перезапустим в onend
    if (FATAL.has(err)) fatal = true;
    const m = ERR[err]; cb.onError(m === undefined ? `Ошибка распознавания (${err ?? '?'}).` : m);
  };
  r.onend = () => {
    if (sessionFinal) { kept = [kept, sessionFinal].filter(Boolean).join(' '); sessionFinal = ''; }
    if (!stopped && !fatal) {
      try { r.start(); return; } catch { /* не удалось продолжить */ }
    }
    cb.onEnd();
  };
  try { r.start(); } catch { cb.onError('Не удалось запустить распознавание. Диктуйте в поле текста.'); return null; }
  return { stop: () => { stopped = true; try { r.stop(); } catch { /* уже остановлено */ } } };
}
